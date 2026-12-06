-- ============================================================================
-- MINEGUARD LIBERIA — migration 0074: general push — re-check the audience at delivery time (forward-only)
--
-- WHY. 0063 re-checked the account, the preference and that the in-app notification is still pending, but not whether the
-- recipient still belongs to the audience the notification was written for (it was queued, then the person was demoted or removed,
-- the request was withdrawn, the invitation was revoked). Notification source keys carry the entity id, so this can be checked
-- without any schema change.
--
-- WHAT. mg_push_audience_ok(user, notification) -> boolean, and mg_push_claim (0072 body) skips a message with 'audience changed' when it is false:
--   org_request     'req:<membership>'      (any other key shape fails closed) request still pending AND recipient still an active company admin of that company
--   org_invitation  'inv:<invitation>'      invitation still pending and not expired
--   org_role        'role:<membership>:...' membership still active AND still the recipient's
--   org_status      'orgst:<org>:...'       recipient still an active company admin of that company
--                   'sitest:<site>:...'     recipient still an active company admin of the site's company
-- Everything else (decisions about the recipient themself, membership removal, corrective actions — whose rows are already resolved by
-- the notification sync when no longer applicable) is unchanged. Malformed keys fail closed for the keyed kinds above.
-- Rollback: supabase/maintenance/rollback_0074_general_push_audience.sql
-- ============================================================================

begin;

create or replace function public.mg_push_audience_ok(p_user uuid, p_notification uuid)
returns boolean language plpgsql stable security definer set search_path = public as $mg$
declare n record; v_uuid constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
begin
  select kind, source_key, user_id into n from public.notifications where id = p_notification;
  if not found or n.user_id is distinct from p_user then return false; end if;
  return case
    when n.kind = 'org_request' then n.source_key ~ ('^req:' || v_uuid || '$') and exists (
      select 1 from public.organization_members m
       where m.id = substr(n.source_key, 5)::uuid and m.status = 'pending'
         and exists (select 1 from public.organization_members a where a.organization_id = m.organization_id and a.user_id = p_user
                        and a.org_role = 'company_admin' and a.status = 'active'))
    when n.kind = 'org_invitation' and n.source_key ~ '^inv:' then
      n.source_key ~ ('^inv:' || v_uuid || '$') and exists (
        select 1 from public.organization_invitations i where i.id = substr(n.source_key, 5)::uuid and i.status = 'pending' and i.expires_at > now())
    when n.kind = 'org_role' and n.source_key ~ '^role:' then
      n.source_key ~ ('^role:' || v_uuid || ':') and exists (
        select 1 from public.organization_members m where m.id = split_part(n.source_key, ':', 2)::uuid and m.user_id = p_user and m.status = 'active')
    when n.kind = 'org_status' and n.source_key ~ '^orgst:' then
      n.source_key ~ ('^orgst:' || v_uuid || ':') and exists (
        select 1 from public.organization_members a where a.organization_id = split_part(n.source_key, ':', 2)::uuid and a.user_id = p_user
                and a.org_role = 'company_admin' and a.status = 'active')
    when n.kind = 'org_status' and n.source_key ~ '^sitest:' then
      n.source_key ~ ('^sitest:' || v_uuid || ':') and exists (
        select 1 from public.sites s join public.organization_members a on a.organization_id = s.organization_id
         where s.id = split_part(n.source_key, ':', 2)::uuid and a.user_id = p_user and a.org_role = 'company_admin' and a.status = 'active')
    else true end;
end;
$mg$;
revoke all on function public.mg_push_audience_ok(uuid, uuid) from public, anon, authenticated, service_role;

create or replace function public.mg_push_claim(p_limit integer default 100)
returns table(delivery_id uuid, category text, endpoint text, p256dh text, auth text, lease_id uuid)
language plpgsql security definer set search_path = public as $mg$
#variable_conflict use_column
declare o record; v_reason text; v_limit integer := greatest(1, least(coalesce(p_limit, 100), 500));
  v_cfg jsonb := public.mg_push_rate_config(); v_max integer; v_window interval; v_recent integer;
begin
  -- stale messages are closed out, never pushed late
  update public.general_push_outbox set state = 'expired', detail = 'not sent: older than 6 hours', updated_at = now()
   where state in ('queued','sending') and created_at < now() - interval '6 hours';
  update public.general_push_deliveries d set state = 'failed', detail = 'not sent: older than 6 hours', updated_at = now()
    from public.general_push_outbox ob
   where d.outbox_id = ob.id and ob.state = 'expired' and d.state in ('queued','sending');

  v_max := (v_cfg ->> 'max_per_window')::integer;
  v_window := make_interval(mins => (v_cfg ->> 'window_minutes')::integer);

  -- fresh messages first; ones the rate limit already deferred go behind them so they cannot starve others
  for o in select ob.* from public.general_push_outbox ob
            where ob.state in ('queued','sending')
            order by (ob.rate_limited_at is not null and ob.released_at is null), ob.created_at
            limit v_limit for update skip locked
  loop
    -- re-check eligibility at delivery time
    v_reason := case
      when not exists (select 1 from public.profiles p where p.id = o.user_id and p.deleted_at is null and p.restricted_at is null)
        then 'account not eligible'
      when not exists (select 1 from public.push_preferences pp where pp.user_id = o.user_id and pp.category = o.category and pp.enabled)
        then 'category switched off'
      when not exists (select 1 from public.notifications n where n.id = o.notification_id and n.user_id = o.user_id
                          and n.read_at is null and n.dismissed_at is null and n.resolved_at is null)
        then 'notification no longer pending'
      when not public.mg_push_audience_ok(o.user_id, o.notification_id)   -- 0074
        then 'audience changed'
      when not exists (select 1 from public.push_subscriptions ps where ps.user_id = o.user_id and ps.expired_at is null and ps.revoked_at is null)
        then 'no live subscription'
      else null end;
    if v_reason is not null then
      update public.general_push_deliveries set state = 'failed', detail = v_reason, updated_at = now()
       where outbox_id = o.id and state in ('queued','sending');
      update public.general_push_outbox ob
         set state = case when exists (select 1 from public.general_push_deliveries d where d.outbox_id = ob.id and d.state = 'service_accepted')
                          then 'completed' else 'skipped' end,
             detail = v_reason, updated_at = now()
       where ob.id = o.id;
      continue;
    end if;
    -- rate limit: only for a message not yet released; retries of a released message do not count again
    if o.released_at is null then
      select count(*) into v_recent from public.general_push_outbox r
       where r.user_id = o.user_id and r.category = o.category and r.released_at > now() - v_window;
      if v_recent >= v_max then
        update public.general_push_outbox
           set rate_limited_at = coalesce(rate_limited_at, now()), rate_limit_deferrals = rate_limit_deferrals + 1,
               detail = 'deferred: rate limit', updated_at = now()
         where id = o.id;
        continue;
      end if;
      update public.general_push_outbox set released_at = now(), detail = null where id = o.id;
    end if;
    insert into public.general_push_deliveries (outbox_id, subscription_id)
      select o.id, ps.id from public.push_subscriptions ps
       where ps.user_id = o.user_id and ps.expired_at is null and ps.revoked_at is null
      on conflict (outbox_id, subscription_id) do nothing;
    update public.general_push_deliveries d set state = 'subscription_expired', detail = 'subscription no longer live', updated_at = now()
     where d.outbox_id = o.id and d.state in ('queued','sending')
       and not exists (select 1 from public.push_subscriptions ps where ps.id = d.subscription_id and ps.expired_at is null and ps.revoked_at is null);
    update public.general_push_outbox set state = 'sending', attempts = attempts + 1, updated_at = now() where id = o.id;
    perform public.mg_push_finalize_outbox(o.id);
  end loop;

  return query
  with c as (
    select d.id from public.general_push_deliveries d
      join public.general_push_outbox ob on ob.id = d.outbox_id and ob.state = 'sending'
      join public.push_subscriptions ps on ps.id = d.subscription_id and ps.expired_at is null and ps.revoked_at is null
                                       and ps.user_id = ob.user_id   -- 0072: the device must STILL belong to the recipient
     where (d.state = 'queued' or (d.state = 'sending' and d.lease_until < now())) and d.attempts < 5
     order by d.created_at limit v_limit
       for update of d skip locked)
  update public.general_push_deliveries d
     set state = 'sending', attempts = d.attempts + 1, updated_at = now(),
         lease_id = gen_random_uuid(), lease_until = now() + interval '5 minutes'
    from c, public.general_push_outbox ob, public.push_subscriptions ps
   where d.id = c.id and ob.id = d.outbox_id and ps.id = d.subscription_id
  returning d.id, ob.category, ps.endpoint, ps.p256dh, ps.auth, d.lease_id;
end;
$mg$;

revoke all on function public.mg_push_claim(integer) from public, anon, authenticated;
grant execute on function public.mg_push_claim(integer) to service_role;

commit;

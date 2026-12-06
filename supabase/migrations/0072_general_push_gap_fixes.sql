-- ============================================================================
-- MINEGUARD LIBERIA — migration 0072: general push gap fixes (forward-only)
--
-- WHY. 0063 (reconstructed from staging) let mg_push_claim send a QUEUED delivery to whichever account currently owns the
-- subscription row. mg_register_push_subscription (0062/0064) moves an endpoint to the signed-in user, so on a shared device
-- a message queued for account A could be handed to a device that account B had since registered. Content-free, but it is
-- still a notification about A's business shown to B.
--
-- WHAT.
--   1. mg_push_claim only claims a delivery while the subscription's owner is still the outbox row's recipient.
--      (Body is 0063's function with one added join condition; nothing else changed.)
--   2. When a subscription changes owner, its queued/sending general deliveries are failed at once, so nothing waits to be
--      mis-sent and the outbox is finalised honestly.
-- Rollback: supabase/maintenance/rollback_0072_general_push_gap_fixes.sql
-- ============================================================================

begin;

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

create or replace function public.mg_push_subscription_owner_changed()
returns trigger language plpgsql security definer set search_path = public as $mg$
declare r record;
begin
  for r in select d.id, d.outbox_id from public.general_push_deliveries d
            where d.subscription_id = new.id and d.state in ('queued','sending') for update
  loop
    update public.general_push_deliveries
       set state = 'failed', detail = 'device changed owner', lease_id = null, lease_until = null, updated_at = now()
     where id = r.id;
    perform public.mg_push_finalize_outbox(r.outbox_id);
  end loop;
  return new;
end;
$mg$;

drop trigger if exists mg_push_subscription_owner_changed on public.push_subscriptions;
create trigger mg_push_subscription_owner_changed
  after update of user_id on public.push_subscriptions
  for each row when (new.user_id is distinct from old.user_id)
  execute function public.mg_push_subscription_owner_changed();

revoke all on function public.mg_push_subscription_owner_changed() from public, anon, authenticated, service_role;
revoke all on function public.mg_push_claim(integer) from public, anon, authenticated;
grant execute on function public.mg_push_claim(integer) to service_role;

commit;

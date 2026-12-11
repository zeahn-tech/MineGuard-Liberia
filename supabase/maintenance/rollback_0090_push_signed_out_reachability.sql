-- Rollback for 0090 (push: stay reachable after sign-out). Run in the SQL editor; transactional.
-- Effect: signed-out devices are revoked (the pre-0090 behaviour: a signed-out person receives nothing), the three previous
-- function definitions are restored verbatim (mg_register_push_subscription from 0064, mg_emergency_claim_push from 0073,
-- mg_emergency_dashboard from 0040), the new functions and columns are removed.
-- Deploy the previous client first (or at the same time): the 0090 client calls mg_push_sign_out, which this script drops.
begin;

update public.push_subscriptions set revoked_at = now() where signed_out_at is not null and revoked_at is null;

create or replace function public.mg_register_push_subscription(
  p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
returns void language plpgsql security definer set search_path = public as $mg$
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if public.mg_is_anonymous() then
    raise exception 'FORBIDDEN: guest sessions cannot register push subscriptions';
  end if;
  if exists (select 1 from public.profiles where id = auth.uid() and (restricted_at is not null or deleted_at is not null)) then
    raise exception 'FORBIDDEN: this account is restricted';
  end if;
  if not public.mg_push_endpoint_allowed(p_endpoint) then
    raise exception 'INVALID: this browser''s push service is not supported';
  end if;
  insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
     set user_id = auth.uid(), p256dh = excluded.p256dh, auth = excluded.auth,
         user_agent = excluded.user_agent, last_seen_at = now(), expired_at = null, revoked_at = null;
end;
$mg$;

create or replace function public.mg_emergency_claim_push(p_alert uuid, p_limit integer default 100)
returns table (delivery_id uuid, alert_id uuid, event text, revision integer, title text, severity text,
               endpoint text, p256dh text, auth text)
language plpgsql security definer set search_path = public as $mg$
begin
  -- Never push an alert hours late as if it were current: stale rows are closed out honestly.
  update public.emergency_alert_deliveries as x
     set state = 'service_rejected', detail = 'not sent: older than 6 hours', updated_at = now()
   where x.alert_id = p_alert and x.state in ('queued','sending') and x.created_at < now() - interval '6 hours';
  -- 0073: a device that changed hands (shared device) is never sent another person's alert: close those rows honestly
  update public.emergency_alert_deliveries as x
     set state = 'service_rejected', detail = 'not sent: device changed owner', updated_at = now()
   where x.alert_id = p_alert and x.state in ('queued','sending')
     and not exists (select 1 from public.push_subscriptions s1 where s1.id = x.subscription_id and s1.user_id = x.user_id);
  return query
  with c as (
    select d.id from public.emergency_alert_deliveries d
     where d.alert_id = p_alert
       and (d.state = 'queued' or (d.state = 'sending' and d.updated_at < now() - interval '2 minutes'))
       and d.attempts < 5
       and exists (select 1 from public.push_subscriptions s0 where s0.id = d.subscription_id and s0.user_id = d.user_id)  -- 0073
     order by d.created_at limit greatest(1, least(p_limit, 500))
       for update skip locked
  ), u as (
    update public.emergency_alert_deliveries d
       set state = 'sending', attempts = d.attempts + 1, updated_at = now()
      from c where d.id = c.id
    returning d.*
  )
  select u.id, u.alert_id, u.event, u.revision, a.title, a.severity, ps.endpoint, ps.p256dh, ps.auth
    from u
    join public.emergency_alerts a on a.id = u.alert_id
    join public.push_subscriptions ps on ps.id = u.subscription_id
   where ps.expired_at is null and ps.revoked_at is null and ps.user_id = u.user_id;  -- 0073: still the recipient's own device
end;
$mg$;

create or replace function public.mg_emergency_dashboard(p_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $mg$
declare v_a public.emergency_alerts; v_people jsonb; v_counts jsonb; v_hist jsonb;
begin
  if auth.uid() is null or not public.mg_can_view_emergency(p_id) then
    raise exception 'FORBIDDEN: not authorized to view this alert';
  end if;
  select * into v_a from public.emergency_alerts where id = p_id;
  if not (public.mg_can_manage_emergency(v_a.site_id) or public.mg_has_permission('emergency.read')) then
    raise exception 'FORBIDDEN: delivery status is for authorized managers';
  end if;

  with aud as (
    select au.user_id, au.org_role from public.mg_emergency_audience(p_id) au
  ), everyone as (
    select user_id, org_role, true as in_audience from aud
    union all
    select k.user_id, null, false from public.emergency_alert_acks k
     where k.alert_id = p_id and k.user_id not in (select user_id from aud)
     group by k.user_id
  ), per as (
    select e.user_id, e.org_role, e.in_audience,
           (select p.name from public.profiles p where p.id = e.user_id) as name,
           (select max(k.revision) from public.emergency_alert_acks k where k.alert_id = p_id and k.user_id = e.user_id) as ack_rev,
           (select max(k.acked_at) from public.emergency_alert_acks k where k.alert_id = p_id and k.user_id = e.user_id) as ack_at,
           (select max(w.revision) from public.emergency_alert_views w where w.alert_id = p_id and w.user_id = e.user_id) as viewed_rev,
           exists (select 1 from public.push_subscriptions ps where ps.user_id = e.user_id and ps.expired_at is null and ps.revoked_at is null) as has_push,
           coalesce((select jsonb_agg(distinct d.state) from public.emergency_alert_deliveries d
                      where d.alert_id = p_id and d.user_id = e.user_id and d.revision = v_a.revision), '[]'::jsonb) as push_states
      from everyone e
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', user_id, 'name', coalesce(name, 'Unnamed user'), 'org_role', org_role,
           'in_audience', in_audience, 'ack_revision', ack_rev, 'ack_at', ack_at,
           'displayed_revision_reported', viewed_rev, 'has_push_subscription', has_push,
           'push_states', push_states) order by name), '[]'::jsonb),
         jsonb_build_object(
           'audience', count(*) filter (where in_audience),
           'acknowledged_current', count(*) filter (where in_audience and ack_rev = v_a.revision),
           'acknowledged_earlier_revision', count(*) filter (where in_audience and ack_rev < v_a.revision),
           'displayed_reported_current', count(*) filter (where in_audience and viewed_rev = v_a.revision),
           'no_push_subscription', count(*) filter (where in_audience and not has_push),
           'push_service_accepted', count(*) filter (where in_audience and push_states ? 'service_accepted'),
           'push_queued', count(*) filter (where in_audience and (push_states ? 'queued' or push_states ? 'sending')),
           'push_failed_or_expired', count(*) filter (where in_audience and (push_states ? 'service_rejected' or push_states ? 'subscription_expired')),
           'push_not_configured', count(*) filter (where in_audience and push_states ? 'not_configured'))
    into v_people, v_counts
    from per;

  select coalesce(jsonb_agg(jsonb_build_object(
           'type', r.change_type, 'revision', r.revision, 'at', r.changed_at, 'note', r.note,
           'title', r.title, 'severity', r.severity, 'instructions', r.instructions,
           'by', (select p.name from public.profiles p where p.id = r.changed_by)) order by r.seq), '[]'::jsonb)
    into v_hist from public.emergency_alert_revisions r where r.alert_id = p_id;

  return jsonb_build_object(
    'alert', to_jsonb(v_a) - 'idempotency_key',
    'site_name', (select s.name from public.sites s where s.id = v_a.site_id),
    'can_manage', public.mg_can_manage_emergency(v_a.site_id),
    'counts', v_counts, 'people', v_people, 'history', v_hist,
    'limits', jsonb_build_array(
      'Push "service accepted" means the browser vendor''s push service took the message. It does not mean the device received it or that anyone saw it.',
      '"Displayed" is reported by the MineGuard app on the worker''s device and cannot be independently verified.',
      'No acknowledgment does not mean a worker is safe, unaware, or has not evacuated. Confirm by radio, roll call and the site''s own procedure.',
      'Workers without a push subscription, without a connection, or with notifications blocked cannot be reached by this channel.',
      'The audience is computed from current site membership; people added or removed after activation change this list.'));
end;
$mg$;

drop function if exists public.mg_push_sign_out(text, text);
drop function if exists public.mg_set_push_device_trust(text, text);
drop function if exists public.mg_push_device_status(text);

alter table public.push_subscriptions drop constraint if exists push_subscriptions_device_trust_check;
alter table public.push_subscriptions drop column if exists signed_out_at;
alter table public.push_subscriptions drop column if exists device_trust;

revoke all on function public.mg_register_push_subscription(text, text, text, text) from public, anon;
grant execute on function public.mg_register_push_subscription(text, text, text, text) to authenticated;
revoke all on function public.mg_emergency_claim_push(uuid, integer) from public, anon, authenticated;
grant execute on function public.mg_emergency_claim_push(uuid, integer) to service_role;
revoke all on function public.mg_emergency_dashboard(uuid) from public, anon;
grant execute on function public.mg_emergency_dashboard(uuid) to authenticated;

commit;

-- ============================================================================
-- MINEGUARD LIBERIA — migration 0090: stay reachable after sign-out (forward-only)
--
-- WHY. Until now signing out (or the 30-minute idle timeout) revoked the device's push subscription on the server, so a signed-out
-- person received nothing at all — including emergency alerts — until they signed in again. That closes the shared-device privacy gap
-- (0072/0073) but silently removes a safety channel from field workers.
--
-- WHAT.
--   1. push_subscriptions gains two columns:
--        device_trust  'shared' (default) | 'personal' — the person's own statement about THIS device;
--        signed_out_at the person is signed out on this device; the subscription stays live but only ever receives
--                      content-free messages.
--   2. mg_push_sign_out(endpoint, reason) replaces "revoke on sign-out":
--        idle timeout            -> device kept (signed_out_at set), always;
--        deliberate, personal    -> device kept (signed_out_at set);
--        deliberate, shared      -> device revoked (as before).
--      Returns 'kept' | 'revoked' | 'none'.
--   3. mg_register_push_subscription clears signed_out_at when the person signs back in. A DIFFERENT account taking over an
--      endpoint resets device_trust to 'shared' (trust belongs to the person who gave it).
--   4. mg_set_push_device_trust / mg_push_device_status: the person's own control over (1).
--   5. mg_emergency_claim_push sends an EMPTY title to a signed-out device (the service worker then shows only the generic text);
--      general and Voice pushes were already content-free.
--   6. mg_emergency_dashboard reports, per person and in total, who is reachable only while signed out.
--
-- Account restriction / deletion still revoke every subscription (0062). Nothing here widens who can be notified or what a message says.
-- Rollback: supabase/maintenance/rollback_0090_push_signed_out_reachability.sql
-- ============================================================================

begin;

alter table public.push_subscriptions add column if not exists device_trust text not null default 'shared';
alter table public.push_subscriptions add column if not exists signed_out_at timestamptz;
alter table public.push_subscriptions drop constraint if exists push_subscriptions_device_trust_check;
alter table public.push_subscriptions add constraint push_subscriptions_device_trust_check check (device_trust in ('shared', 'personal'));

-- registration: signing back in clears the signed-out state; a different account never inherits another person's trust ----------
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
     set device_trust = case when public.push_subscriptions.user_id = auth.uid() then public.push_subscriptions.device_trust else 'shared' end,
         user_id = auth.uid(), p256dh = excluded.p256dh, auth = excluded.auth,
         user_agent = excluded.user_agent, last_seen_at = now(), expired_at = null, revoked_at = null, signed_out_at = null;
end;
$mg$;

-- sign-out: keep the device reachable (content-free) or revoke it, per reason and the person's own trust choice ----------------
create or replace function public.mg_push_sign_out(p_endpoint text, p_reason text)
returns text language plpgsql security definer set search_path = public as $mg$
declare v_trust text;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if p_reason is null or p_reason not in ('idle', 'deliberate') then
    raise exception 'INVALID: unknown sign-out reason';
  end if;
  select device_trust into v_trust from public.push_subscriptions
   where endpoint = p_endpoint and user_id = auth.uid() and revoked_at is null and expired_at is null;
  if not found then return 'none'; end if;
  if p_reason = 'idle' or v_trust = 'personal' then
    update public.push_subscriptions set signed_out_at = coalesce(signed_out_at, now())
     where endpoint = p_endpoint and user_id = auth.uid();
    return 'kept';
  end if;
  update public.push_subscriptions set revoked_at = now()
   where endpoint = p_endpoint and user_id = auth.uid() and revoked_at is null;
  return 'revoked';
end;
$mg$;

-- the person's own statement about this device ---------------------------------------------------------------------------------
create or replace function public.mg_set_push_device_trust(p_endpoint text, p_trust text)
returns void language plpgsql security definer set search_path = public as $mg$
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if public.mg_is_anonymous() then raise exception 'FORBIDDEN: guest sessions cannot change push settings'; end if;
  if p_trust is null or p_trust not in ('shared', 'personal') then raise exception 'INVALID: unknown device type'; end if;
  update public.push_subscriptions set device_trust = p_trust
   where endpoint = p_endpoint and user_id = auth.uid() and revoked_at is null and expired_at is null;
  if not found then raise exception 'NOT_FOUND: this device is not registered for push notifications'; end if;
end;
$mg$;

create or replace function public.mg_push_device_status(p_endpoint text)
returns jsonb language sql stable security definer set search_path = public as $mg$
  select coalesce(
    (select jsonb_build_object('registered', true, 'device_trust', ps.device_trust)
       from public.push_subscriptions ps
      where ps.endpoint = p_endpoint and ps.user_id = auth.uid() and ps.revoked_at is null and ps.expired_at is null),
    jsonb_build_object('registered', false, 'device_trust', 'shared'))
$mg$;

-- emergency delivery: a signed-out device gets the generic alert only (empty title) -------------------------------------------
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
  select u.id, u.alert_id, u.event, u.revision,
         case when ps.signed_out_at is not null then ''::text else a.title end,  -- 0090: nothing identifying on a signed-out device
         a.severity, ps.endpoint, ps.p256dh, ps.auth
    from u
    join public.emergency_alerts a on a.id = u.alert_id
    join public.push_subscriptions ps on ps.id = u.subscription_id
   where ps.expired_at is null and ps.revoked_at is null and ps.user_id = u.user_id;  -- 0073: still the recipient's own device
end;
$mg$;

-- emergency dashboard: who is reachable only while signed out (generic alert) -------------------------------------------------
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
           -- 0090: reachable only on devices where the person is signed out (they get a generic alert, no details)
           (exists (select 1 from public.push_subscriptions ps where ps.user_id = e.user_id and ps.expired_at is null and ps.revoked_at is null)
            and not exists (select 1 from public.push_subscriptions ps where ps.user_id = e.user_id and ps.expired_at is null and ps.revoked_at is null and ps.signed_out_at is null)) as push_signed_out,
           coalesce((select jsonb_agg(distinct d.state) from public.emergency_alert_deliveries d
                      where d.alert_id = p_id and d.user_id = e.user_id and d.revision = v_a.revision), '[]'::jsonb) as push_states
      from everyone e
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'user_id', user_id, 'name', coalesce(name, 'Unnamed user'), 'org_role', org_role,
           'in_audience', in_audience, 'ack_revision', ack_rev, 'ack_at', ack_at,
           'displayed_revision_reported', viewed_rev, 'has_push_subscription', has_push,
           'push_signed_out', push_signed_out, 'push_states', push_states) order by name), '[]'::jsonb),
         jsonb_build_object(
           'audience', count(*) filter (where in_audience),
           'acknowledged_current', count(*) filter (where in_audience and ack_rev = v_a.revision),
           'acknowledged_earlier_revision', count(*) filter (where in_audience and ack_rev < v_a.revision),
           'displayed_reported_current', count(*) filter (where in_audience and viewed_rev = v_a.revision),
           'no_push_subscription', count(*) filter (where in_audience and not has_push),
           'push_service_accepted', count(*) filter (where in_audience and push_states ? 'service_accepted'),
           'push_queued', count(*) filter (where in_audience and (push_states ? 'queued' or push_states ? 'sending')),
           'push_failed_or_expired', count(*) filter (where in_audience and (push_states ? 'service_rejected' or push_states ? 'subscription_expired')),
           'push_not_configured', count(*) filter (where in_audience and push_states ? 'not_configured'),
           'push_signed_out', count(*) filter (where in_audience and has_push and push_signed_out))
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
      'Workers who are signed out on their device still receive a generic alert (no title or details); they must sign in to read it.',
      'The audience is computed from current site membership; people added or removed after activation change this list.'));
end;
$mg$;

revoke all on function public.mg_push_sign_out(text, text), public.mg_set_push_device_trust(text, text),
  public.mg_push_device_status(text) from public, anon;
grant execute on function public.mg_push_sign_out(text, text), public.mg_set_push_device_trust(text, text),
  public.mg_push_device_status(text) to authenticated;
revoke all on function public.mg_register_push_subscription(text, text, text, text) from public, anon;
grant execute on function public.mg_register_push_subscription(text, text, text, text) to authenticated;
revoke all on function public.mg_emergency_claim_push(uuid, integer) from public, anon, authenticated;
grant execute on function public.mg_emergency_claim_push(uuid, integer) to service_role;
revoke all on function public.mg_emergency_dashboard(uuid) from public, anon;
grant execute on function public.mg_emergency_dashboard(uuid) to authenticated;

commit;

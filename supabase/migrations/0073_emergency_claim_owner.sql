-- ============================================================================
-- MINEGUARD LIBERIA — migration 0073: emergency push claim — deliver only to the recipient's own device (forward-only)
--
-- WHY. mg_emergency_claim_push (0040) joined push_subscriptions by id without checking that the subscription still belongs to the
-- delivery's recipient. mg_register_push_subscription moves an endpoint to whoever is signed in, so on a shared device an alert
-- queued for person A could be pushed to the device that person B had since registered. The emergency payload carries the alert
-- title, so this is a real (if narrow) disclosure. Same class of gap as general push finding F1 (0072).
--
-- WHAT. Only this function changes, and only by two additions (marked "0073"): rows whose subscription no longer belongs to the
-- recipient are closed as 'service_rejected' ("not sent: device changed owner") and are never claimed or returned. Signature,
-- return shape, privileges, payload, stale-row handling, leases and retry limits are unchanged. Person B still receives their OWN
-- alerts on that device after registering it; person A's alerts are simply not sent there.
-- Rollback: supabase/maintenance/rollback_0073_emergency_claim_owner.sql
-- ============================================================================

begin;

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

revoke all on function public.mg_emergency_claim_push(uuid, integer) from public, anon, authenticated;
grant execute on function public.mg_emergency_claim_push(uuid, integer) to service_role;

commit;

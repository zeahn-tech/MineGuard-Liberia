-- 0099 — push adoption summary for the Command Center chart.
-- Aggregate counts only: no user ids, endpoints or device details leave the database. Administrators only.
-- Read-only; adds one function and changes no table, policy or existing function.
begin;

create or replace function public.mg_push_adoption_summary()
returns jsonb language plpgsql stable security definer set search_path = public as $mg$
declare v_users integer; v_reach integer; v_signed_in integer; v_signed_out integer; v_personal integer; v_shared integer;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if not public.mg_is_admin() then raise exception 'FORBIDDEN: administrators only'; end if;
  select count(*) into v_users from public.profiles;
  with live as (
    select user_id, device_trust, signed_out_at from public.push_subscriptions
     where revoked_at is null and expired_at is null
  )
  select count(distinct user_id),
         count(distinct user_id) filter (where signed_out_at is null),
         count(distinct user_id) filter (where signed_out_at is not null
                                         and user_id not in (select user_id from live where signed_out_at is null)),
         count(*) filter (where device_trust = 'personal'),
         count(*) filter (where device_trust = 'shared')
    into v_reach, v_signed_in, v_signed_out, v_personal, v_shared
    from live;
  return jsonb_build_object(
    'users', v_users,
    'reachable_users', v_reach,
    'signed_in_users', v_signed_in,
    'signed_out_only_users', v_signed_out,
    'personal_devices', v_personal,
    'shared_devices', v_shared);
end;
$mg$;
revoke all on function public.mg_push_adoption_summary() from public, anon;
grant execute on function public.mg_push_adoption_summary() to authenticated;

commit;

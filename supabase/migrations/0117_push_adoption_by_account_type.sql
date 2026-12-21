-- 0117 — push reach split by account type, for the Command Center chart.
-- Adds ONE read-only function and changes no table, policy or existing function (0099 stays exactly as it is).
-- Counts only: no user ids, e-mail addresses, endpoints or device details leave the database. Administrators only.
--
-- Every account is counted once, in exactly one type:
--   ministry : profiles.role is admin, supervisor, inspector or registrar
--   company  : profiles.role is operator, OR the person is an active member of a company
--   public   : everyone else (a registered public account)
-- Not counted: deleted profiles and anonymous guest sessions, which have no e-mail address on the auth account (the same
-- test migration 0049 uses for a guest). A guest cannot register a device, so counting them would only make "not
-- reachable" look worse than it is.
-- Because of that, the three types add up to the number of real accounts, which can be lower than the all-profiles
-- total that mg_push_adoption_summary() (0099) reports. The screen uses this function's totals whenever it has them.
--
-- Per type: accounts, signed_in (a live device on an account that is signed in on it), signed_out_only (live devices,
-- all signed out). Not reachable = accounts - signed_in - signed_out_only.
--
-- Rollback: drop function public.mg_push_adoption_by_type(); the screen falls back to the single 0099 chart.
begin;

create or replace function public.mg_push_adoption_by_type()
returns jsonb language plpgsql stable security definer set search_path = public as $mg$
declare v jsonb;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if not public.mg_is_admin() then raise exception 'FORBIDDEN: administrators only'; end if;
  with acc as (
    select p.id,
           case
             when p.role::text in ('admin', 'supervisor', 'inspector', 'registrar') then 'ministry'
             when p.role::text = 'operator'
               or exists (select 1 from public.organization_members m where m.user_id = p.id and m.status = 'active') then 'company'
             else 'public'
           end as kind
      from public.profiles p
      join auth.users u on u.id = p.id
     where p.deleted_at is null
       and u.email is not null
  ), live as (
    select user_id, signed_out_at from public.push_subscriptions
     where revoked_at is null and expired_at is null
  ), st as (
    select a.kind,
           exists (select 1 from live l where l.user_id = a.id and l.signed_out_at is null) as signed_in,
           exists (select 1 from live l where l.user_id = a.id) as any_live
      from acc a
  )
  select jsonb_build_object(
    'ministry', jsonb_build_object(
      'accounts',        count(*) filter (where kind = 'ministry'),
      'signed_in',       count(*) filter (where kind = 'ministry' and signed_in),
      'signed_out_only', count(*) filter (where kind = 'ministry' and any_live and not signed_in)),
    'company', jsonb_build_object(
      'accounts',        count(*) filter (where kind = 'company'),
      'signed_in',       count(*) filter (where kind = 'company' and signed_in),
      'signed_out_only', count(*) filter (where kind = 'company' and any_live and not signed_in)),
    'public', jsonb_build_object(
      'accounts',        count(*) filter (where kind = 'public'),
      'signed_in',       count(*) filter (where kind = 'public' and signed_in),
      'signed_out_only', count(*) filter (where kind = 'public' and any_live and not signed_in)))
    into v
    from st;
  return v;
end;
$mg$;
revoke all on function public.mg_push_adoption_by_type() from public, anon;
grant execute on function public.mg_push_adoption_by_type() to authenticated;

commit;

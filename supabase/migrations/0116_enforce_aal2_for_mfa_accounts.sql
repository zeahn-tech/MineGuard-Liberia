-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0116: enforce the second factor on the SERVER.
--
-- WHY
--   Two-factor sign-in was enforced only by the app's screens. A person who knew a password could call
--   the Supabase API directly with the password-only (aal1) session and read or change data, because
--   no database rule looked at how the session was proven.
--
-- WHAT THIS DOES
--   An account that has a VERIFIED authenticator (auth.mfa_factors.status = 'verified') may use the data
--   API only with a session that proved the second factor (JWT claim aal = 'aal2'). Accounts without a
--   verified authenticator, guests (anonymous sessions), the anon role and the service role are not
--   affected at all.
--
--   A. mg_aal2_satisfied()  — the one rule: true when the session is aal2, or the account has no verified
--      authenticator, or there is no signed-in person. SECURITY DEFINER only because the auth schema is not
--      readable by client roles.
--   B. RESTRICTIVE policy "mg_aal2_required" on every public table and on storage.objects. Restrictive
--      policies are ANDed with the existing permissive ones, so nothing is widened. This covers table access
--      through REST, Realtime and the Storage API.
--   C. mg_pre_request() registered as PostgREST's pre-request hook (authenticator role setting
--      pgrst.db_pre_request). SECURITY DEFINER functions bypass row-level security, and most of this app's data
--      goes through them, so the hook refuses EVERY data-API call (tables and RPCs) from an aal1 session of an
--      MFA account with HTTP 403 / "insufficient_aal". If the check itself ever errors, the hook lets the request
--      through (the policies in B still apply) so a fault here cannot take the whole API down.
--
-- WHAT IS NOT CHANGED
--   Nobody is exempt, developers included: a developer who enrols an authenticator signs in with it like anyone
--   else. Edge Functions that use the service role are unaffected (they authenticate the caller themselves).
--   Existing aal1 sessions of enrolled accounts stop working until the person signs in again with the code; the
--   app sends them to the code step by itself.
--
-- ROLLBACK
--   supabase/maintenance/disable_aal2_enforcement.sql (documented in docs/34_AAL2_ENFORCEMENT.md).
--
-- NEW TABLES: supabase/checks/security_posture.sql fails the deployment if a public table lacks the policy;
--   add it with:  select public.mg_require_aal2('public.<table>'::regclass);
-- ===========================================================================
begin;

-- A. the rule ---------------------------------------------------------------
create or replace function public.mg_aal2_satisfied()
returns boolean
language sql stable security definer set search_path = public, pg_temp
as $mg$
  select case
    when auth.uid() is null then true
    when coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2' then true
    else not exists (
      select 1 from auth.mfa_factors f
       where f.user_id = auth.uid() and f.status = 'verified')
  end
$mg$;

revoke all on function public.mg_aal2_satisfied() from public, anon;
grant execute on function public.mg_aal2_satisfied() to authenticated, service_role;

-- B. restrictive policy on every table ----------------------------------------
create or replace function public.mg_require_aal2(p_table regclass)
returns void
language plpgsql security invoker set search_path = public, pg_temp
as $mg$
begin
  execute format('drop policy if exists mg_aal2_required on %s', p_table);
  execute format(
    'create policy mg_aal2_required on %s as restrictive for all to authenticated '
    'using ((select public.mg_aal2_satisfied())) with check ((select public.mg_aal2_satisfied()))',
    p_table);
end
$mg$;

revoke all on function public.mg_require_aal2(regclass) from public, anon, authenticated;

do $mg$
declare r record;
begin
  for r in
    select c.oid::regclass as tbl
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public' and c.relkind in ('r', 'p') and not c.relispartition
  loop
    perform public.mg_require_aal2(r.tbl);
  end loop;
  perform public.mg_require_aal2('storage.objects'::regclass);
end
$mg$;

-- C. the data-API gate (covers RPCs, which bypass row-level security) -----------------
create or replace function public.mg_pre_request()
returns void
language plpgsql stable security definer set search_path = public, pg_temp
as $mg$
declare
  v_ok boolean := true;
begin
  if coalesce(auth.jwt() ->> 'role', '') <> 'authenticated' then
    return;
  end if;
  begin
    v_ok := public.mg_aal2_satisfied();
  exception when others then
    v_ok := true; -- fail open: the table policies still apply, and one fault must not stop the whole API
  end;
  if not v_ok then
    raise exception 'insufficient_aal: this account uses two-factor sign-in; sign in again and enter your authenticator code'
      using errcode = 'PT403', hint = 'MFA_REQUIRED';
  end if;
end
$mg$;

revoke all on function public.mg_pre_request() from public;
grant execute on function public.mg_pre_request() to anon, authenticated, service_role;

do $mg$
begin
  -- The role exists on Supabase; the local test engine has none.
  if exists (select 1 from pg_roles where rolname = 'authenticator') then
    execute 'alter role authenticator set pgrst.db_pre_request = ''public.mg_pre_request''';
  end if;
end
$mg$;

notify pgrst, 'reload config';

commit;

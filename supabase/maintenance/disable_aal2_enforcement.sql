-- EMERGENCY ROLLBACK of migration 0116 (second-factor enforcement on the server). Review before running.
-- Run as the project owner (SQL editor). Safe to run twice. This does NOT touch accounts, factors or data;
-- it only removes the two server checks, after which two-factor is enforced by the app's screens alone.
begin;
do $mg$
declare r record;
begin
  if exists (select 1 from pg_roles where rolname = 'authenticator') then
    execute 'alter role authenticator reset pgrst.db_pre_request';
  end if;
  for r in
    select schemaname, tablename from pg_policies where policyname = 'mg_aal2_required'
  loop
    execute format('drop policy if exists mg_aal2_required on %I.%I', r.schemaname, r.tablename);
  end loop;
end
$mg$;
notify pgrst, 'reload config';
commit;
-- To turn it back on: re-run the body of supabase/migrations/0116_enforce_aal2_for_mfa_accounts.sql
-- (it is idempotent), or ship a new migration.

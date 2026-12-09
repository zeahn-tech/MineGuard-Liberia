-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0084: close the client privileges on the two tables 0078 / 0079 created.
--
-- supabase/checks/security_posture.sql (run after every production deploy) failed with
--   "excess client privileges: inspection_template_versions:authenticated/anon,
--                              inspection_assignments:authenticated/anon".
-- Cause: on the hosted platform a new table in public starts with ALL privileges for anon and
-- authenticated (TRUNCATE included). Earlier tables were closed by 0057 / explicit revokes; the tables
-- added by 0078 (inspection_template_versions) and 0079 (inspection_assignments) were not. Row level
-- security already blocked row access, so this is defence in depth, but TRUNCATE is not subject to RLS
-- and the posture check (rightly) forbids it.
--
-- Result, per table (the app's real needs, nothing more):
--   inspection_template_versions  authenticated: SELECT only  (rows are written by the definer trigger)
--   inspection_assignments        authenticated: SELECT, INSERT, UPDATE (RLS policies from 0079 decide rows)
--   anon: nothing on either.
-- Also repeats 0057's blanket TRUNCATE revoke so any other table created since is covered, and stops
-- tables created later by this role from starting with TRUNCATE for client roles.
--
-- Idempotent. ROLLBACK: grant back what is wanted (not advised).
-- ===========================================================================

begin;

revoke all on table public.inspection_template_versions from public, anon, authenticated;
revoke all on table public.inspection_assignments from public, anon, authenticated;
grant select on table public.inspection_template_versions to authenticated;
grant select, insert, update on table public.inspection_assignments to authenticated;

revoke truncate on all tables in schema public from anon, authenticated;
alter default privileges in schema public revoke truncate on tables from anon, authenticated;

commit;

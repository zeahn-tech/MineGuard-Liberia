-- ===========================================================================
-- MINEGUARD LIBERIA — grant PLATFORM DEVELOPER status to existing accounts (migration 0085)
--
-- Run it in the project the app really uses, as the database owner:
--   SUPABASE_ACCESS_TOKEN=<token> bun scripts/db-sql.ts supabase/maintenance/grant_developer.sql
--
-- BEFORE YOU RUN IT
--   1. Edit the email list below (nothing is committed to the repository on purpose).
--   2. Each person must already have an account that is VERIFIED (email confirmed) and is role 'admin'
--      (run supabase/maintenance/promote_to_admin.sql first if not). Anyone who does not match is skipped:
--      the statement returns only the rows it granted.
--
-- WHAT IT DOES: adds the account to public.platform_developers (idempotent; re-activates a revoked entry).
-- A developer passes every permission and admin check, and the Ministry cannot see, change or remove the
-- account. A developer still cannot open a confidential worker-voice identity (that stays Ministry-admin only).
-- The grant is audited (audit_log, platform_developers.insert / update). Sign out and back in afterwards.
-- ===========================================================================
with who as (
  select lower(e) as email
    from unnest(array[
      'replace-with-email-1@example.org',   -- <-- EDIT
      'replace-with-email-2@example.org'    -- <-- EDIT (or delete this line)
    ]) as e
)
insert into public.platform_developers (user_id, note)
select p.id, 'granted by owner script'
  from public.profiles p
  join who on lower(p.email) = who.email
  join auth.users u on u.id = p.id
 where p.role = 'admin' and p.deleted_at is null and u.email_confirmed_at is not null
on conflict (user_id) do update set revoked_at = null
returning user_id, granted_at;

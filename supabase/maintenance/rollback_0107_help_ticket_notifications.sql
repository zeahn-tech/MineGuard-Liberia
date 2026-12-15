-- ===========================================================================
-- ROLLBACK of migration 0107 (problem-report notifications). Not in supabase/migrations.
--   * stops notifying developers: drops the triggers and functions the migration added
--   * restores the 0034 link-path rule (no '/developer' links)
--   * deletes the 'help_ticket' notifications, their queued push messages and the 'help_ticket' push preferences
--     (the older constraints cannot be restored while such rows exist)
--   * the reports themselves (public.help_requests) are NOT touched
-- Then RE-APPLY supabase/migrations/0098_ministry_notices.sql (idempotent): it restores the twelve-category constraints and
-- the push functions (mg_push_categories, mg_push_category_for, mg_push_prefs_set, mg_push_audience_ok, the enqueue trigger).
-- Run order: this file, then 0098. After that remove the history row:
--   delete from supabase_migrations.schema_migrations where version = '0107';
-- ===========================================================================
begin;
drop trigger if exists help_requests_notify on public.help_requests;
drop trigger if exists platform_developers_seed_help_push on public.platform_developers;
drop function if exists public.mg_notify_on_help_ticket();
drop function if exists public.mg_seed_help_ticket_push();
delete from public.general_push_outbox where category = 'help_ticket';
delete from public.push_preferences where category = 'help_ticket';
delete from public.notifications where kind = 'help_ticket';
alter table public.notifications drop constraint if exists notifications_link_to_check;
alter table public.notifications add constraint notifications_link_to_check
  check (link_to ~ '^/(portal|operate|registry|invitation|join)(/[A-Za-z0-9._~:@!$&()*+,;=%-]*)*$');
commit;

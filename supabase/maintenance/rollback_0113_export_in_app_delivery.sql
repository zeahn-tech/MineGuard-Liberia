-- ===========================================================================
-- ROLLBACK of migration 0113 (scheduled exports delivered in the app). Not in supabase/migrations.
--   * stops in-app delivery: drops mg_export_notify_sweep, mg_export_download and the five-argument mg_export_schedule_save
--   * DELETES every in-app schedule (their delivery channel cannot exist without the column), the 'export_ready' notifications,
--     their queued push messages and the 'export_ready' push preferences (the older constraints cannot be restored while such
--     rows exist). Email schedules are NOT touched. Audit-log entries are kept.
--   * drops export_schedules.delivery
-- Then RE-APPLY, in this order (both are idempotent):
--     1. supabase/migrations/0108_help_ticket_notifications.sql  - restores the thirteen-category constraints, the notification kind
--        constraint and the push functions (mg_push_categories, mg_push_category_for, mg_push_prefs_set, mg_push_audience_ok,
--        the enqueue trigger)
--     2. supabase/migrations/0112_export_schedules.sql           - restores the four-argument mg_export_schedule_save, the
--        mg_export_claim_due and mg_export_schedules_mine
-- Also run:  select cron.unschedule('mineguard-export-notify-sweep');   (if you created that job)
-- After that remove the history row:
--     delete from supabase_migrations.schema_migrations where version = '0113';
-- ===========================================================================
begin;
drop function if exists public.mg_export_download(uuid);
drop function if exists public.mg_export_notify_sweep(integer);
drop function if exists public.mg_export_schedule_save(text, text, integer, integer, text);
delete from public.general_push_outbox where category = 'export_ready';
delete from public.push_preferences where category = 'export_ready';
delete from public.notifications where kind = 'export_ready';
delete from public.export_schedules where delivery = 'in_app';
alter table public.export_schedules drop constraint if exists export_schedules_delivery_check;
alter table public.export_schedules drop column if exists delivery;
commit;

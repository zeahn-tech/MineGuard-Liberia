-- Rollback for migration 0112 (scheduled exports). Run only if 0112 must be undone; the schedules are lost.
begin;
drop function if exists public.mg_export_report_result(uuid, boolean, text);
drop function if exists public.mg_export_build(uuid);
drop function if exists public.mg_export_claim_due(integer);
drop function if exists public.mg_export_schedule_delete(uuid);
drop function if exists public.mg_export_schedule_set_enabled(uuid, boolean);
drop function if exists public.mg_export_schedule_save(text, text, integer, integer);
drop function if exists public.mg_export_schedules_mine();
drop function if exists public.mg_export_report_allowed(uuid, text);
drop function if exists public.mg_export_next_run(text, integer, integer, timestamptz);
drop table if exists public.export_schedules;
commit;

-- Rollback for 0076. Loses ONLY reporter-sent files' records (report_attachments + the open log).
-- The files in the `report-uploads` bucket must be emptied in the Storage dashboard first (SQL cannot delete bucket bytes);
-- community reports, staff evidence and every other table are untouched.
begin;
drop policy if exists "report uploads staff read" on storage.objects;
drop function if exists public.mg_report_attachment_url(uuid, integer);
drop function if exists public.mg_claim_report_attachment_slot(text, bigint, text);
drop trigger if exists report_attachments_cap on public.report_attachments;
drop function if exists public.mg_report_attachments_cap();
drop table if exists public.report_attachment_url_audit;
drop table if exists public.report_attachments;
-- delete from storage.buckets where id = 'report-uploads';  -- only after the bucket is emptied
commit;

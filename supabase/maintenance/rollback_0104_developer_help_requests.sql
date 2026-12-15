-- Rollback for migration 0104. Deletes all problem reports. Screenshot FILES in the help-screenshots bucket must be
-- removed first from the Storage dashboard or API (Supabase blocks deleting a bucket that still holds objects).
begin;
drop function if exists public.mg_developer_set_help_request(uuid, text, text);
drop function if exists public.mg_developer_help_requests(text);
drop function if exists public.mg_submit_help_request(text, text, text, text);
drop policy if exists "help screenshots insert own" on storage.objects;
drop policy if exists "help screenshots developer read" on storage.objects;
drop policy if exists "help screenshots developer delete" on storage.objects;
drop function if exists public.mg_help_is_developer();
drop table if exists public.help_requests;
delete from storage.buckets where id = 'help-screenshots';
commit;

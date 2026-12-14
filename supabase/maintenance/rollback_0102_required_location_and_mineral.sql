-- Rollback for 0102: removes the two triggers and their functions. No data is changed.
begin;
drop trigger if exists community_reports_require_location on public.community_reports;
drop trigger if exists sites_require_mineral on public.sites;
drop function if exists public.mg_require_report_location();
drop function if exists public.mg_require_site_mineral();
commit;

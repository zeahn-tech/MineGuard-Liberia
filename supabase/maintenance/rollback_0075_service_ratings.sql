-- ===========================================================================
-- ROLLBACK of migration 0075 (service ratings and "was this helpful?" votes).
-- LOSES: every service rating (and its comment) and every helpful counter. Nothing else is touched:
-- 0075 changes no existing object. Export first if the data matters:
--   select * from public.service_ratings;  select * from public.content_helpful_daily;
-- Not in supabase/migrations (fresh installs and the suite apply everything there).
-- audit_log rows written for service_ratings stay (the trail is append-only).
-- ===========================================================================
begin;
drop function if exists public.mg_ratings_summary(integer);
drop function if exists public.record_page_helpful(text, boolean);
drop function if exists public.mg_my_ratings();
drop function if exists public.rate_report_by_code(text, integer, text);
drop function if exists public.mg_submit_rating(text, uuid, integer, text);
drop table if exists public.content_helpful_daily;
drop table if exists public.service_ratings;
commit;

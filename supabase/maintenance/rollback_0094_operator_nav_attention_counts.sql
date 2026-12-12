-- Rollback for migration 0094.
begin;
drop function if exists public.mg_operator_nav_attention_counts();
drop function if exists public.mg_operator_open_ministry_requests();
drop function if exists public.mg_nav_mark_seen(text);
drop table if exists public.nav_seen;
commit;

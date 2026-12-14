-- Rollback for 0103: removes the read-only function. No data is changed.
-- (The screen falls back to comparing names when the function is missing.)
begin;
drop function if exists public.mg_content_mine();
commit;

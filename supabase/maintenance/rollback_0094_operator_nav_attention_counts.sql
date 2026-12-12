-- Rollback for migration 0093.
begin;
drop function if exists public.mg_operator_nav_attention_counts();
commit;

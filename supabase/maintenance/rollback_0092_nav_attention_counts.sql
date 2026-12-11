-- Rollback for migration 0092. The two realtime publication additions are harmless and are left in place.
begin;
drop function if exists public.mg_nav_attention_counts();
commit;

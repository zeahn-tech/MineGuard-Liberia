-- Rollback for 0074: restore mg_push_claim from supabase/migrations/0072_general_push_gap_fixes.sql (copy the function verbatim and run it), then:
begin;
drop function if exists public.mg_push_audience_ok(uuid, uuid);
commit;
-- NOTE: do the function restore FIRST; dropping the helper while the 0074 claim is live would break delivery.

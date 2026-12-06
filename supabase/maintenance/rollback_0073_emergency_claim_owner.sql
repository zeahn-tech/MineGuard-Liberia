-- Rollback for 0073: restores the 0040 definition of mg_emergency_claim_push (re-opens the shared-device gap described in 0073).
-- Copy the function body verbatim from supabase/migrations/0040_emergency_alerts.sql (create or replace function public.mg_emergency_claim_push ... $mg$;), run it, then:
begin;
revoke all on function public.mg_emergency_claim_push(uuid, integer) from public, anon, authenticated;
grant execute on function public.mg_emergency_claim_push(uuid, integer) to service_role;
commit;

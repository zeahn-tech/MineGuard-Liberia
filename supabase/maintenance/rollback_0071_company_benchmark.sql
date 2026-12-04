-- Rollback for migration 0071 (company benchmark). The function is read-only and nothing else depends on it.
begin;
drop function if exists public.mg_company_benchmark(integer);
commit;

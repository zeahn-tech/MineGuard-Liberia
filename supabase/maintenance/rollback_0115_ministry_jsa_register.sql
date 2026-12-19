-- Removes everything migration 0115 added. Nothing else depended on it; no data is touched.
begin;
drop function if exists public.mg_jsa_history(uuid);
drop function if exists public.mg_jsa_register_counts(jsonb);
drop function if exists public.mg_jsa_register_facets();
drop function if exists public.mg_jsa_register(jsonb, integer, timestamptz, uuid);
drop function if exists public.mg_jsa_person_names(uuid[]);
drop function if exists public.mg_jsa_register_args(jsonb);
drop function if exists public.mg_jsa_risk_rank(jsonb);
drop index if exists public.jsa_register_order_idx;
drop index if exists public.jsa_reviewed_by_idx;
alter table public.job_safety_analyses drop column if exists sort_at;
commit;

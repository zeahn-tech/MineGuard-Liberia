-- Rollback of migration 0119 (JSA regulatory integration).
-- WARNING: dropping the jsa_id columns DELETES the explicit JSA references recorded on findings and incidents, and the
-- notification constraint is restored after removing the JSA notifications. Export first if the links are needed.
-- Then:  delete from supabase_migrations.schema_migrations where version = '0119';
begin;
drop trigger if exists job_safety_analyses_notify on public.job_safety_analyses;
drop function if exists public.mg_notify_on_jsa();
delete from public.notifications where kind = 'jsa_review';
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('ca_deadline','ca_decision','report_status',
                  'org_invitation','org_request','org_decision','org_role','org_status',
                  'org_site_request','worker_voice','inspection_assignment','inspection_decision','ministry_notice','help_ticket','export_ready'));
drop function if exists public.mg_jsa_review_history(uuid);
drop function if exists public.mg_jsa_actor_names(uuid, uuid[]);
drop function if exists public.mg_jsa_risk_report(jsonb);
drop function if exists public.mg_record_jsas(text, uuid);
drop function if exists public.mg_jsa_related(uuid);
drop function if exists public.mg_jsa_brief(uuid);
drop trigger if exists incidents_jsa_reference on public.incidents;
drop trigger if exists findings_jsa_reference on public.findings;
drop function if exists public.mg_check_jsa_reference();
drop index if exists public.incidents_jsa_idx;
drop index if exists public.findings_jsa_idx;
alter table public.incidents drop column if exists jsa_id;
alter table public.findings drop column if exists jsa_id;
commit;

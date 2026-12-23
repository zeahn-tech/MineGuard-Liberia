-- ============================================================================
-- MINEGUARD LIBERIA — migration 0124: audit log read performance
--
-- Two causes of slow audit screens: (1) audit_log had no index but its primary key, so "newest entries" and "one record's
-- history" checked every row's permissions first; (2) 0122 asked "is this JSA a draft?" once per JSA audit row.
-- WHO CAN READ WHAT IS UNCHANGED. mg_audit_entry_in_scope (the reference function) is untouched.
-- Index creation briefly blocks writes to these two tables. Idempotent.
-- Rollback: supabase/maintenance/rollback_0124_audit_log_read_performance.sql
-- ============================================================================
begin;

create index if not exists audit_log_created_idx on public.audit_log (created_at desc);
create index if not exists audit_log_entity_idx  on public.audit_log (entity_type, entity_id, created_at);
create index if not exists jsa_draft_idx         on public.job_safety_analyses (id) where status = 'draft';

-- Ids of the JSAs that are drafts now, read once per query. Empty for anyone without audit.read.
create or replace function public.mg_jsa_draft_ids()
returns text[] language sql stable security definer set search_path = public as $mg$
  select case when public.mg_has_permission('audit.read') then
    (select coalesce(array_agg(j.id::text), '{}'::text[]) from public.job_safety_analyses j where j.status = 'draft')
    else '{}'::text[] end
$mg$;
revoke all on function public.mg_jsa_draft_ids() from public, anon;
grant execute on function public.mg_jsa_draft_ids() to authenticated;

drop policy if exists "audit staff read" on public.audit_log;
create policy "audit staff read" on public.audit_log
  for select using (
    (entity_type <> 'job_safety_analyses' or (details -> 'after' ->> 'status' is distinct from 'draft'
      and coalesce(entity_id, '') not in (select unnest(public.mg_jsa_draft_ids()))))
    and (
    (select public.mg_audit_caller_mode()) = 'all'
    or (
      (select public.mg_audit_caller_mode()) in ('national', 'scoped')
      and case
            when public.mg_audit_is_nongeographic(entity_type)
              then (select public.mg_audit_caller_mode()) = 'national'
            -- site-owned rows: membership in the caller's visible-site set (computed once); anything the fast path
            -- cannot place on a site (areas, company-level rows, deleted sources) falls back to the full resolver.
            else coalesce(
                   public.mg_audit_row_site(entity_type, entity_id) = any ((select public.mg_audit_visible_sites())::uuid[]),
                   public.mg_audit_geo_in_scope(entity_type, entity_id, details))
          end
    )
    ));

notify pgrst, 'reload schema';
commit;

-- Rollback of 0124: restores the 0122 audit policy (same access, slower). Then:
--   delete from supabase_migrations.schema_migrations where version = '0124';
begin;
drop policy if exists "audit staff read" on public.audit_log;
create policy "audit staff read" on public.audit_log
  for select using (
    (entity_type <> 'job_safety_analyses' or (details -> 'after' ->> 'status' is distinct from 'draft' and not public.mg_jsa_is_draft(entity_id)))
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
drop function if exists public.mg_jsa_draft_ids();
drop index if exists public.audit_log_created_idx;
drop index if exists public.audit_log_entity_idx;
drop index if exists public.jsa_draft_idx;
notify pgrst, 'reload schema';
commit;

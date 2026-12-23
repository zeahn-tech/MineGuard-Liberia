-- Rollback of 0123: restores the 0122 read policy (same access, slower). Then:
--   delete from supabase_migrations.schema_migrations where version = '0123';
begin;
drop policy if exists "jsa read" on public.job_safety_analyses;
create policy "jsa read" on public.job_safety_analyses for select to authenticated using (
  prepared_by = auth.uid()
  or public.mg_can_review_jsa(site_id)
  or (status <> 'draft' and public.mg_has_permission('jsa.read') and exists (
        select 1 from public.sites s
         where s.id = site_id
           and public.mg_can_access_site_row(s.id, s.county, s.district, s.operator_name, s.organization_id))));
drop function if exists public.mg_jsa_review_site_ids();
drop function if exists public.mg_jsa_oversight_site_ids();
notify pgrst, 'reload schema';
commit;

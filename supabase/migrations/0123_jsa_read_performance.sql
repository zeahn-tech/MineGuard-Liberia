-- ============================================================================
-- MINEGUARD LIBERIA — migration 0123: JSA read performance
--
-- The "jsa read" policy called the permission functions once PER JSA ROW, so the Ministry register, its counts and the
-- risk report slowed in step with the number of JSAs (about 8 s for one scan of 50,000 on a local test database).
-- The same rule now works from two lists of site ids that are each worked out ONCE per query.
-- WHO CAN READ WHAT IS UNCHANGED (0122): own JSAs; JSAs of sites the caller may review; submitted-or-later JSAs of sites
-- inside a Ministry caller's scope. Nothing is cached or stored, so there is nothing that can drift.
-- Idempotent. Rollback: supabase/maintenance/rollback_0123_jsa_read_performance.sql
-- ============================================================================
begin;

-- Sites whose JSAs the caller may review: exactly mg_can_review_jsa(), as a set.
create or replace function public.mg_jsa_review_site_ids()
returns uuid[] language sql stable security definer set search_path = public as $mg$
  -- only the caller's own companies' sites are candidates, so a company user never pays for every site
  select coalesce(array_agg(s.id), '{}'::uuid[]) from public.sites s
   where s.organization_id in (select m.organization_id from public.organization_members m
                                where m.user_id = auth.uid() and m.status = 'active')
     and public.mg_can_review_jsa(s.id)
$mg$;

-- Sites inside the caller's Ministry JSA oversight scope (empty without jsa.read).
create or replace function public.mg_jsa_oversight_site_ids()
returns uuid[] language sql stable security definer set search_path = public as $mg$
  select case when public.mg_has_permission('jsa.read') then
    (select coalesce(array_agg(s.id), '{}'::uuid[]) from public.sites s
      where public.mg_can_access_site_row(s.id, s.county, s.district, s.operator_name, s.organization_id))
    else '{}'::uuid[] end
$mg$;

revoke all on function public.mg_jsa_review_site_ids() from public, anon;
revoke all on function public.mg_jsa_oversight_site_ids() from public, anon;
grant execute on function public.mg_jsa_review_site_ids() to authenticated;
grant execute on function public.mg_jsa_oversight_site_ids() to authenticated;

drop policy if exists "jsa read" on public.job_safety_analyses;
create policy "jsa read" on public.job_safety_analyses for select to authenticated using (
  prepared_by = (select auth.uid())
  or site_id = any ((select public.mg_jsa_review_site_ids())::uuid[])
  or (status <> 'draft' and site_id = any ((select public.mg_jsa_oversight_site_ids())::uuid[])));

notify pgrst, 'reload schema';
commit;

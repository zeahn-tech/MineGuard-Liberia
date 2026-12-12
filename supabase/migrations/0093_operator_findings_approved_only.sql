-- ===========================================================================
-- 0093 — Operators see a finding only once its inspection is APPROVED
--
-- A finding recorded on an inspection that is still a draft, under review or
-- rejected is Ministry working material. Until now the "findings read" policy
-- (0056) let anyone with access to the site read it, so a company's operator
-- members saw it on the Operator Findings screen the moment it was saved.
--
-- After this migration:
--   * Ministry staff (administrator, supervisor, inspector): unchanged — the
--     same site/scope rule as before.
--   * Everyone else (company operator members): the site rule AND the finding's
--     inspection is approved.
--
-- The check runs in a SECURITY DEFINER helper because operators cannot read
-- inspections themselves (that policy is staff-only).
--
-- Not touched: who can insert or update findings, corrective actions, evidence.
-- Idempotent. ROLLBACK: re-create "findings read" as
--   using (mg_can_access_site(site_id))   -- the 0056 definition
-- and drop function public.mg_finding_inspection_approved(uuid);
-- ===========================================================================

begin;

create or replace function public.mg_finding_inspection_approved(p_inspection_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
     and coalesce(
       (select i.status::text = 'approved'
          from public.inspections i
         where i.id = p_inspection_id),
       false)
$$;

-- Signed-in users only (the findings table is not readable by anon). The
-- function carries its own auth.uid() check and reveals one boolean.
revoke all on function public.mg_finding_inspection_approved(uuid) from public, anon;
grant execute on function public.mg_finding_inspection_approved(uuid) to authenticated;

drop policy if exists "findings read" on public.findings;
create policy "findings read" on public.findings
  for select
  using (
    public.mg_can_access_site(site_id)
    and (
      public.mg_is_staff()
      or public.mg_finding_inspection_approved(inspection_id)
    )
  );

commit;

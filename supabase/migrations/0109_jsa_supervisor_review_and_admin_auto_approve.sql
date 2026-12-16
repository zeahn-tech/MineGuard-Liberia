-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0109: JSA review and auto-approval roles, aligned with the owner's rule.
--
-- OWNER RULE (Dec 2026):
--   * A JSA is APPROVED by a company administrator, a site manager, a safety officer or a (company)
--     supervisor.
--   * A JSA written by a company administrator, a site manager or a safety officer is approved
--     automatically on submit. A supervisor's own JSA is NOT auto-approved: someone else reviews it.
--
-- WHAT THE DATABASE DID BEFORE (verified in 0043 and 0076):
--   * reviewers: company_admin, or site_manager / safety_officer assigned to the site. The company
--     role 'supervisor' could NOT review (0054 added the role but not this predicate); the
--     government 'supervisor' only holds jsa.read and still does not review.
--   * auto-approval: only site_manager / safety_officer assigned to the site; a company
--     administrator's JSA waited for a different reviewer.
--
-- WHAT THIS CHANGES (and nothing else):
--   A. mg_can_review_jsa(site): adds the company role 'supervisor' ASSIGNED to the site (same
--      assignment rule as site managers and safety officers). mg_jsa_review still refuses the
--      preparer reviewing their own JSA; the APPROVE confirmation word is unchanged. Because the
--      "jsa read" policy uses this predicate, an assigned supervisor can also read that site's JSAs.
--   B. mg_jsa_submit(): also auto-approves when the preparer is an active company administrator
--      of the site's approved company. Same column (auto_approved), same audit trail, same 0076
--      constraint; the RPC derives it from the caller's role, never from an argument.
--   C. SIDE EFFECT GUARD: 0044 used mg_can_review_jsa as "the same site-scoped safety authority" for
--      EMERGENCY CONTACTS. Widening it would have given supervisors control of those contacts.
--      The old rule moves, unchanged, into mg_is_site_safety_authority() and
--      mg_can_manage_emergency_contacts() is re-pointed at it, so emergency-contact authority is
--      exactly what it was.
--
-- New helper functions have EXECUTE revoked from clients (they are only called from inside
-- SECURITY DEFINER functions), so the pinned client allowlist is unchanged.
-- Not applied by this PR. Idempotent. ROLLBACK: restore mg_can_review_jsa from 0043, mg_jsa_submit
-- from 0076, mg_can_manage_emergency_contacts from 0044, then drop the two new functions.
-- ===========================================================================

begin;

-- the pre-0109 rule, kept verbatim for emergency contacts -------------------------------------------
create or replace function public.mg_is_site_safety_authority(p_site_id uuid)
returns boolean language sql stable security definer set search_path = public as $mg$
  select auth.uid() is not null and exists (
    select 1
      from public.sites s
      join public.organization_members m on m.organization_id = s.organization_id
      join public.organizations o on o.id = m.organization_id
     where s.id = p_site_id
       and m.user_id = auth.uid() and m.status = 'active' and o.status = 'approved'
       and (m.org_role = 'company_admin'
            or (m.org_role in ('site_manager','safety_officer')
                and exists (select 1 from public.site_assignments sa
                             where sa.user_id = m.user_id and sa.site_id = s.id and sa.revoked_at is null))))
$mg$;
revoke all on function public.mg_is_site_safety_authority(uuid) from public, anon, authenticated;

-- A. who may review (approve / reject) a JSA --------------------------------------------------------
create or replace function public.mg_can_review_jsa(p_site_id uuid)
returns boolean language sql stable security definer set search_path = public as $mg$
  select auth.uid() is not null and exists (
    select 1
      from public.sites s
      join public.organization_members m on m.organization_id = s.organization_id
      join public.organizations o on o.id = m.organization_id
     where s.id = p_site_id
       and m.user_id = auth.uid() and m.status = 'active' and o.status = 'approved'
       and (m.org_role = 'company_admin'
            or (m.org_role in ('site_manager','safety_officer','supervisor')
                and exists (select 1 from public.site_assignments sa
                             where sa.user_id = m.user_id and sa.site_id = s.id and sa.revoked_at is null))))
$mg$;

-- C. emergency contacts keep exactly their previous authority ---------------------------------------
create or replace function public.mg_can_manage_emergency_contacts(p_org uuid, p_site uuid)
returns boolean language sql stable security definer set search_path = public as $mg$
  select auth.uid() is not null and (
    (public.mg_is_company_admin(p_org)
       and (p_site is null or exists (select 1 from public.sites s where s.id = p_site and s.organization_id = p_org)))
    or (p_site is not null
        and exists (select 1 from public.sites s where s.id = p_site and s.organization_id = p_org)
        and public.mg_is_site_safety_authority(p_site)))
$mg$;

-- B. who is approved automatically ------------------------------------------------------------------
create or replace function public.mg_jsa_auto_approves(p_site_id uuid)
returns boolean language sql stable security definer set search_path = public as $mg$
  select auth.uid() is not null and (
    public.mg_is_site_lead(p_site_id)
    or exists (
      select 1
        from public.sites s
        join public.organization_members m on m.organization_id = s.organization_id
        join public.organizations o on o.id = m.organization_id
       where s.id = p_site_id
         and m.user_id = auth.uid() and m.status = 'active' and o.status = 'approved'
         and m.org_role = 'company_admin'))
$mg$;
revoke all on function public.mg_jsa_auto_approves(uuid) from public, anon, authenticated;

create or replace function public.mg_jsa_submit(p_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $mg$
declare v_row public.job_safety_analyses;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  select * into v_row from public.job_safety_analyses where id = p_id for update;
  if not found or v_row.prepared_by <> auth.uid() or not public.mg_can_prepare_jsa(v_row.site_id) then
    raise exception 'FORBIDDEN: you cannot submit this JSA';
  end if;
  if v_row.status <> 'draft' then raise exception 'CONFLICT: only a draft can be submitted'; end if;
  if jsonb_array_length(v_row.hazards) = 0 then raise exception 'INVALID: add at least one hazard with a control measure before submitting'; end if;

  update public.job_safety_analyses set status = 'submitted', submitted_at = now() where id = p_id
    returning * into v_row;

  -- Company administrators, and the site managers and safety officers of this site, do not wait for a reviewer.
  if public.mg_jsa_auto_approves(v_row.site_id) then
    update public.job_safety_analyses set
        status = 'approved', auto_approved = true,
        reviewed_by = auth.uid(), reviewed_at = now(),
        review_note = 'Approved automatically: prepared by a company administrator, site manager or safety officer.'
     where id = p_id returning * into v_row;
  end if;

  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'ai_assisted', v_row.ai_assisted,
                            'auto_approved', v_row.auto_approved);
end;
$mg$;

commit;

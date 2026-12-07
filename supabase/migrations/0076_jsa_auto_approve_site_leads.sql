-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0076: JSAs prepared by a site manager or safety officer
--                                      are approved automatically on submit.
--
-- Rule: when the PREPARER is an active site_manager or safety_officer who is assigned to the site,
-- mg_jsa_submit() takes the JSA straight through draft -> submitted -> approved in one transaction.
-- Nobody has to wait to review it. Every other worker's JSA still needs a DIFFERENT authorised
-- reviewer, exactly as before (migration 0043), and mg_jsa_review() is unchanged.
--
-- The 0043 invariant "approval needs a reviewer who is not the preparer" gets ONE narrow exception,
-- recorded explicitly: the new column auto_approved. A row may have reviewed_by = prepared_by only
-- when auto_approved is true, and only mg_jsa_submit() sets it (client writes are closed, and the
-- RPC derives it from the caller's role, never from an argument). The audit trigger records both
-- transitions, so an auto-approval is always distinguishable from a peer review.
--
-- Idempotent. ROLLBACK: restore mg_jsa_submit from 0043, drop the constraint below and re-add the
-- 0043 constraint, then drop column auto_approved (only after reviewing any auto_approved rows).
-- ===========================================================================

begin;

alter table public.job_safety_analyses
  add column if not exists auto_approved boolean not null default false;

alter table public.job_safety_analyses drop constraint if exists jsa_approval_needs_distinct_reviewer;
alter table public.job_safety_analyses
  add constraint jsa_approval_needs_distinct_reviewer check (
    status <> 'approved'
    or (reviewed_by is not null and reviewed_at is not null
        and (reviewed_by <> prepared_by or (auto_approved and reviewed_by = prepared_by))));

-- auto_approved can only ever be true on an approved row
alter table public.job_safety_analyses drop constraint if exists jsa_auto_approved_only_when_approved;
alter table public.job_safety_analyses
  add constraint jsa_auto_approved_only_when_approved check (not auto_approved or status = 'approved');

-- Is the caller an active site manager / safety officer assigned to this site?
create or replace function public.mg_is_site_lead(p_site_id uuid)
returns boolean language sql stable security definer set search_path = public as $mg$
  select auth.uid() is not null and exists (
    select 1
      from public.sites s
      join public.organization_members m on m.organization_id = s.organization_id
      join public.organizations o on o.id = m.organization_id
     where s.id = p_site_id
       and m.user_id = auth.uid() and m.status = 'active' and o.status = 'approved'
       and m.org_role in ('site_manager','safety_officer')
       and exists (select 1 from public.site_assignments sa
                    where sa.user_id = m.user_id and sa.site_id = s.id and sa.revoked_at is null))
$mg$;
revoke all on function public.mg_is_site_lead(uuid) from public, anon;
grant execute on function public.mg_is_site_lead(uuid) to authenticated;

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

  -- Site managers and safety officers of this site do not wait for a reviewer.
  if public.mg_is_site_lead(v_row.site_id) then
    update public.job_safety_analyses set
        status = 'approved', auto_approved = true,
        reviewed_by = auth.uid(), reviewed_at = now(),
        review_note = 'Approved automatically: prepared by a site manager or safety officer.'
     where id = p_id returning * into v_row;
  end if;

  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'ai_assisted', v_row.ai_assisted,
                            'auto_approved', v_row.auto_approved);
end;
$mg$;

commit;

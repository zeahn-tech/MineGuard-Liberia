-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0091 — an inspection is a record: who may add
-- evidence or findings to it, and when.
--
-- Until now anyone who could see an inspection's site could attach files to it
-- at any stage (draft, under review, even after approval), and any inspector
-- could record a finding on an approved inspection. This puts the rule in the
-- database, where it cannot be bypassed by a modified client:
--
--   EVIDENCE added to an inspection
--     part of the submission  : always accepted from the inspector who owns it.
--                               Checklist photos upload AFTER the inspection
--                               reaches the server (offline first), so a file
--                               CAPTURED before the inspection was submitted
--                               (captured_at <= submitted_at) belongs to it.
--     a later addition        : draft / rejected  -> owning inspector, supervisor, admin
--                               under review      -> supervisor, admin
--                               approved          -> admin only (an addendum)
--     anyone else (other inspectors, company operators): refused.
--   FINDINGS on an approved inspection: supervisor / admin only.
--
-- Raised as EVIDENCE_LOCKED / FINDING_LOCKED (permanent in the offline queue).
-- The app mirrors these rules in src/lib/evidence-governance.ts and labels files
-- added after submission / approval. Keep the two in step.
--
-- Deliberately narrow:
--   * Only inserts by a signed-in end user (auth.uid() is set); seeds, maintenance
--     SQL and the service role are unaffected. Existing rows are not touched.
--   * Only parent_type = 'inspection' evidence and findings; every other parent
--     (incidents, observations, corrective actions, community reports) is unchanged.
--   * If the parent inspection cannot be found, the existing policies decide.
--
-- Idempotent. ROLLBACK: drop trigger evidence_inspection_governance on
-- public.evidence; drop trigger findings_inspection_governance on public.findings;
-- ===========================================================================

begin;

create or replace function public.mg_evidence_inspection_governance()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  v_uid       uuid := auth.uid();
  v_status    text;
  v_inspector uuid;
  v_submitted timestamptz;
  v_role      text;
begin
  if new.parent_type::text <> 'inspection' or v_uid is null then
    return new;
  end if;

  select i.status::text, i.inspector_id, i.submitted_at
    into v_status, v_inspector, v_submitted
    from public.inspections i
   where i.id = new.parent_id;
  if not found then
    return new;
  end if;

  -- Administrators: any stage (after approval it is an addendum).
  if public.mg_is_admin() then
    return new;
  end if;

  -- Supervisors: any stage except an approved record.
  if public.mg_is_reviewer() then
    if v_status = 'approved' then
      raise exception 'EVIDENCE_LOCKED: this inspection is approved; only an administrator can add an addendum';
    end if;
    return new;
  end if;

  select p.role into v_role from public.profiles p where p.id = v_uid;
  if v_role = 'inspector' and v_inspector = v_uid then
    -- Part of the original submission (captured before it reached review).
    if new.captured_at is not null and v_submitted is not null
       and new.captured_at <= v_submitted then
      return new;
    end if;
    if v_status in ('draft', 'rejected') then
      return new;
    end if;
  end if;

  raise exception 'EVIDENCE_LOCKED: this inspection is submitted for review; evidence can no longer be added';
end;
$$;

drop trigger if exists evidence_inspection_governance on public.evidence;
create trigger evidence_inspection_governance
  before insert on public.evidence
  for each row execute function public.mg_evidence_inspection_governance();

create or replace function public.mg_finding_inspection_governance()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  v_status text;
begin
  if auth.uid() is null then
    return new;
  end if;

  select i.status::text into v_status
    from public.inspections i
   where i.id = new.inspection_id;

  if v_status = 'approved'
     and not public.mg_is_admin()
     and not public.mg_is_reviewer() then
    raise exception 'FINDING_LOCKED: this inspection is approved; only a supervisor or administrator can record a finding';
  end if;
  return new;
end;
$$;

drop trigger if exists findings_inspection_governance on public.findings;
create trigger findings_inspection_governance
  before insert on public.findings
  for each row execute function public.mg_finding_inspection_governance();

revoke all on function public.mg_evidence_inspection_governance() from public, anon, authenticated;
revoke all on function public.mg_finding_inspection_governance()  from public, anon, authenticated;

commit;

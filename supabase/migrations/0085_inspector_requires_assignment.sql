-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0085 — an INSPECTOR starts an inspection from an ASSIGNMENT
--
-- Product rule: administrators and supervisors decide what is inspected, where
-- and by whom (0079). An inspector no longer picks a site + template on their
-- own; they start the work they were assigned. Administrators and supervisors
-- keep the ability to record an unscheduled inspection themselves.
--
-- The app already enforces this (no "New inspection" for inspectors, and
-- createDraft refuses an inspector without an assignment). This migration makes
-- the DATABASE the boundary, so a modified client or a direct API call cannot
-- bypass it.
--
-- Deliberately narrow:
--   * Applies only to inserts made by a signed-in end user (auth.uid() is set)
--     who is the inspection's inspector and holds the 'inspector' role.
--     Seeds, maintenance SQL and the service role (no auth.uid()) are unaffected.
--   * It only requires that an assignment id is SUPPLIED. Everything about that
--     id is still validated by mg_inspection_link_assignment (0079): it must be
--     the caller's own assignment for the same site and template, else
--     ASSIGNMENT_MISMATCH. An assignment cancelled while the phone was offline
--     is still accepted and the field work kept (the link is dropped, as
--     before) — work already done is never lost.
--   * It must run BEFORE the link trigger, which nulls the id for a closed
--     assignment. BEFORE triggers fire in name order; 'inspections_assignment_
--     required' sorts ahead of 'inspections_link_assignment'.
--
-- Rollout: ship the app first and let devices sync their queued work, then apply
-- this. A draft created offline by an inspector on an OLDER app version (no
-- assignment) would be refused at sync with ASSIGNMENT_REQUIRED. Existing rows
-- are not touched.
--
-- Idempotent. ROLLBACK: drop trigger inspections_assignment_required on public.inspections;
-- (the function can stay; nothing else calls it).
-- ===========================================================================

begin;

create or replace function public.mg_inspection_require_assignment()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if new.assignment_id is null
     and auth.uid() is not null
     and new.inspector_id = auth.uid()
     and exists (
       select 1 from public.profiles p
        where p.id = new.inspector_id and p.role = 'inspector'
     )
  then
    raise exception 'ASSIGNMENT_REQUIRED: an inspector starts an inspection from an assignment';
  end if;
  return new;
end;
$$;

drop trigger if exists inspections_assignment_required on public.inspections;
create trigger inspections_assignment_required
  before insert on public.inspections
  for each row execute function public.mg_inspection_require_assignment();

revoke all on function public.mg_inspection_require_assignment() from public, anon, authenticated;

commit;

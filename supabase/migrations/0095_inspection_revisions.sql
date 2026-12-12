-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0095 — a rejected inspection can be revised.
--
-- Until now a rejection was a dead end: the inspection was `rejected` for good,
-- the inspector was not told, the assignment had already completed, and nothing
-- let them redo the work. The rejected record stays untouched (it is the audit
-- trail); the correction is a NEW inspection linked to it:
--
--   * A reviewer must say WHAT must be corrected: rejecting needs a review note
--     (REVIEW_NOTE_REQUIRED).
--   * Rejecting opens a fresh assignment for the same inspector, site and
--     template, due in 7 days, whose note carries the reason and which points at
--     the rejected inspection (inspection_assignments.revises_inspection_id). The
--     inspector finds it under "Assigned to you" like any other assignment.
--     Best effort: if it cannot be created (the template was unpublished since,
--     the assignee is no longer staff) the rejection itself still goes through,
--     and a reviewer can assign it by hand.
--   * The inspection started from that assignment records revision_of (the
--     rejected inspection) and revision_number (2, 3, ...). One revision per
--     rejected inspection.
--   * A rejected record is closed like an approved one: no new evidence from the
--     inspector or a supervisor (an administrator may add an addendum). The
--     correction belongs in the revision.
--   * The Inspections list reports revision_number.
--
-- Everything is additive; existing rows are untouched. Idempotent.
-- ROLLBACK: drop triggers inspections_review_note_required,
-- inspections_assignment_revision, inspections_open_revision on public.inspections;
-- re-run the 0091 definition of mg_evidence_inspection_governance and the 0089
-- definition of mg_inspections_page and the 0082 definition of mg_notify_on_assignment.
-- ===========================================================================

begin;

alter table public.inspections
  add column if not exists revision_of     uuid references public.inspections(id),
  add column if not exists revision_number integer not null default 1 check (revision_number >= 1);
create unique index if not exists inspections_revision_of_uniq
  on public.inspections (revision_of) where revision_of is not null;

alter table public.inspection_assignments
  add column if not exists revises_inspection_id uuid references public.inspections(id);

-- 1. Rejecting needs a reason ----------------------------------------------------------------------------------------
create or replace function public.mg_inspection_review_note_required()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if old.status = 'under_review'
     and new.status = 'rejected'
     and auth.uid() is not null
     and btrim(coalesce(new.review_note, '')) = '' then
    raise exception 'REVIEW_NOTE_REQUIRED: say what must be corrected before rejecting an inspection';
  end if;
  return new;
end;
$$;

drop trigger if exists inspections_review_note_required on public.inspections;
create trigger inspections_review_note_required
  before update on public.inspections
  for each row execute function public.mg_inspection_review_note_required();

-- 2. A rejection opens the revision assignment ----------------------------------------------------------------------------
create or replace function public.mg_inspection_open_revision()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  begin
    insert into public.inspection_assignments
      (site_id, template_id, assignee_id, assigned_by, due_at, note, revises_inspection_id)
    values
      (new.site_id, new.template_id, new.inspector_id, coalesce(auth.uid(), new.reviewer_id),
       now() + interval '7 days',
       'Revision requested: ' || left(btrim(coalesce(new.review_note, '')), 400),
       new.id);
  exception when others then
    raise warning 'revision assignment not created for inspection %: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;

drop trigger if exists inspections_open_revision on public.inspections;
create trigger inspections_open_revision
  after update on public.inspections
  for each row
  when (old.status = 'under_review' and new.status = 'rejected')
  execute function public.mg_inspection_open_revision();

-- 3. An inspection started from a revision assignment records what it revises --------------------------------------
-- Runs BEFORE mg_inspection_link_assignment (0079; 'assignment_revision' sorts
-- ahead of 'link_assignment'), so a revision started against an assignment that
-- was cancelled while the phone was offline still keeps its lineage.
create or replace function public.mg_inspection_link_revision()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  v_parent_id uuid;
  p record;
begin
  if new.assignment_id is null then
    return new;
  end if;
  select a.revises_inspection_id into v_parent_id
    from public.inspection_assignments a where a.id = new.assignment_id;
  if v_parent_id is null then
    return new;
  end if;
  select i.id, i.status::text as status, i.site_id, i.template_id, i.inspector_id, i.revision_number
    into p from public.inspections i where i.id = v_parent_id;
  if not found
     or p.status <> 'rejected'
     or p.site_id <> new.site_id
     or p.template_id <> new.template_id
     or p.inspector_id <> new.inspector_id then
    raise exception 'REVISION_MISMATCH: this is not a revision of that rejected inspection';
  end if;
  new.revision_of := p.id;
  new.revision_number := p.revision_number + 1;
  return new;
end;
$$;

drop trigger if exists inspections_assignment_revision on public.inspections;
create trigger inspections_assignment_revision
  before insert on public.inspections
  for each row execute function public.mg_inspection_link_revision();

-- 4. A rejected record is closed like an approved one (0091 refined) -------------------------------------------------------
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

  -- Administrators: any stage (after approval or rejection it is an addendum).
  if public.mg_is_admin() then
    return new;
  end if;

  -- Supervisors: any stage except a closed (approved or rejected) record.
  if public.mg_is_reviewer() then
    if v_status in ('approved', 'rejected') then
      raise exception 'EVIDENCE_LOCKED: this inspection is closed; only an administrator can add an addendum';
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
    if v_status = 'draft' then
      return new;
    end if;
  end if;

  raise exception 'EVIDENCE_LOCKED: this inspection is submitted for review; evidence can no longer be added';
end;
$$;

-- 5. The list reports the revision number (0089 + one key) -------------------------------------------------------------------
create or replace function public.mg_inspections_page(
  p_before timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 500
)
returns setof jsonb
language sql
stable
security invoker
set search_path = public
as $mg$
  select jsonb_build_object(
    '_id', i.id,
    'siteId', i.site_id,
    'siteCode', s.code,
    'siteName', s.name,
    'county', s.county,
    'status', i.status,
    'submittedAt', case when i.submitted_at is null
                        then null
                        else extract(epoch from i.submitted_at) * 1000 end,
    'createdAt', extract(epoch from i.created_at) * 1000,
    'inspectorId', i.inspector_id,
    'assignmentId', i.assignment_id,
    'revisionNumber', i.revision_number,
    'cursorAt', extract(epoch from i.created_at) * 1000,
    'cursorId', i.id::text
  )
  from public.inspections i
  join public.sites s on s.id = i.site_id
  where (p_before is null
         or (i.created_at, i.id) < (p_before, p_before_id))
  order by i.created_at desc, i.id desc
  limit coalesce(greatest(p_limit, 1), 500)
$mg$;

-- 6. A revision assignment is announced by the decision notification (0097), not by "new assignment" ---------------------
create or replace function public.mg_notify_on_assignment()
returns trigger language plpgsql security definer set search_path = public as $mg$
declare v_site text; v_template text;
begin
  begin
    if tg_op = 'INSERT' then
      if new.assignee_id is distinct from new.assigned_by and new.revises_inspection_id is null then
        select s.code || ' — ' || s.name into v_site from public.sites s where s.id = new.site_id;
        select t.name into v_template from public.inspection_templates t where t.id = new.template_id;
        perform public.mg_notify(
          new.assignee_id, 'asg:' || new.id, 'inspection_assignment', 'info',
          'New inspection assigned',
          coalesce(v_template, 'Inspection') || ' at ' || coalesce(v_site, 'a site')
            || '. Due ' || to_char(new.due_at at time zone 'UTC', 'YYYY-MM-DD') || '.',
          '/portal/inspections');
      end if;
    elsif tg_op = 'UPDATE' and old.status = 'open' and new.status <> 'open' then
      update public.notifications
         set resolved_at = now()
       where user_id = old.assignee_id and source_key = 'asg:' || old.id and resolved_at is null;
    end if;
  exception when others then
    raise warning 'assignment notification failed: %', sqlerrm;   -- never block the real action
  end;
  return new;
end;
$mg$;
revoke all on function public.mg_notify_on_assignment() from public, anon, authenticated;

revoke all on function public.mg_inspection_review_note_required() from public, anon, authenticated;
revoke all on function public.mg_inspection_open_revision()        from public, anon, authenticated;
revoke all on function public.mg_inspection_link_revision()        from public, anon, authenticated;

commit;

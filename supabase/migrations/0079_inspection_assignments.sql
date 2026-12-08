-- ============================================================================
-- MINEGUARD LIBERIA — migration 0079: inspection assignments + template scoping
--
-- Remaining gaps from the Inspection Template review (0078 fixed the first
-- three):
--
--  4. NO ASSIGNMENT / SCHEDULING. Inspectors chose what to inspect themselves
--     and nobody could see what was overdue. New table
--     inspection_assignments: an administrator or supervisor assigns a site +
--     template to a named staff member with a due date. The assignee starts it
--     from "My assignments"; the inspection is linked (inspections.
--     assignment_id) and the assignment completes automatically when that
--     inspection is submitted. Open + past due_at = overdue (computed, not
--     stored, so it can never go stale).
--       * Offline-safe: if an assignment was cancelled (or already done) while
--         the device was offline, the inspection still syncs — it is simply
--         not linked. Work is never lost to a scheduling change.
--       * A link to someone else's assignment, or to a different site or
--         template, is refused (ASSIGNMENT_MISMATCH).
--
--  5. (Reviewed, deliberately NOT changed.) Operators read inspections at
--     their own sites read-only, so they legitimately read templates to lay
--     those answers out. What they can read of the VERSION history is tightened
--     below: only the layouts of inspections they can already see (staff: all).
--
--  6. NO WAY TO LIMIT A TEMPLATE TO CERTAIN SITES. inspection_templates.
--     mineral_types (null/empty = every site). A restricted template can only
--     be used — and assigned — for a site whose mineral_type matches
--     (case-insensitive); otherwise TEMPLATE_NOT_FOR_SITE.
--
--  7. MORE QUESTION TYPES. 'date' (YYYY-MM-DD) and 'multiselect' (a list of the
--     question's options) join boolean/text/select/number. The required-answer
--     rule from 0078 understands them.
--       NOT INCLUDED: photo and signature questions. They need the evidence
--       storage + offline upload pipeline and deserve their own design.
--
-- Idempotent. No existing row is modified.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 5. Template VERSION history: staff, or an operator for the layouts of
--    inspections they can already see (the inspections RLS applies inside the
--    subquery). 0078 made this staff-only, which would have left operators
--    unable to read the answers of their own sites' inspections correctly.
-- ---------------------------------------------------------------------------
drop policy if exists "template versions read" on public.inspection_template_versions;
create policy "template versions read" on public.inspection_template_versions
  for select
  using (
    public.mg_is_staff()
    or exists (
      select 1 from public.inspections i
       where i.template_id = inspection_template_versions.template_id
         and i.template_version = inspection_template_versions.version
    )
  );

-- ---------------------------------------------------------------------------
-- 6. Mineral scoping.
-- ---------------------------------------------------------------------------
-- jsonb array of strings (like `sections`), e.g. ["Gold","Iron ore"]; null/[] = all.
alter table public.inspection_templates
  add column if not exists mineral_types jsonb
  check (mineral_types is null or jsonb_typeof(mineral_types) = 'array');

-- true when the template is unrestricted or the site's mineral is listed.
-- An unknown template id answers true so the foreign key reports it instead.
create or replace function public.mg_template_fits_site(p_template uuid, p_site uuid)
returns boolean
language sql
stable
security definer set search_path = public
as $$
  select coalesce(
    (select t.mineral_types is null
            or jsonb_array_length(t.mineral_types) = 0
            or exists (
                 select 1
                   from public.sites s
                  where s.id = p_site
                    and lower(btrim(s.mineral_type)) in (
                          select lower(btrim(x)) from jsonb_array_elements_text(t.mineral_types) as x)
               )
       from public.inspection_templates t
      where t.id = p_template),
    true)
$$;

-- ---------------------------------------------------------------------------
-- 4. Assignments.
-- ---------------------------------------------------------------------------
create table if not exists public.inspection_assignments (
  id           uuid primary key default gen_random_uuid(),
  site_id      uuid not null references public.sites(id),
  template_id  uuid not null references public.inspection_templates(id),
  assignee_id  uuid not null references public.profiles(id),
  assigned_by  uuid not null references public.profiles(id),
  due_at       timestamptz not null,
  note         text,
  status       text not null default 'open'
               check (status in ('open', 'completed', 'cancelled')),
  completed_at timestamptz,
  cancelled_at timestamptz,
  created_at   timestamptz not null default now()
);
create index if not exists inspection_assignments_assignee_idx
  on public.inspection_assignments (assignee_id, status);
create index if not exists inspection_assignments_site_idx
  on public.inspection_assignments (site_id);

alter table public.inspections
  add column if not exists assignment_id uuid references public.inspection_assignments(id);
create unique index if not exists inspections_assignment_uniq
  on public.inspections (assignment_id) where assignment_id is not null;

alter table public.inspection_assignments enable row level security;

-- Live updates: an assignee sees a new assignment appear without refreshing.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1 from pg_publication_tables
        where pubname = 'supabase_realtime' and schemaname = 'public'
          and tablename = 'inspection_assignments') then
    alter publication supabase_realtime add table public.inspection_assignments;
  end if;
end $$;

drop policy if exists "assignments read" on public.inspection_assignments;
create policy "assignments read" on public.inspection_assignments
  for select
  using (
    assignee_id = auth.uid()
    or (public.mg_is_reviewer() and public.mg_can_access_site(site_id))
  );

drop policy if exists "assignments insert" on public.inspection_assignments;
create policy "assignments insert" on public.inspection_assignments
  for insert
  with check (public.mg_is_reviewer() and public.mg_can_access_site(site_id));

drop policy if exists "assignments update" on public.inspection_assignments;
create policy "assignments update" on public.inspection_assignments
  for update
  using (public.mg_is_reviewer() and public.mg_can_access_site(site_id));

create or replace function public.mg_guard_assignment()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if not public.mg_is_reviewer() then
      raise exception 'FORBIDDEN: only an administrator or supervisor can assign inspections';
    end if;
    new.assigned_by := auth.uid();          -- attribution is the session, never the client
    new.status := 'open';
    new.completed_at := null;
    new.cancelled_at := null;
    if not exists (
      select 1 from public.profiles
       where id = new.assignee_id and role in ('admin', 'supervisor', 'inspector')
    ) then
      raise exception 'ASSIGNEE_NOT_STAFF: inspections can only be assigned to staff';
    end if;
    if not exists (
      select 1 from public.inspection_templates
       where id = new.template_id and active and archived_at is null
    ) then
      raise exception 'ASSIGNMENT_TEMPLATE_UNAVAILABLE: the template is not published';
    end if;
    if not public.mg_template_fits_site(new.template_id, new.site_id) then
      raise exception 'TEMPLATE_NOT_FOR_SITE: this template is not used for this site''s mineral';
    end if;
    return new;
  end if;

  -- UPDATE: who/where/what are fixed; only due date + note move, and an open
  -- assignment can be cancelled. 'completed' is set only by the submission
  -- trigger below (it raises a transaction-local flag).
  if new.site_id is distinct from old.site_id
     or new.template_id is distinct from old.template_id
     or new.assignee_id is distinct from old.assignee_id
     or new.assigned_by is distinct from old.assigned_by
     or new.created_at is distinct from old.created_at then
    raise exception 'IMMUTABLE: an assignment''s site, template and assignee cannot change';
  end if;
  if new.status is distinct from old.status then
    if old.status <> 'open' then
      raise exception 'ASSIGNMENT_CLOSED: this assignment is already % ', old.status;
    end if;
    if new.status = 'cancelled' then
      new.cancelled_at := now();
    elsif new.status = 'completed' then
      if coalesce(current_setting('mg.assignment_system', true), '') <> '1' then
        raise exception 'FORBIDDEN: an assignment completes when its inspection is submitted';
      end if;
      new.completed_at := now();
    end if;
  elsif old.status <> 'open'
        and (new.due_at is distinct from old.due_at or new.note is distinct from old.note) then
    raise exception 'ASSIGNMENT_CLOSED: this assignment is already %', old.status;
  end if;
  return new;
end;
$$;

drop trigger if exists inspection_assignments_guard on public.inspection_assignments;
create trigger inspection_assignments_guard
  before insert or update on public.inspection_assignments
  for each row execute function public.mg_guard_assignment();

drop trigger if exists inspection_assignments_audit on public.inspection_assignments;
create trigger inspection_assignments_audit
  after insert or update on public.inspection_assignments
  for each row execute function public.mg_audit_row();

-- Inspections: link to the assignment + enforce mineral scoping on every draft.
create or replace function public.mg_inspection_link_assignment()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  a public.inspection_assignments%rowtype;
begin
  if not public.mg_template_fits_site(new.template_id, new.site_id) then
    raise exception 'TEMPLATE_NOT_FOR_SITE: this template is not used for this site''s mineral';
  end if;
  if new.assignment_id is not null then
    select * into a from public.inspection_assignments where id = new.assignment_id;
    if not found
       or a.assignee_id <> new.inspector_id
       or a.site_id <> new.site_id
       or a.template_id <> new.template_id then
      raise exception 'ASSIGNMENT_MISMATCH: this inspection does not match the assignment';
    end if;
    -- Cancelled / already done / already linked: keep the work, drop the link.
    if a.status <> 'open'
       or exists (select 1 from public.inspections where assignment_id = new.assignment_id) then
      new.assignment_id := null;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists inspections_link_assignment on public.inspections;
create trigger inspections_link_assignment
  before insert on public.inspections
  for each row execute function public.mg_inspection_link_assignment();

create or replace function public.mg_inspection_complete_assignment()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if new.assignment_id is not null and old.status = 'draft' and new.status <> 'draft' then
    perform set_config('mg.assignment_system', '1', true);
    update public.inspection_assignments
       set status = 'completed'
     where id = new.assignment_id and status = 'open';
    perform set_config('mg.assignment_system', '', true);
  end if;
  return new;
end;
$$;

drop trigger if exists inspections_complete_assignment on public.inspections;
create trigger inspections_complete_assignment
  after update on public.inspections
  for each row execute function public.mg_inspection_complete_assignment();

-- Reviewers pick an assignee from this list (profiles are otherwise readable
-- by self/admin only). Staff only, reviewers only; no email beyond what a
-- reviewer needs to tell two people apart.
create or replace function public.mg_assignable_staff()
returns table (id uuid, name text, email text, role text, scope text, county text)
language sql
stable
security definer set search_path = public
as $$
  select p.id, p.name, p.email, p.role::text, p.scope::text, p.county
    from public.profiles p
   where public.mg_is_reviewer()
     and p.role in ('admin', 'supervisor', 'inspector')
   order by coalesce(p.name, p.email)
$$;
revoke all on function public.mg_assignable_staff() from public, anon;
grant execute on function public.mg_assignable_staff() to authenticated;

-- ---------------------------------------------------------------------------
-- 7. Required-answer rule learns 'date' and 'multiselect'.
-- ---------------------------------------------------------------------------
create or replace function public.mg_count_missing_required(p_sections jsonb, p_answers jsonb)
returns integer
language sql
stable
as $$
  select count(*)::integer
    from jsonb_array_elements(coalesce(p_sections, '[]'::jsonb)) with ordinality as s(sec, si)
    cross join lateral jsonb_array_elements(coalesce(s.sec->'questions', '[]'::jsonb))
                       with ordinality as q(qd, qi)
    cross join lateral (
      select coalesce(p_answers, '{}'::jsonb) -> ((s.si - 1)::text || ':' || (q.qi - 1)::text) as a
    ) ans
   where coalesce((q.qd->>'required')::boolean, false)
     -- coalesce: an absent answer makes every comparison NULL, which must
     -- count as UNANSWERED, not silently pass.
     and not coalesce(
       case q.qd->>'answerType'
         when 'boolean' then jsonb_typeof(ans.a) = 'boolean'
         when 'number'  then jsonb_typeof(ans.a) = 'number'
         when 'select'  then jsonb_typeof(ans.a) = 'string'
                             and coalesce(q.qd->'options', '[]'::jsonb) @> jsonb_build_array(ans.a)
         when 'text'    then jsonb_typeof(ans.a) = 'string' and btrim(ans.a #>> '{}') <> ''
         when 'date'    then jsonb_typeof(ans.a) = 'string'
                             and (ans.a #>> '{}') ~ '^\d{4}-\d{2}-\d{2}$'
         when 'multiselect' then jsonb_typeof(ans.a) = 'array'
                             and jsonb_array_length(ans.a) > 0
                             and coalesce(q.qd->'options', '[]'::jsonb) @> ans.a
         else                jsonb_typeof(ans.a) not in ('null')   -- unknown type: any answer
       end,
       false);
$$;

-- Posture (see 0078): internal helpers/triggers are not part of the API.
revoke all on function public.mg_template_fits_site(uuid, uuid)       from public, anon, authenticated;
revoke all on function public.mg_guard_assignment()                   from public, anon, authenticated;
revoke all on function public.mg_inspection_link_assignment()         from public, anon, authenticated;
revoke all on function public.mg_inspection_complete_assignment()     from public, anon, authenticated;
revoke all on function public.mg_count_missing_required(jsonb, jsonb) from public, anon, authenticated;

commit;

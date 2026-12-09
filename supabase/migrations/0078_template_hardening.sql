-- ============================================================================
-- MINEGUARD LIBERIA — migration 0078: inspection template hardening
--
-- Three gaps found in the Inspection Template review, fixed together because
-- they share the same tables:
--
--  1. TEMPLATE WRITES WERE STAFF-WIDE IN THE DATABASE. The editor and the data
--     layer require an administrator, but the RLS insert/update policies and
--     mg_guard_template_write() only required mg_is_staff() — so any
--     inspector or supervisor calling the API directly could edit or publish a
--     template. Both now require mg_is_admin().
--
--  2. NO TEMPLATE VERSIONING. Answers are keyed by position (`section:question`),
--     so an administrator inserting or reordering a question silently
--     re-attached every existing draft and submission's answers to the wrong
--     questions. Fix: inspection_templates.version (server-owned, bumped when
--     `sections` changes), an append-only inspection_template_versions table
--     holding every version's layout, and inspections.template_version pinned
--     at creation (immutable afterwards) so an inspection is always read
--     against the layout it was answered on.
--       BACKFILL CAVEAT: every template starts at version 1 here. Inspections
--       that predate this migration are pinned to version 1 = the layout the
--       template has TODAY; edits made before this migration were never
--       recorded and cannot be recovered.
--
--  3. REQUIRED QUESTIONS WERE NOT ENFORCED. The form drew an asterisk, but
--     submission never checked it. A draft → submitted transition is now
--     refused (REQUIRED_ANSWERS_MISSING) while any required question of the
--     inspection's pinned template version is unanswered. Applies to every
--     role, administrators included — this is data integrity, not access.
--
-- Idempotent (if-not-exists / create-or-replace / drop-if-exists). No existing
-- row is modified except by the column defaults described above.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- 1. Template writes: administrators only.
-- ---------------------------------------------------------------------------

create or replace function public.mg_guard_template_write()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    raise exception 'ARCHIVE_ONLY: templates are archived, not deleted';
  end if;
  if not public.mg_is_admin() then
    raise exception 'FORBIDDEN: administrator required to manage templates';
  end if;
  return coalesce(new, old);
end;
$$;

drop policy if exists "templates insert" on public.inspection_templates;
create policy "templates insert" on public.inspection_templates
  for insert
  with check (public.mg_is_admin());

drop policy if exists "templates update" on public.inspection_templates;
create policy "templates update" on public.inspection_templates
  for update
  using (public.mg_is_admin());

-- ---------------------------------------------------------------------------
-- 2. Template versions.
-- ---------------------------------------------------------------------------

alter table public.inspection_templates
  add column if not exists version integer not null default 1;

create table if not exists public.inspection_template_versions (
  template_id uuid        not null references public.inspection_templates(id),
  version     integer     not null,
  name        text        not null,
  sections    jsonb       not null,
  created_at  timestamptz not null default now(),
  primary key (template_id, version)
);

alter table public.inspection_template_versions enable row level security;

-- Readable by staff (they fill in and review inspections). No client write
-- policy exists: rows are written only by the security-definer trigger below.
drop policy if exists "template versions read" on public.inspection_template_versions;
create policy "template versions read" on public.inspection_template_versions
  for select
  using (public.mg_is_staff());

-- Backfill: every existing template is version 1 as it stands today.
insert into public.inspection_template_versions (template_id, version, name, sections)
select id, version, name, sections from public.inspection_templates
on conflict do nothing;

-- Version is server-owned: bumped when the layout changes, never client-set.
create or replace function public.mg_template_version_stamp()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    new.version := 1;
  elsif new.sections is distinct from old.sections then
    new.version := old.version + 1;
  else
    new.version := old.version;
  end if;
  return new;
end;
$$;

drop trigger if exists inspection_templates_version_stamp on public.inspection_templates;
create trigger inspection_templates_version_stamp
  before insert or update on public.inspection_templates
  for each row execute function public.mg_template_version_stamp();

create or replace function public.mg_template_version_record()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  insert into public.inspection_template_versions (template_id, version, name, sections)
  values (new.id, new.version, new.name, new.sections)
  on conflict do nothing;
  return new;
end;
$$;

drop trigger if exists inspection_templates_version_record on public.inspection_templates;
create trigger inspection_templates_version_record
  after insert or update on public.inspection_templates
  for each row execute function public.mg_template_version_record();

-- Pin each inspection to the version it was answered on. Existing rows take
-- version 1 (see BACKFILL CAVEAT); the default is dropped so a new insert that
-- omits it is filled by the trigger with the template's CURRENT version.
alter table public.inspections
  add column if not exists template_version integer not null default 1;
alter table public.inspections alter column template_version drop default;

do $$
begin
  if not exists (
    select 1 from pg_constraint where conname = 'inspections_template_version_fk'
  ) then
    alter table public.inspections
      add constraint inspections_template_version_fk
      foreign key (template_id, template_version)
      references public.inspection_template_versions (template_id, version);
  end if;
end $$;

create or replace function public.mg_inspection_pin_template_version()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if new.template_version is null then
      select version into new.template_version
        from public.inspection_templates where id = new.template_id;
    end if;
    if not exists (
      select 1 from public.inspection_template_versions
       where template_id = new.template_id and version = new.template_version
    ) then
      raise exception 'TEMPLATE_VERSION_UNKNOWN: no such template version';
    end if;
  elsif new.template_id is distinct from old.template_id
     or new.template_version is distinct from old.template_version then
    raise exception 'IMMUTABLE: an inspection keeps the template version it was started on';
  end if;
  return new;
end;
$$;

drop trigger if exists inspections_pin_template_version on public.inspections;
create trigger inspections_pin_template_version
  before insert or update on public.inspections
  for each row execute function public.mg_inspection_pin_template_version();

-- ---------------------------------------------------------------------------
-- 3. Required questions are enforced on submission.
--    An answer counts when it is: boolean → any true/false; number → a number;
--    text → a non-blank string; select → one of the question's options.
--    Answer keys are `${sectionIndex}:${questionIndex}` (0-based).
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
         else                jsonb_typeof(ans.a) not in ('null')   -- unknown type: any answer
       end,
       false);
$$;

create or replace function public.mg_guard_inspection_required()
returns trigger
language plpgsql
security definer set search_path = public
as $$
declare
  v_sections jsonb;
  v_missing  integer;
begin
  if old.status = 'draft' and new.status <> 'draft' then
    select sections into v_sections
      from public.inspection_template_versions
     where template_id = new.template_id and version = new.template_version;
    v_missing := public.mg_count_missing_required(v_sections, new.answers);
    if v_missing > 0 then
      raise exception 'REQUIRED_ANSWERS_MISSING: % required question(s) are unanswered', v_missing;
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists inspections_required_answers on public.inspections;
create trigger inspections_required_answers
  before update on public.inspections
  for each row execute function public.mg_guard_inspection_required();

-- Posture: none of these is an RPC. Postgres grants EXECUTE to PUBLIC on new
-- functions by default, which would expose them to the anonymous API role
-- (supabase/checks/security_posture.sql rule 5). Triggers need no EXECUTE
-- privilege at fire time, and the definer functions call each other as owner.
revoke all on function public.mg_template_version_stamp()          from public, anon, authenticated;
revoke all on function public.mg_template_version_record()         from public, anon, authenticated;
revoke all on function public.mg_inspection_pin_template_version() from public, anon, authenticated;
revoke all on function public.mg_guard_inspection_required()       from public, anon, authenticated;
revoke all on function public.mg_count_missing_required(jsonb, jsonb) from public, anon, authenticated;

commit;

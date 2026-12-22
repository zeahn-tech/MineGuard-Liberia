-- ============================================================================
-- MINEGUARD LIBERIA — migration 0121: authorised policy decisions D4, D5 and D8 (Phase 3 follow-up)
--
--  D4  MANDATORY JSA PHOTOS. A JSA cannot be submitted until it carries at least mg_jsa_min_photos() (3) photos of the work
--      area (up to mg_jsa_max_photos() (10) may be kept). Photos live in their own private bucket and table (jsa_photos),
--      NOT in the inspection evidence system, whose chain-of-custody rules are left untouched. The preparer adds or removes
--      photos only while the JSA is a draft or has been returned for changes; once it is submitted they are fixed. Anyone who may
--      read the JSA may see its photos (the policy asks the JSA's own row-level security). The requirement sits in mg_jsa_submit
--      next to the existing hazard check; the review rule and the self-approval route are exactly as before. JSAs already
--      submitted or approved are unaffected.
--  D5  INCIDENT DECLARATION. A new incident reported by a person must either reference a JSA or state why none applied. It is
--      required, never skippable, and it does not stop an incident being reported (a hard block could suppress a safety
--      report). Incidents created by the system for a worker-voice escalation, and every existing incident, are not touched.
--  D8  INCIDENT <-> CORRECTIVE ACTION. A corrective action may name the incident it addresses (same site). Only Ministry staff
--      with access to the site can set or clear it, through mg_ca_set_incident(); corrective actions are still created and
--      managed through the existing findings workflow (nothing about their owner, due date, evidence or completion changes).
--
-- Idempotent. Rollback: supabase/maintenance/rollback_0121_jsa_photos_declaration_incident_links.sql
-- ============================================================================
begin;

-- D4 ---------------------------------------------------------------------------------------------------------------------------
create or replace function public.mg_jsa_min_photos() returns integer language sql immutable as $mg$ select 3 $mg$;
create or replace function public.mg_jsa_max_photos() returns integer language sql immutable as $mg$ select 10 $mg$;
grant execute on function public.mg_jsa_min_photos() to authenticated;
grant execute on function public.mg_jsa_max_photos() to authenticated;
revoke execute on function public.mg_jsa_min_photos() from public, anon;
revoke execute on function public.mg_jsa_max_photos() from public, anon;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('jsa-photos', 'jsa-photos', false, 10485760, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create table if not exists public.jsa_photos (
  id             uuid primary key default gen_random_uuid(),
  jsa_id         uuid not null references public.job_safety_analyses(id) on delete cascade,
  storage_path   text not null unique,
  file_name      text not null check (char_length(file_name) between 1 and 120),
  mime_type      text not null check (mime_type in ('image/jpeg', 'image/png', 'image/webp')),
  size_bytes     bigint not null check (size_bytes > 0 and size_bytes <= 10485760),
  sha256         text check (sha256 is null or sha256 ~ '^[0-9a-f]{64}$'),
  caption        text check (caption is null or char_length(caption) <= 200),
  uploaded_by_id uuid not null default auth.uid() references public.profiles(id),
  created_at     timestamptz not null default now()
);
create index if not exists jsa_photos_jsa_idx on public.jsa_photos (jsa_id, created_at);
alter table public.jsa_photos enable row level security;
revoke all on table public.jsa_photos from public, anon, authenticated;
grant select, insert, delete on table public.jsa_photos to authenticated;

-- Who may see a photo = who may read its JSA (the subquery is subject to the JSA table's own policy).
drop policy if exists "jsa photos read" on public.jsa_photos;
create policy "jsa photos read" on public.jsa_photos for select to authenticated
  using (exists (select 1 from public.job_safety_analyses j where j.id = jsa_photos.jsa_id));
-- Only the preparer, only while the JSA can still be edited, only into their own storage folder.
drop policy if exists "jsa photos insert" on public.jsa_photos;
create policy "jsa photos insert" on public.jsa_photos for insert to authenticated
  with check (uploaded_by_id = auth.uid()
              and split_part(storage_path, '/', 1) = auth.uid()::text
              and exists (select 1 from public.job_safety_analyses j
                           where j.id = jsa_photos.jsa_id and j.prepared_by = auth.uid() and j.status in ('draft', 'rejected')));
drop policy if exists "jsa photos delete" on public.jsa_photos;
create policy "jsa photos delete" on public.jsa_photos for delete to authenticated
  using (uploaded_by_id = auth.uid()
         and exists (select 1 from public.job_safety_analyses j
                      where j.id = jsa_photos.jsa_id and j.prepared_by = auth.uid() and j.status in ('draft', 'rejected')));
select public.mg_require_aal2('public.jsa_photos'::regclass);

create or replace function public.mg_jsa_photos_cap()
returns trigger language plpgsql security definer set search_path = public as $mg$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.jsa_id::text, 120));
  if (select count(*) from public.jsa_photos where jsa_id = new.jsa_id) >= public.mg_jsa_max_photos() then
    raise exception 'LIMIT_REACHED: a JSA can carry at most % photos', public.mg_jsa_max_photos();
  end if;
  return new;
end;
$mg$;
revoke all on function public.mg_jsa_photos_cap() from public, anon, authenticated;
drop trigger if exists jsa_photos_cap on public.jsa_photos;
create trigger jsa_photos_cap before insert on public.jsa_photos for each row execute function public.mg_jsa_photos_cap();

-- storage: upload to your own folder; read what the table lets you read; delete your own object
drop policy if exists "jsa photos upload own folder" on storage.objects;
create policy "jsa photos upload own folder" on storage.objects for insert to authenticated
  with check (bucket_id = 'jsa-photos' and (storage.foldername(name))[1] = auth.uid()::text);
drop policy if exists "jsa photos read scoped" on storage.objects;
create policy "jsa photos read scoped" on storage.objects for select to authenticated
  using (bucket_id = 'jsa-photos' and exists (select 1 from public.jsa_photos p where p.storage_path = storage.objects.name));
drop policy if exists "jsa photos delete own" on storage.objects;
create policy "jsa photos delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'jsa-photos' and (storage.foldername(name))[1] = auth.uid()::text);

-- the submit gate (everything else in mg_jsa_submit is exactly as in 0109)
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
  if (select count(*) from public.jsa_photos where jsa_id = p_id) < public.mg_jsa_min_photos() then
    raise exception 'PHOTOS_REQUIRED: add at least % photos of the work area before submitting', public.mg_jsa_min_photos();
  end if;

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

-- D5 ---------------------------------------------------------------------------------------------------------------------------
alter table public.incidents add column if not exists jsa_not_applicable_reason text;
alter table public.incidents drop constraint if exists incidents_jsa_declaration_check;
alter table public.incidents add constraint incidents_jsa_declaration_check check (
  (jsa_not_applicable_reason is null
   or jsa_not_applicable_reason in ('no_jsa_existed', 'task_not_covered', 'emergency_or_unplanned', 'not_work_related', 'legacy_offline_report'))
  and (jsa_id is null or jsa_not_applicable_reason is null));

create or replace function public.mg_require_jsa_declaration()
returns trigger language plpgsql security invoker set search_path = public as $mg$
begin
  -- linking a JSA later replaces an earlier "no JSA applied" reason
  if tg_op = 'UPDATE' then
    if new.jsa_id is not null then new.jsa_not_applicable_reason := null; end if;
    return new;
  end if;
  -- Only reports typed in by a person through the app. System-created rows (a worker-voice escalation runs as the function owner)
  -- and the database owner's own writes are not asked.
  if current_user = 'authenticated' then
    if new.jsa_id is null and new.jsa_not_applicable_reason is null then
      raise exception 'JSA_REQUIRED: say which JSA applied to this work, or why none did';
    end if;
    -- a report written offline before this rule existed is replayed with a reference to its own offline identity; it is the only
    -- way the legacy value is accepted, so a person cannot choose it
    if new.jsa_not_applicable_reason = 'legacy_offline_report' and new.client_ref is null then
      raise exception 'INVALID: that reason is not available';
    end if;
  end if;
  return new;
end;
$mg$;
revoke all on function public.mg_require_jsa_declaration() from public, anon, authenticated;
drop trigger if exists incidents_require_jsa_declaration on public.incidents;
create trigger incidents_require_jsa_declaration before insert or update on public.incidents
  for each row execute function public.mg_require_jsa_declaration();

-- mg_record_jsas now also says why an incident has no JSA (everything else exactly as in 0119)
create or replace function public.mg_record_jsas(p_kind text, p_id uuid)
returns jsonb
language plpgsql
stable
security invoker set search_path = public
as $mg$
declare
  v_site uuid; v_jsa uuid; v_date date; v_explicit jsonb; v_ctx jsonb := '[]'::jsonb; v_unavail integer := 0; v_reason text;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if p_kind = 'incident' then
    select i.site_id, i.jsa_id, i.jsa_not_applicable_reason into v_site, v_jsa, v_reason from public.incidents i where i.id = p_id;
    if not found then raise exception 'NOT_FOUND'; end if;
    v_explicit := case when v_jsa is not null and public.mg_jsa_brief(v_jsa) is not null
                    then jsonb_build_array(jsonb_build_object('jsa', public.mg_jsa_brief(v_jsa), 'via', jsonb_build_array(jsonb_build_object('type', 'incident', 'id', p_id)))) else '[]'::jsonb end;
    v_unavail := case when v_jsa is not null and public.mg_jsa_brief(v_jsa) is null then 1 else 0 end;
  elsif p_kind = 'finding' then
    select f.site_id, f.jsa_id into v_site, v_jsa from public.findings f where f.id = p_id;
    if not found then raise exception 'NOT_FOUND'; end if;
    v_explicit := case when v_jsa is not null and public.mg_jsa_brief(v_jsa) is not null
                    then jsonb_build_array(jsonb_build_object('jsa', public.mg_jsa_brief(v_jsa), 'via', jsonb_build_array(jsonb_build_object('type', 'finding', 'id', p_id)))) else '[]'::jsonb end;
    v_unavail := case when v_jsa is not null and public.mg_jsa_brief(v_jsa) is null then 1 else 0 end;
  elsif p_kind = 'inspection' then
    select n.site_id, (coalesce(n.submitted_at, n.created_at) at time zone 'UTC')::date into v_site, v_date from public.inspections n where n.id = p_id;
    if not found then raise exception 'NOT_FOUND'; end if;
    select coalesce(jsonb_agg(jsonb_build_object('jsa', public.mg_jsa_brief(x.jsa_id), 'via', x.via)), '[]'::jsonb),
           coalesce(sum(case when public.mg_jsa_brief(x.jsa_id) is null then 1 else 0 end), 0)::integer
      into v_explicit, v_unavail
      from (select f.jsa_id, jsonb_agg(jsonb_build_object('type', 'finding', 'id', f.id, 'title', f.title) order by f.created_at) as via
              from public.findings f where f.inspection_id = p_id and f.jsa_id is not null group by f.jsa_id) x;
    v_explicit := (select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(v_explicit) e where e -> 'jsa' is not null and e -> 'jsa' <> 'null'::jsonb);
    select coalesce(jsonb_agg(public.mg_jsa_brief(j.id) order by j.job_date desc), '[]'::jsonb) into v_ctx
      from (select j2.id, j2.job_date from public.job_safety_analyses j2
             where j2.site_id = v_site and j2.job_date = v_date and j2.status <> 'draft'
               and j2.id not in (select f.jsa_id from public.findings f where f.inspection_id = p_id and f.jsa_id is not null)
             limit 20) j;
  else
    raise exception 'INVALID: kind must be incident, finding or inspection';
  end if;
  return jsonb_build_object('explicit', v_explicit, 'contextual', v_ctx, 'unavailable', v_unavail, 'not_applicable_reason', v_reason,
           'contextual_rule', 'Same site and the JSA job date is the inspection date. This does not show the JSA was in use during the inspection.');
end;
$mg$;

-- D8 ---------------------------------------------------------------------------------------------------------------------------
alter table public.corrective_actions add column if not exists incident_id uuid references public.incidents(id) on delete set null;
create index if not exists corrective_actions_incident_idx on public.corrective_actions (incident_id) where incident_id is not null;

-- The column can only be changed through mg_ca_set_incident(); a direct update or insert by a client is refused.
create or replace function public.mg_guard_ca_incident()
returns trigger language plpgsql security invoker set search_path = public as $mg$
begin
  if tg_op = 'UPDATE' and new.incident_id is not distinct from old.incident_id then return new; end if;
  if tg_op = 'INSERT' and new.incident_id is null then return new; end if;
  if coalesce(current_setting('mg.ca_incident_link', true), '') <> 'on' and current_user = 'authenticated' then
    raise exception 'FORBIDDEN: link a corrective action to an incident from the incident screen';
  end if;
  return new;
end;
$mg$;
revoke all on function public.mg_guard_ca_incident() from public, anon, authenticated;
drop trigger if exists corrective_actions_incident_guard on public.corrective_actions;
create trigger corrective_actions_incident_guard before insert or update of incident_id on public.corrective_actions
  for each row execute function public.mg_guard_ca_incident();

create or replace function public.mg_ca_set_incident(p_ca uuid, p_incident uuid)
returns jsonb
language plpgsql
security definer set search_path = public
as $mg$
declare v_site uuid; v_inc_site uuid;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if not public.mg_is_staff() then raise exception 'FORBIDDEN: Ministry staff only'; end if;
  select ca.site_id into v_site from public.corrective_actions ca where ca.id = p_ca;
  if not found or not public.mg_can_access_site(v_site) then raise exception 'NOT_FOUND'; end if;
  if p_incident is not null then
    select i.site_id into v_inc_site from public.incidents i where i.id = p_incident;
    if not found or not public.mg_can_access_site(v_inc_site) then raise exception 'NOT_FOUND'; end if;
    if v_inc_site is distinct from v_site then raise exception 'INVALID: the incident and the corrective action must be at the same site'; end if;
  end if;
  perform set_config('mg.ca_incident_link', 'on', true);
  update public.corrective_actions set incident_id = p_incident where id = p_ca;
  perform set_config('mg.ca_incident_link', 'off', true);
  return jsonb_build_object('corrective_action', p_ca, 'incident', p_incident);
end;
$mg$;

-- The corrective actions that name an incident (each row is filtered by the caller's own corrective-action policy).
create or replace function public.mg_incident_corrective_actions(p_incident uuid)
returns jsonb
language plpgsql
stable
security invoker set search_path = public
as $mg$
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if not exists (select 1 from public.incidents i where i.id = p_incident) then raise exception 'NOT_FOUND'; end if;
  return (select coalesce(jsonb_agg(jsonb_build_object('id', ca.id, 'finding_id', ca.finding_id, 'status', ca.status, 'due_at', ca.due_at,
                                   'description', left(ca.description, 140)) order by ca.due_at), '[]'::jsonb)
            from public.corrective_actions ca where ca.incident_id = p_incident);
end;
$mg$;

do $do$
declare f text;
begin
  foreach f in array array['mg_ca_set_incident(uuid,uuid)', 'mg_incident_corrective_actions(uuid)', 'mg_record_jsas(text,uuid)', 'mg_jsa_submit(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $do$;

notify pgrst, 'reload schema';
commit;

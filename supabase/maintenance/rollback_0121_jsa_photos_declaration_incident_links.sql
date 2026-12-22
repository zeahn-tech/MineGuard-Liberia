-- Rollback of migration 0121 (JSA photos, incident declaration, incident <-> corrective-action link).
-- WARNING: drops jsa_photos (the photo records; the image files stay in the jsa-photos bucket until removed there), the incident
-- JSA declaration reasons, and corrective-action incident links. Export them first if they must be kept.
-- Restores mg_jsa_submit to its 0109 form (no photo requirement) and mg_record_jsas to its 0119 form.
-- Then:  delete from supabase_migrations.schema_migrations where version = '0121';
begin;
drop function if exists public.mg_incident_corrective_actions(uuid);
drop function if exists public.mg_ca_set_incident(uuid, uuid);
drop trigger if exists corrective_actions_incident_guard on public.corrective_actions;
drop function if exists public.mg_guard_ca_incident();
drop index if exists public.corrective_actions_incident_idx;
alter table public.corrective_actions drop column if exists incident_id;
drop trigger if exists incidents_require_jsa_declaration on public.incidents;
drop function if exists public.mg_require_jsa_declaration();
alter table public.incidents drop constraint if exists incidents_jsa_declaration_check;
alter table public.incidents drop column if exists jsa_not_applicable_reason;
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
  update public.job_safety_analyses set status = 'submitted', submitted_at = now() where id = p_id returning * into v_row;
  if public.mg_jsa_auto_approves(v_row.site_id) then
    update public.job_safety_analyses set status = 'approved', auto_approved = true, reviewed_by = auth.uid(), reviewed_at = now(),
        review_note = 'Approved automatically: prepared by a company administrator, site manager or safety officer.'
     where id = p_id returning * into v_row;
  end if;
  return jsonb_build_object('id', v_row.id, 'status', v_row.status, 'ai_assisted', v_row.ai_assisted, 'auto_approved', v_row.auto_approved);
end;
$mg$;
create or replace function public.mg_record_jsas(p_kind text, p_id uuid)
returns jsonb
language plpgsql
stable
security invoker set search_path = public
as $mg$
declare
  v_site uuid; v_jsa uuid; v_date date; v_explicit jsonb; v_ctx jsonb := '[]'::jsonb; v_unavail integer := 0;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if p_kind = 'incident' then
    select i.site_id, i.jsa_id into v_site, v_jsa from public.incidents i where i.id = p_id;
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
    -- the JSAs the caller cannot read are not listed (and not named); they are only counted
    v_explicit := (select coalesce(jsonb_agg(e), '[]'::jsonb) from jsonb_array_elements(v_explicit) e where e -> 'jsa' is not null and e -> 'jsa' <> 'null'::jsonb);
    select coalesce(jsonb_agg(public.mg_jsa_brief(j.id) order by j.job_date desc), '[]'::jsonb) into v_ctx
      from (select j2.id, j2.job_date from public.job_safety_analyses j2
             where j2.site_id = v_site and j2.job_date = v_date and j2.status <> 'draft'
               and j2.id not in (select f.jsa_id from public.findings f where f.inspection_id = p_id and f.jsa_id is not null)
             limit 20) j;
  else
    raise exception 'INVALID: kind must be incident, finding or inspection';
  end if;
  return jsonb_build_object('explicit', v_explicit, 'contextual', v_ctx, 'unavailable', v_unavail,
           'contextual_rule', 'Same site and the JSA job date is the inspection date. This does not show the JSA was in use during the inspection.');
end;
$mg$;
drop policy if exists "jsa photos upload own folder" on storage.objects;
drop policy if exists "jsa photos read scoped" on storage.objects;
drop policy if exists "jsa photos delete own" on storage.objects;
drop table if exists public.jsa_photos;
drop function if exists public.mg_jsa_photos_cap();
drop function if exists public.mg_jsa_max_photos();
drop function if exists public.mg_jsa_min_photos();
commit;

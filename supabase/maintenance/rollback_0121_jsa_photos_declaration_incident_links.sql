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
-- (re-run the mg_record_jsas definition from migration 0119 to remove the not_applicable_reason field)
drop policy if exists "jsa photos upload own folder" on storage.objects;
drop policy if exists "jsa photos read scoped" on storage.objects;
drop policy if exists "jsa photos delete own" on storage.objects;
drop table if exists public.jsa_photos;
drop function if exists public.mg_jsa_photos_cap();
drop function if exists public.mg_jsa_max_photos();
drop function if exists public.mg_jsa_min_photos();
commit;

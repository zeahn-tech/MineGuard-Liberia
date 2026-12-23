-- ============================================================================
-- MINEGUARD LIBERIA — migration 0122: JSA photo integrity, draft privacy, hazard search
--
--  A. A recorded JSA photo's FILE can no longer be deleted or overwritten. Storage access was checked against the user's
--     folder only (0121), so a preparer could swap the image after approval. Now an object can be uploaded or deleted only
--     while no jsa_photos row names it (rows can be removed only while the JSA is a draft or returned).
--  B. Ministry staff no longer read company DRAFTS (owner decision), including their audit-log entries while drafts.
--     Company access is unchanged.
--  C. The register search also matches hazard wording, so the "recurring hazard" links find their JSAs.
--
-- Approval rules are unchanged. Idempotent. Rollback: supabase/maintenance/rollback_0122_jsa_integrity.sql
-- ============================================================================
begin;

-- A ------------------------------------------------------------------------------------------------------------------------------
create or replace function public.mg_jsa_photo_recorded(p_path text)
returns boolean language sql stable security definer set search_path = public as $mg$
  select exists (select 1 from public.jsa_photos p where p.storage_path = p_path)
$mg$;
revoke all on function public.mg_jsa_photo_recorded(text) from public, anon;
grant execute on function public.mg_jsa_photo_recorded(text) to authenticated;

drop policy if exists "jsa photos upload own folder" on storage.objects;
create policy "jsa photos upload own folder" on storage.objects for insert to authenticated
  with check (bucket_id = 'jsa-photos' and (storage.foldername(name))[1] = auth.uid()::text
              and not public.mg_jsa_photo_recorded(name));
drop policy if exists "jsa photos delete own" on storage.objects;
create policy "jsa photos delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'jsa-photos' and (storage.foldername(name))[1] = auth.uid()::text
         and not public.mg_jsa_photo_recorded(name));

-- a removal needs the object to be visible to the remover: once its record is gone, only its own uploader sees it
drop policy if exists "jsa photos read scoped" on storage.objects;
create policy "jsa photos read scoped" on storage.objects for select to authenticated
  using (bucket_id = 'jsa-photos'
         and (exists (select 1 from public.jsa_photos p where p.storage_path = storage.objects.name)
              or ((storage.foldername(name))[1] = auth.uid()::text and not public.mg_jsa_photo_recorded(name))));

-- B ------------------------------------------------------------------------------------------------------------------------------
drop policy if exists "jsa read" on public.job_safety_analyses;
create policy "jsa read" on public.job_safety_analyses for select to authenticated using (
  prepared_by = auth.uid()
  or public.mg_can_review_jsa(site_id)
  or (status <> 'draft' and public.mg_has_permission('jsa.read') and exists (
        select 1 from public.sites s
         where s.id = site_id
           and public.mg_can_access_site_row(s.id, s.county, s.district, s.operator_name, s.organization_id))));

create or replace function public.mg_jsa_is_draft(p_id text)
returns boolean language sql stable security definer set search_path = public as $mg$
  select exists (select 1 from public.job_safety_analyses j where j.id::text = p_id and j.status = 'draft')
$mg$;
revoke all on function public.mg_jsa_is_draft(text) from public, anon;
grant execute on function public.mg_jsa_is_draft(text) to authenticated;

-- 0114's policy and its reference function, each with the draft condition added
drop policy if exists "audit staff read" on public.audit_log;
create policy "audit staff read" on public.audit_log
  for select using (
    (entity_type <> 'job_safety_analyses' or (details -> 'after' ->> 'status' is distinct from 'draft' and not public.mg_jsa_is_draft(entity_id)))
    and (
    (select public.mg_audit_caller_mode()) = 'all'
    or (
      (select public.mg_audit_caller_mode()) in ('national', 'scoped')
      and case
            when public.mg_audit_is_nongeographic(entity_type)
              then (select public.mg_audit_caller_mode()) = 'national'
            -- site-owned rows: membership in the caller's visible-site set (computed once); anything the fast path
            -- cannot place on a site (areas, company-level rows, deleted sources) falls back to the full resolver.
            else coalesce(
                   public.mg_audit_row_site(entity_type, entity_id) = any ((select public.mg_audit_visible_sites())::uuid[]),
                   public.mg_audit_geo_in_scope(entity_type, entity_id, details))
          end
    )
    ));

create or replace function public.mg_audit_entry_in_scope(p_entity_type text, p_entity_id text, p_details jsonb)
returns boolean
language sql
stable
security definer set search_path = public
as $mg$
  select (p_entity_type is distinct from 'job_safety_analyses' or (p_details -> 'after' ->> 'status' is distinct from 'draft' and not public.mg_jsa_is_draft(p_entity_id))) and case public.mg_audit_caller_mode()
           when 'all' then true
           when 'national' then
             case when public.mg_audit_is_nongeographic(p_entity_type) then true
                  else public.mg_audit_geo_in_scope(p_entity_type, p_entity_id, p_details) end
           when 'scoped' then
             case when public.mg_audit_is_nongeographic(p_entity_type) then false
                  else public.mg_audit_geo_in_scope(p_entity_type, p_entity_id, p_details) end
           else false
         end
$mg$;

-- C ------------------------------------------------------------------------------------------------------------------------------
create or replace function public.mg_jsa_register(
  p_filters jsonb default '{}'::jsonb, p_limit integer default 25,
  p_after_ts timestamptz default null, p_after_id uuid default null)
returns jsonb language plpgsql stable security invoker set search_path = public as $mg$
declare
  v_limit integer := least(greatest(coalesce(p_limit, 25), 1), 50);
  v_a jsonb; v_out jsonb; v_ids uuid[]; v_names jsonb;
  v_org uuid; v_site uuid; v_county text; v_district text; v_route text; v_like text;
  v_status text[]; v_risk smallint[]; v_from timestamptz; v_to timestamptz;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if not public.mg_has_permission('jsa.read') then raise exception 'FORBIDDEN: Ministry job safety oversight only'; end if;
  if (p_after_ts is null) <> (p_after_id is null) then raise exception 'INVALID: bad cursor'; end if;
  v_a := public.mg_jsa_register_args(p_filters);
  v_org := (v_a ->> 'org')::uuid; v_site := (v_a ->> 'site')::uuid; v_county := v_a ->> 'county'; v_district := v_a ->> 'district';
  v_route := v_a ->> 'route'; v_like := v_a ->> 'like'; v_from := (v_a ->> 'from')::timestamptz; v_to := (v_a ->> 'to')::timestamptz;
  v_status := case when v_a ? 'status' then array(select jsonb_array_elements_text(v_a -> 'status')) end;
  v_risk := case when v_a ? 'risk' then array(select jsonb_array_elements_text(v_a -> 'risk')::smallint) end;

  with page as (
    select j.id, j.status, j.auto_approved, j.task_description, j.location_area, j.job_date, j.hazards, j.ppe, j.ai_assisted,
           j.submitted_at, j.created_at, j.reviewed_at, j.reviewed_by, j.review_note, j.prepared_by, j.row_version,
           j.sort_at as sort_ts, public.mg_jsa_risk_rank(j.hazards) as rk,
           s.id as s_id, s.name as s_name, s.code as s_code, s.county as s_county, s.district as s_district,
           s.organization_id as org_id, o.name as org_name
      from public.job_safety_analyses j
      left join public.sites s on s.id = j.site_id
      left join public.organizations o on o.id = s.organization_id
     where j.status <> 'draft'
       and (v_status is null or j.status = any (v_status))
       and (v_route is null or (v_route = 'automatic' and j.auto_approved) or (v_route = 'reviewed' and j.status = 'approved' and not j.auto_approved))
       and (v_org is null or s.organization_id = v_org)
       and (v_site is null or j.site_id = v_site)
       and (v_county is null or s.county = v_county)
       and (v_district is null or s.district = v_district)
       and (v_from is null or j.sort_at >= v_from)
       and (v_to is null or j.sort_at < v_to)
       and (v_like is null or j.task_description ilike v_like escape '\' or j.location_area ilike v_like escape '\'
            or s.name ilike v_like escape '\' or s.code ilike v_like escape '\' or o.name ilike v_like escape '\'
            or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(j.hazards) = 'array' then j.hazards else '[]'::jsonb end) hz
                        where regexp_replace(btrim(hz ->> 'hazard'), '\s+', ' ', 'g') ilike v_like escape '\'))
       and (v_risk is null or public.mg_jsa_risk_rank(j.hazards) = any (v_risk))
       and (p_after_ts is null or (j.sort_at, j.id) < (p_after_ts, p_after_id))
     order by j.sort_at desc, j.id desc
     limit v_limit + 1
  )
  select jsonb_build_object(
    'has_more', (select count(*) > v_limit from page),
    'rows', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', r.id, 'status', r.status, 'auto_approved', r.auto_approved, 'task', r.task_description,
               'area', r.location_area, 'job_date', r.job_date, 'hazards', r.hazards, 'ppe', r.ppe,
               'ai_assisted', r.ai_assisted, 'submitted_at', r.submitted_at, 'created_at', r.created_at,
               'reviewed_at', r.reviewed_at, 'review_note', r.review_note, 'revision', r.row_version,
               'top_risk', case r.rk when 4 then 'critical' when 3 then 'high' when 2 then 'medium' when 1 then 'low' else null end,
               'sort_ts', r.sort_ts, 'prepared_by', r.prepared_by, 'reviewed_by', r.reviewed_by,
               'site', case when r.s_id is null then null else jsonb_build_object(
                         'id', r.s_id, 'name', r.s_name, 'code', r.s_code, 'county', r.s_county, 'district', r.s_district) end,
               'company', case when r.org_id is null then null else jsonb_build_object('id', r.org_id, 'name', r.org_name) end)
               order by r.sort_ts desc, r.id desc), '[]'::jsonb)
               from (select * from page order by sort_ts desc, id desc limit v_limit) r)
  ) into v_out;

  -- Names of the people on this page only, through the narrow lookup (never the profile table).
  select array_agg(distinct x) into v_ids
    from jsonb_array_elements(v_out -> 'rows') r,
         lateral (values ((r ->> 'prepared_by')::uuid), ((r ->> 'reviewed_by')::uuid)) t(x)
   where x is not null;
  select coalesce(jsonb_object_agg(n.user_id::text, n.name), '{}'::jsonb) into v_names
    from public.mg_jsa_person_names(coalesce(v_ids, '{}'::uuid[])) n;

  select jsonb_set(v_out, '{rows}', coalesce(jsonb_agg(
           (r.val - 'prepared_by' - 'reviewed_by') || jsonb_build_object(
             'prepared_by_name', v_names ->> (r.val ->> 'prepared_by'),
             'reviewed_by_name', case when r.val ->> 'reviewed_by' is null then null else v_names ->> (r.val ->> 'reviewed_by') end)
           order by r.ord), '[]'::jsonb))
    into v_out
    from jsonb_array_elements(v_out -> 'rows') with ordinality r(val, ord);

  return v_out || jsonb_build_object('next_cursor',
    case when (v_out ->> 'has_more')::boolean and jsonb_array_length(v_out -> 'rows') > 0
         then jsonb_build_object('ts', v_out -> 'rows' -> (jsonb_array_length(v_out -> 'rows') - 1) -> 'sort_ts',
                                 'id', v_out -> 'rows' -> (jsonb_array_length(v_out -> 'rows') - 1) -> 'id')
         else null end);
end;
$mg$;

create or replace function public.mg_jsa_register_counts(p_filters jsonb default '{}'::jsonb)
returns jsonb language plpgsql stable security invoker set search_path = public as $mg$
declare
  v_a jsonb;
  v_org uuid; v_site uuid; v_county text; v_district text; v_route text; v_like text;
  v_status text[]; v_risk smallint[]; v_from timestamptz; v_to timestamptz;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if not public.mg_has_permission('jsa.read') then raise exception 'FORBIDDEN: Ministry job safety oversight only'; end if;
  v_a := public.mg_jsa_register_args(p_filters);
  v_org := (v_a ->> 'org')::uuid; v_site := (v_a ->> 'site')::uuid; v_county := v_a ->> 'county'; v_district := v_a ->> 'district';
  v_route := v_a ->> 'route'; v_like := v_a ->> 'like'; v_from := (v_a ->> 'from')::timestamptz; v_to := (v_a ->> 'to')::timestamptz;
  v_status := case when v_a ? 'status' then array(select jsonb_array_elements_text(v_a -> 'status')) end;
  v_risk := case when v_a ? 'risk' then array(select jsonb_array_elements_text(v_a -> 'risk')::smallint) end;
  return (
    with b as materialized (
      select j.status, public.mg_jsa_risk_rank(j.hazards) as rk,
             case when j.auto_approved then 'automatic' when j.status = 'approved' then 'reviewed' end as route
        from public.job_safety_analyses j
        left join public.sites s on s.id = j.site_id
        left join public.organizations o on o.id = s.organization_id
       where j.status <> 'draft'
         and (v_org is null or s.organization_id = v_org)
         and (v_site is null or j.site_id = v_site)
         and (v_county is null or s.county = v_county)
         and (v_district is null or s.district = v_district)
         and (v_from is null or j.sort_at >= v_from)
         and (v_to is null or j.sort_at < v_to)
         and (v_like is null or j.task_description ilike v_like escape '\' or j.location_area ilike v_like escape '\'
              or s.name ilike v_like escape '\' or s.code ilike v_like escape '\' or o.name ilike v_like escape '\'
            or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(j.hazards) = 'array' then j.hazards else '[]'::jsonb end) hz
                        where regexp_replace(btrim(hz ->> 'hazard'), '\s+', ' ', 'g') ilike v_like escape '\'))
    ), m as (
      select b.*, (v_status is null or b.status = any (v_status)) as m_status, (v_risk is null or b.rk = any (v_risk)) as m_risk,
             (v_route is null or b.route = v_route) as m_route
        from b)
    select jsonb_build_object(
      'total', (select count(*) from m where m_status and m_risk and m_route),
      'by_status', (select coalesce(jsonb_object_agg(status, n), '{}'::jsonb) from (select status, count(*) as n from m where m_risk and m_route group by status) x),
      'by_risk', (select coalesce(jsonb_object_agg(case rk when 4 then 'critical' when 3 then 'high' when 2 then 'medium' when 1 then 'low' else 'none' end, n), '{}'::jsonb)
                    from (select rk, count(*) as n from m where m_status and m_route group by rk) x),
      'by_route', (select coalesce(jsonb_object_agg(route, n), '{}'::jsonb) from (select route, count(*) as n from m where m_status and m_risk and route is not null group by route) x)));
end;
$mg$;

create or replace function public.mg_jsa_risk_report(p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security invoker set search_path = public
as $mg$
declare
  v_a jsonb; v_org uuid; v_site uuid; v_county text; v_district text; v_route text; v_like text;
  v_status text[]; v_risk smallint[]; v_from timestamptz; v_to timestamptz; v_grain text;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if not public.mg_has_permission('jsa.read') then raise exception 'FORBIDDEN: Ministry job safety oversight only'; end if;
  v_a := public.mg_jsa_register_args(p_filters);
  v_org := (v_a ->> 'org')::uuid; v_site := (v_a ->> 'site')::uuid; v_county := v_a ->> 'county'; v_district := v_a ->> 'district';
  v_route := v_a ->> 'route'; v_like := v_a ->> 'like'; v_from := (v_a ->> 'from')::timestamptz; v_to := (v_a ->> 'to')::timestamptz;
  v_status := case when v_a ? 'status' then array(select jsonb_array_elements_text(v_a -> 'status')) end;
  v_risk := case when v_a ? 'risk' then array(select jsonb_array_elements_text(v_a -> 'risk')::smallint) end;
  v_grain := case when v_from is not null and v_to is not null and v_to - v_from <= interval '121 days' then 'week' else 'month' end;
  return (
    with b as materialized (
      select j.id, j.status, j.hazards, public.mg_jsa_risk_rank(j.hazards) as rk, j.sort_at,
             s.id as site_id, s.name as site_name, s.code as site_code, s.county, o.id as org_id, o.name as org_name
        from public.job_safety_analyses j
        left join public.sites s on s.id = j.site_id
        left join public.organizations o on o.id = s.organization_id
       where j.status <> 'draft'
         and (v_status is null or j.status = any (v_status))
         and (v_route is null or (v_route = 'automatic' and j.auto_approved) or (v_route = 'reviewed' and j.status = 'approved' and not j.auto_approved))
         and (v_org is null or s.organization_id = v_org)
         and (v_site is null or j.site_id = v_site)
         and (v_county is null or s.county = v_county)
         and (v_district is null or s.district = v_district)
         and (v_from is null or j.sort_at >= v_from)
         and (v_to is null or j.sort_at < v_to)
         and (v_like is null or j.task_description ilike v_like escape '\' or j.location_area ilike v_like escape '\'
              or s.name ilike v_like escape '\' or s.code ilike v_like escape '\' or o.name ilike v_like escape '\'
            or exists (select 1 from jsonb_array_elements(case when jsonb_typeof(j.hazards) = 'array' then j.hazards else '[]'::jsonb end) hz
                        where regexp_replace(btrim(hz ->> 'hazard'), '\s+', ' ', 'g') ilike v_like escape '\'))
         and (v_risk is null or public.mg_jsa_risk_rank(j.hazards) = any (v_risk))
    )
    select jsonb_build_object(
      'range', jsonb_build_object('from', v_from, 'to', v_to),
      'total', (select count(*) from b),
      'by_risk', (select coalesce(jsonb_object_agg(case rk when 4 then 'critical' when 3 then 'high' when 2 then 'medium' when 1 then 'low' else 'none' end, n), '{}'::jsonb)
                    from (select rk, count(*) as n from b group by rk) x),
      'high_critical', (select jsonb_build_object('total', count(*), 'approved', count(*) filter (where status = 'approved'),
                          'pending', count(*) filter (where status = 'submitted'), 'returned', count(*) filter (where status = 'rejected'))
                          from b where rk >= 3),
      'by_county', (select coalesce(jsonb_agg(to_jsonb(x) order by x.total desc, x.county), '[]'::jsonb) from (
                      select county, count(*) as total, count(*) filter (where rk = 4) as critical, count(*) filter (where rk = 3) as high,
                             count(*) filter (where rk = 2) as medium, count(*) filter (where rk = 1) as low
                        from b where county is not null group by county order by count(*) desc, county limit 15) x),
      'by_company', (select coalesce(jsonb_agg(to_jsonb(x) order by x.total desc, x.name), '[]'::jsonb) from (
                      select org_id as organization_id, org_name as name, count(*) as total, count(*) filter (where rk = 4) as critical,
                             count(*) filter (where rk = 3) as high, count(*) filter (where rk = 2) as medium, count(*) filter (where rk = 1) as low
                        from b where org_id is not null group by org_id, org_name order by count(*) desc, org_name limit 15) x),
      'by_site', (select coalesce(jsonb_agg(to_jsonb(x) order by x.total desc, x.name), '[]'::jsonb) from (
                      select site_id, site_name as name, site_code as code, county, count(*) as total, count(*) filter (where rk = 4) as critical,
                             count(*) filter (where rk = 3) as high, count(*) filter (where rk = 2) as medium, count(*) filter (where rk = 1) as low
                        from b where site_id is not null group by site_id, site_name, site_code, county order by count(*) desc, site_name limit 15) x),
      'trend', jsonb_build_object('grain', v_grain, 'points', (select coalesce(jsonb_agg(to_jsonb(x) order by x.period), '[]'::jsonb) from (
                      select date_trunc(v_grain, sort_at at time zone 'UTC')::date as period, count(*) as total,
                             count(*) filter (where rk >= 3) as high_critical
                        from b group by 1) x)),
      'recurring_hazards', (select coalesce(jsonb_agg(to_jsonb(x) order by x.jsas desc, x.hazard), '[]'::jsonb) from (
                      select h.name as hazard, count(distinct b.id) as jsas, count(distinct b.site_id) as sites, count(distinct b.org_id) as companies,
                             case max(case h.risk when 'critical' then 4 when 'high' then 3 when 'medium' then 2 when 'low' then 1 else 0 end)
                               when 4 then 'critical' when 3 then 'high' when 2 then 'medium' when 1 then 'low' end as top_risk
                        from b
                        cross join lateral (
                          select left(lower(regexp_replace(btrim(e ->> 'hazard'), '\s+', ' ', 'g')), 120) as name, e ->> 'risk_level' as risk
                            from jsonb_array_elements(case when jsonb_typeof(b.hazards) = 'array' then b.hazards else '[]'::jsonb end) e
                           where coalesce(btrim(e ->> 'hazard'), '') <> '') h
                       group by h.name having count(distinct b.id) >= 2
                       order by count(distinct b.id) desc, h.name limit 10) x)));
end;
$mg$;

-- D: an AI-assisted JSA is never approved automatically (owner decision) -----------------------------------------------------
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
  if not v_row.ai_assisted and public.mg_jsa_auto_approves(v_row.site_id) then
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

-- E: a photo record needs an uploaded file ------------------------------------------------------------------------------
create or replace function public.mg_jsa_photo_uploaded(p_path text)
returns boolean language sql stable security definer set search_path = public as $mg$
  select exists (select 1 from storage.objects o where o.bucket_id = 'jsa-photos' and o.name = p_path)
$mg$;
revoke all on function public.mg_jsa_photo_uploaded(text) from public, anon;
grant execute on function public.mg_jsa_photo_uploaded(text) to authenticated;
drop policy if exists "jsa photos insert" on public.jsa_photos;
create policy "jsa photos insert" on public.jsa_photos for insert to authenticated
  with check (uploaded_by_id = auth.uid()
              and split_part(storage_path, '/', 1) = auth.uid()::text
              and exists (select 1 from public.job_safety_analyses j
                           where j.id = jsa_photos.jsa_id and j.prepared_by = auth.uid() and j.status in ('draft', 'rejected'))
              and public.mg_jsa_photo_uploaded(storage_path));

-- F: every function of ours gets a fixed search_path (advisor: function_search_path_mutable) ---------------------------------
do $fix$
declare f record;
begin
  for f in select p.oid::regprocedure::text as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.prokind = 'f' and p.proname like 'mg\_%'
              and not exists (select 1 from unnest(coalesce(p.proconfig, '{}')) c where c like 'search_path=%')
  loop execute format('alter function %s set search_path = public, extensions', f.sig); end loop;
end $fix$;

notify pgrst, 'reload schema';
commit;

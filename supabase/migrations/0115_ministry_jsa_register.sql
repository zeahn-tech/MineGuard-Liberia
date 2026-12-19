-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0115 — the Ministry JSA register (read-only).
--
-- WHAT THIS IS: read functions behind the existing /portal/jsa page, so Ministry staff can
-- list EVERY JSA in their scope (not just the newest 100), with company, site, county, preparer and
-- reviewer shown, filters that combine, and server-side counts.
--
-- WHAT THIS IS NOT: no policy, permission or approval rule changes, and no existing column is touched. The only
-- table change is one derived column (sort_at, see below) so that paging stays fast under row-level security. Authorization
-- is unchanged: the two list functions are SECURITY INVOKER, so the existing "jsa read" row-level
-- policy (and the sites/organizations policies) decide every row. A filter can only narrow what the
-- caller could already read; nothing a caller passes can widen it. Drafts are left out of the register
-- (they are working papers, not submissions); the permission model itself is not touched.
--
-- Added: indexes for the register's order and for reviewer lookups; two pure helpers; one narrow
-- SECURITY DEFINER lookup that returns only the NAME of people who prepared or reviewed a JSA the
-- caller may already read (staff cannot read other people's profiles directly).
--
-- Idempotent. Rollback: supabase/maintenance/rollback_0115_ministry_jsa_register.sql
-- ===========================================================================
begin;

-- When the JSA reached the register: its submission time, or its creation time if none was recorded. A plain stored
-- column, because the database only uses an index for the paging condition under row-level security when it compares
-- plain columns (measured: an expression read every row up to the cursor, 351,000 page reads at 50,000 JSAs; the
-- column reads about 200). Computed by the database; nothing writes it.
alter table public.job_safety_analyses
  add column if not exists sort_at timestamptz generated always as (coalesce(submitted_at, created_at)) stored;

-- Order used by the register: newest first, ties by id (stable keyset paging).
create index if not exists jsa_register_order_idx on public.job_safety_analyses (sort_at desc, id desc) where status <> 'draft';
-- Reviewer-name lookups ("who reviewed this?") by person.
create index if not exists jsa_reviewed_by_idx
  on public.job_safety_analyses (reviewed_by) where reviewed_by is not null;

-- Highest hazard risk of a JSA: 0 none, 1 low, 2 medium, 3 high, 4 critical.
create or replace function public.mg_jsa_risk_rank(p_hazards jsonb)
returns smallint language sql immutable parallel safe as $mg$
  select coalesce(max(case h ->> 'risk_level'
                        when 'critical' then 4 when 'high' then 3 when 'medium' then 2 when 'low' then 1 else 0 end), 0)::smallint
    from jsonb_array_elements(case when jsonb_typeof(p_hazards) = 'array' then p_hazards else '[]'::jsonb end) h
$mg$;
revoke all on function public.mg_jsa_risk_rank(jsonb) from public, anon;
grant execute on function public.mg_jsa_risk_rank(jsonb) to authenticated;

-- Names (only) of people who prepared or reviewed a JSA that the caller may read as Ministry staff.
-- Same two conditions as the Ministry branch of the "jsa read" policy: the jsa.read permission and site scope.
create or replace function public.mg_jsa_person_names(p_ids uuid[])
returns table (user_id uuid, name text)
language sql stable security definer set search_path = public as $mg$
  select p.id, nullif(btrim(p.name), '')
    from public.profiles p
   where public.mg_has_permission('jsa.read')
     and cardinality(coalesce(p_ids, '{}'::uuid[])) between 1 and 200
     and p.id = any (p_ids)
     and exists (
           select 1
             from public.job_safety_analyses j
             join public.sites s on s.id = j.site_id
            where (j.prepared_by = p.id or j.reviewed_by = p.id)
              and j.status <> 'draft'
              and public.mg_can_access_site_row(s.id, s.county, s.district, s.operator_name, s.organization_id))
$mg$;
revoke all on function public.mg_jsa_person_names(uuid[]) from public, anon;
grant execute on function public.mg_jsa_person_names(uuid[]) to authenticated;

-- Reads and checks the filters once, for both register functions. Filters (all optional, all combine):
-- organization_id, site_id, county, district, status[] (submitted|approved|rejected), risk[] (low|medium|high|critical),
-- route (reviewed|automatic), from / to (YYYY-MM-DD, UTC, inclusive, on the submission date), q (text, 80 characters).
-- Pure: it reads no table. Anything unexpected is refused, never guessed.
create or replace function public.mg_jsa_register_args(p_filters jsonb)
returns jsonb language plpgsql immutable set search_path = public as $mg$
declare
  v_f jsonb := case when jsonb_typeof(coalesce(p_filters, '{}'::jsonb)) = 'object' then coalesce(p_filters, '{}'::jsonb) else null end;
  v_org uuid; v_site uuid; v_county text; v_district text; v_route text; v_q text; v_like text;
  v_status text[]; v_risk smallint[]; v_from timestamptz; v_to timestamptz; v_el text;
begin
  if v_f is null then raise exception 'INVALID: bad filter'; end if;
  -- Dates must be written YYYY-MM-DD: Postgres would also accept words such as 'yesterday' or 'infinity'.
  if coalesce(v_f ->> 'from', '2000-01-01') !~ '^\d{4}-\d{2}-\d{2}$' or coalesce(v_f ->> 'to', '2000-01-01') !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'INVALID: dates are written YYYY-MM-DD';
  end if;
  begin
    v_org := nullif(v_f ->> 'organization_id', '')::uuid;
    v_site := nullif(v_f ->> 'site_id', '')::uuid;
    v_from := (nullif(v_f ->> 'from', '')::date)::timestamp at time zone 'UTC';
    v_to := ((nullif(v_f ->> 'to', '')::date) + 1)::timestamp at time zone 'UTC';
  exception when others then raise exception 'INVALID: bad filter value'; end;
  v_county := nullif(btrim(v_f ->> 'county'), '');
  v_district := nullif(btrim(v_f ->> 'district'), '');
  v_route := nullif(v_f ->> 'route', '');
  if v_route is not null and v_route not in ('reviewed', 'automatic') then raise exception 'INVALID: unknown approval route'; end if;
  v_q := nullif(btrim(v_f ->> 'q'), '');
  if char_length(coalesce(v_q, '')) > 80 or char_length(coalesce(v_county, '')) > 80 or char_length(coalesce(v_district, '')) > 80 then
    raise exception 'INVALID: filter text too long';
  end if;
  if v_q is not null then v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%'; end if;
  if v_f ? 'status' and jsonb_typeof(v_f -> 'status') = 'array' and jsonb_array_length(v_f -> 'status') > 0 then
    for v_el in select jsonb_array_elements_text(v_f -> 'status') loop
      if v_el not in ('submitted', 'approved', 'rejected') then raise exception 'INVALID: unknown status'; end if;
      v_status := array_append(v_status, v_el);
    end loop;
  end if;
  if v_f ? 'risk' and jsonb_typeof(v_f -> 'risk') = 'array' and jsonb_array_length(v_f -> 'risk') > 0 then
    for v_el in select jsonb_array_elements_text(v_f -> 'risk') loop
      if v_el not in ('low', 'medium', 'high', 'critical') then raise exception 'INVALID: unknown risk level'; end if;
      v_risk := array_append(v_risk, case v_el when 'critical' then 4 when 'high' then 3 when 'medium' then 2 else 1 end::smallint);
    end loop;
  end if;
  return jsonb_strip_nulls(jsonb_build_object('org', v_org, 'site', v_site, 'county', v_county, 'district', v_district, 'route', v_route,
           'like', v_like, 'status', to_jsonb(v_status), 'risk', to_jsonb(v_risk), 'from', v_from, 'to', v_to));
end;
$mg$;
revoke all on function public.mg_jsa_register_args(jsonb) from public, anon;
grant execute on function public.mg_jsa_register_args(jsonb) to authenticated;

-- One page of the register (rows only: fast, because the database stops after the page, in index order).
-- Paging is keyset: pass the previous page's next_cursor as p_after_ts / p_after_id.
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
            or s.name ilike v_like escape '\' or s.code ilike v_like escape '\' or o.name ilike v_like escape '\')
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

-- The counts for a filter set: how many match, and how many fall in each review state, risk level and approval
-- route. Each breakdown ignores its own filter, so it shows what choosing another option would give. The screen asks
-- for this when the filters change, not on every page turn.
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
              or s.name ilike v_like escape '\' or s.code ilike v_like escape '\' or o.name ilike v_like escape '\')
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

-- What the filter menus can offer: only companies, sites and places that have a JSA the caller can read.
-- Starts from the (few) sites and asks, with the status/site index, whether each has one.
create or replace function public.mg_jsa_register_facets()
returns jsonb language plpgsql stable security invoker set search_path = public as $mg$
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if not public.mg_has_permission('jsa.read') then raise exception 'FORBIDDEN: Ministry job safety oversight only'; end if;
  return (
    with v as (
      select s.id as site_id, s.name as site_name, s.code, s.county, s.district, s.organization_id as org_id, o.name as org_name
        from public.sites s
        left join public.organizations o on o.id = s.organization_id
       where exists (select 1 from public.job_safety_analyses j where j.site_id = s.id and j.status <> 'draft'))
    select jsonb_build_object(
      'companies', (select coalesce(jsonb_agg(jsonb_build_object('id', org_id, 'name', org_name) order by org_name), '[]'::jsonb)
                      from (select distinct org_id, org_name from v where org_id is not null) c),
      'sites', (select coalesce(jsonb_agg(jsonb_build_object('id', site_id, 'name', site_name, 'code', code, 'county', county,
                                                              'district', district, 'company_id', org_id) order by site_name), '[]'::jsonb) from v),
      'counties', (select coalesce(jsonb_agg(county order by county), '[]'::jsonb) from (select distinct county from v where county is not null) c),
      'districts', (select coalesce(jsonb_agg(jsonb_build_object('county', county, 'district', district) order by county, district), '[]'::jsonb)
                      from (select distinct county, district from v where district is not null) d)));
end;
$mg$;

-- One JSA's life story (prepared, submitted, returned, revised, approved), from the audit trail, for a JSA the
-- caller can read. Event, time and the reviewer's note only: no e-mail addresses and no earlier wording.
create or replace function public.mg_jsa_history(p_id uuid)
returns jsonb language plpgsql stable security invoker set search_path = public as $mg$
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if not public.mg_has_permission('jsa.read') then raise exception 'FORBIDDEN: Ministry job safety oversight only'; end if;
  return (
    select coalesce(jsonb_agg(jsonb_build_object('at', e.created_at, 'event', e.ev, 'note', e.note) order by e.created_at, e.id), '[]'::jsonb)
      from (
        select a.id, a.created_at, nullif(btrim(a.details -> 'after' ->> 'review_note'), '') as note,
               case
                 when a.action = 'job_safety_analyses.insert' then 'prepared'
                 when a.details -> 'after' ->> 'status' = 'submitted' then 'submitted'
                 when a.details -> 'after' ->> 'status' = 'approved'
                      then case when a.details -> 'after' ->> 'auto_approved' = 'true' then 'approved_automatically' else 'approved' end
                 when a.details -> 'after' ->> 'status' = 'rejected' then 'returned'
                 when a.details -> 'after' ->> 'status' = 'draft' then 'revised'
                 else 'edited' end as ev
          from public.audit_log a
         where a.entity_type = 'job_safety_analyses' and a.entity_id = p_id::text
           and exists (select 1 from public.job_safety_analyses j where j.id = p_id and j.status <> 'draft')
         order by a.created_at, a.id
         limit 200) e);
end;
$mg$;

do $do$
declare f text;
begin
  foreach f in array array['mg_jsa_register(jsonb,integer,timestamptz,uuid)', 'mg_jsa_register_counts(jsonb)', 'mg_jsa_register_facets()', 'mg_jsa_history(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $do$;

notify pgrst, 'reload schema';
commit;

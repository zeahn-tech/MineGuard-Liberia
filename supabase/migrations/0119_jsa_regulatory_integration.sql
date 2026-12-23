-- ============================================================================
-- MINEGUARD LIBERIA — migration 0119: JSA regulatory integration (Phase 3)
--
-- WHAT THIS ADDS (nothing here changes an existing table's data, policy, permission or the JSA approval/self-approval rules)
--
--  A. EXPLICIT RELATIONSHIPS. A nullable jsa_id on findings and on incidents ("this finding / incident refers to that JSA").
--     Nothing is ever linked automatically; most records will have none. A BEFORE trigger refuses a reference unless the JSA
--     (1) is readable by the person writing it (their own row-level security decides, so a JSA they cannot see cannot be
--     referenced or probed), (2) belongs to the SAME site as the record, and (3) has been submitted (a company's unsubmitted
--     draft is not referenced from Ministry or incident records: whether Ministry may see drafts is an open product decision).
--     Corrective actions need no column of their own: they already belong to a finding, so JSA -> finding -> corrective
--     action is navigable and the existing corrective-action workflow stays the only one.
--  B. READ-ONLY RELATIONSHIP LOOKUPS (SECURITY INVOKER, so every table's own row-level security still applies to every row):
--       mg_jsa_related(jsa)            the findings, corrective actions, incidents and inspections connected to a JSA
--       mg_record_jsas(kind, id)       the JSAs connected to an incident / finding / inspection
--     For an inspection, JSAs referenced by its findings are EXPLICIT; JSAs at the same site whose job date is the inspection
--     date are returned separately as CONTEXTUAL (same site and day: not evidence the JSA was in use during the inspection).
--  C. NOTIFICATIONS through the existing notifications table and mg_notify() helper (de-duplicated per person and event, never
--     blocks the real action, kept as history): a JSA submitted for review -> the company's eligible reviewers (not the preparer);
--     approved by a reviewer -> the preparer; returned -> the preparer. Previews carry no JSA content. Ministry is not notified.
--  D. mg_jsa_risk_report(filters): risk monitoring over the same scope and filters as the register.
--  E. mg_jsa_review_history(jsa): who did what and when, with the previous and revised values, read from audit_log UNDER
--     audit_log's own geographic row-level security (0114). Audit evidence stays append-only and its access rules are not touched.
--
-- Idempotent. Rollback: supabase/maintenance/rollback_0119_jsa_regulatory_integration.sql
-- ============================================================================
begin;

-- A. explicit references -------------------------------------------------------------------------------------------------------
alter table public.findings  add column if not exists jsa_id uuid references public.job_safety_analyses(id) on delete set null;
alter table public.incidents add column if not exists jsa_id uuid references public.job_safety_analyses(id) on delete set null;
create index if not exists findings_jsa_idx  on public.findings (jsa_id)  where jsa_id is not null;
create index if not exists incidents_jsa_idx on public.incidents (jsa_id) where jsa_id is not null;

create or replace function public.mg_check_jsa_reference()
returns trigger
language plpgsql
security invoker set search_path = public
as $mg$
declare
  v_site uuid; v_status text;
begin
  if new.jsa_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.jsa_id is not distinct from old.jsa_id then return new; end if;
  -- invoker rights: a JSA the writer cannot read is simply not found
  select j.site_id, j.status into v_site, v_status from public.job_safety_analyses j where j.id = new.jsa_id;
  if not found then raise exception 'INVALID: that JSA is not available'; end if;
  if v_site is distinct from new.site_id then raise exception 'INVALID: a JSA can only be referenced from a record at the same site'; end if;
  if v_status = 'draft' then raise exception 'INVALID: only a submitted JSA can be referenced'; end if;
  return new;
end;
$mg$;
revoke all on function public.mg_check_jsa_reference() from public, anon, authenticated;

drop trigger if exists findings_jsa_reference on public.findings;
create trigger findings_jsa_reference before insert or update of jsa_id on public.findings
  for each row execute function public.mg_check_jsa_reference();
drop trigger if exists incidents_jsa_reference on public.incidents;
create trigger incidents_jsa_reference before insert or update of jsa_id on public.incidents
  for each row execute function public.mg_check_jsa_reference();

-- B. relationship lookups ------------------------------------------------------------------------------------------------------
create or replace function public.mg_jsa_brief(p_id uuid)
returns jsonb
language sql
stable
security invoker set search_path = public
as $mg$
  select jsonb_build_object('id', j.id, 'task', j.task_description, 'job_date', j.job_date, 'status', j.status,
           'auto_approved', j.auto_approved,
           'top_risk', case public.mg_jsa_risk_rank(j.hazards) when 4 then 'critical' when 3 then 'high' when 2 then 'medium' when 1 then 'low' end,
           'site_id', j.site_id)
    from public.job_safety_analyses j where j.id = p_id
$mg$;

create or replace function public.mg_jsa_related(p_jsa uuid)
returns jsonb
language plpgsql
stable
security invoker set search_path = public
as $mg$
declare
  v_site uuid; v_date date;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  select j.site_id, j.job_date into v_site, v_date from public.job_safety_analyses j where j.id = p_jsa and j.status <> 'draft';
  if not found then raise exception 'NOT_FOUND'; end if;
  return jsonb_build_object(
    'findings', (select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'title', f.title, 'severity', f.severity, 'status', f.status,
                          'inspection_id', f.inspection_id, 'created_at', f.created_at) order by f.created_at desc), '[]'::jsonb)
                   from public.findings f where f.jsa_id = p_jsa),
    'corrective_actions', (select coalesce(jsonb_agg(jsonb_build_object('id', ca.id, 'finding_id', ca.finding_id, 'status', ca.status,
                          'due_at', ca.due_at, 'description', left(ca.description, 140)) order by ca.due_at), '[]'::jsonb)
                   from public.corrective_actions ca where ca.finding_id in (select f.id from public.findings f where f.jsa_id = p_jsa)),
    'incidents', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'type', i.type, 'severity', i.severity, 'status', i.status,
                          'occurred_at', i.occurred_at) order by i.occurred_at desc), '[]'::jsonb)
                   from public.incidents i where i.jsa_id = p_jsa),
    -- explicit: inspections whose findings refer to this JSA
    'inspections', (select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'status', n.status, 'when', n.at) order by n.at desc), '[]'::jsonb)
                   from (select distinct n2.id, n2.status, coalesce(n2.submitted_at, n2.created_at) as at
                           from public.inspections n2 where n2.id in (select f.inspection_id from public.findings f where f.jsa_id = p_jsa)) n),
    -- contextual only: same site, and the inspection took place on the JSA's job date
    -- Ministry staff only: a company reading its own JSA sees what is explicitly linked to it, not the Ministry's same-day inspections
    'contextual_inspections', (select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'status', n.status, 'when', n.at) order by n.at desc), '[]'::jsonb)
                   from (select n2.id, n2.status, coalesce(n2.submitted_at, n2.created_at) as at
                           from public.inspections n2
                          where public.mg_has_permission('jsa.read') and n2.site_id = v_site and (coalesce(n2.submitted_at, n2.created_at) at time zone 'UTC')::date = v_date
                            and n2.id not in (select f.inspection_id from public.findings f where f.jsa_id = p_jsa)
                          limit 20) n));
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

-- C. notifications ------------------------------------------------------------------------------------------------------------
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('ca_deadline','ca_decision','report_status',
                  'org_invitation','org_request','org_decision','org_role','org_status',
                  'org_site_request','worker_voice','inspection_assignment','inspection_decision','ministry_notice','help_ticket','export_ready',
                  'jsa_review'));

create or replace function public.mg_notify_on_jsa()
returns trigger
language plpgsql
security definer set search_path = public
as $mg$
declare
  v_site text; v_org uuid; v_ver text := new.row_version::text; v_auto boolean := false; r record;
begin
  begin
    select s.name, s.organization_id into v_site, v_org from public.sites s where s.id = new.site_id;
    if new.status = 'submitted' and old.status is distinct from 'submitted' then
      -- mg_jsa_submit() sets 'submitted' and then, for a company administrator / site manager / safety officer, approves it in the
      -- same transaction: there is nothing to review, so nobody is told to review it. (Same rule, same session, as the submit.)
      v_auto := auth.uid() is not null and auth.uid() = new.prepared_by and public.mg_jsa_auto_approves(new.site_id);
      -- the people who may review it: the same rule as mg_can_review_jsa(), minus the preparer (nobody reviews their own)
      for r in
        select distinct m.user_id
          from public.organization_members m
          join public.organizations o on o.id = m.organization_id
          join public.profiles p on p.id = m.user_id and p.deleted_at is null and p.restricted_at is null
         where not v_auto
           and m.organization_id = v_org and m.status = 'active' and o.status = 'approved'
           and m.user_id is distinct from new.prepared_by
           and (m.org_role = 'company_admin'
                or (m.org_role in ('site_manager', 'safety_officer', 'supervisor')
                    and exists (select 1 from public.site_assignments sa
                                 where sa.user_id = m.user_id and sa.site_id = new.site_id and sa.revoked_at is null)))
      loop
        perform public.mg_notify(r.user_id, 'jsa:submitted:' || new.id || ':' || v_ver, 'jsa_review', 'info',
          'A job safety analysis is waiting for your review',
          'A JSA for ' || coalesce(v_site, 'your site') || ' was submitted for review.', '/operate/jsa');
      end loop;
    elsif new.status = 'approved' and old.status = 'submitted' and not coalesce(new.auto_approved, false) then
      perform public.mg_notify(new.prepared_by, 'jsa:approved:' || new.id || ':' || v_ver, 'jsa_review', 'info',
        'Your job safety analysis was approved',
        'Your JSA for ' || coalesce(v_site, 'your site') || ' was approved.', '/operate/jsa');
    elsif new.status = 'rejected' and old.status = 'submitted' then
      perform public.mg_notify(new.prepared_by, 'jsa:returned:' || new.id || ':' || v_ver, 'jsa_review', 'warning',
        'Your job safety analysis was returned for changes',
        'Your JSA for ' || coalesce(v_site, 'your site') || ' was returned. Open it to read the reviewer''s comments.', '/operate/jsa');
    end if;
  exception when others then
    raise warning 'mg_notify_on_jsa failed: %', sqlerrm;        -- a notification problem must never block the JSA workflow
  end;
  return new;
end;
$mg$;
revoke all on function public.mg_notify_on_jsa() from public, anon, authenticated;

drop trigger if exists job_safety_analyses_notify on public.job_safety_analyses;
create trigger job_safety_analyses_notify after update of status on public.job_safety_analyses
  for each row when (old.status is distinct from new.status) execute function public.mg_notify_on_jsa();

-- D. risk monitoring ------------------------------------------------------------------------------------------------------------
-- Same scope and filters as the register (migration 0115): rows are read by the CALLER, so row-level security decides, and
-- only submitted JSAs are counted. Every figure is a count of JSAs; a share is a share of the JSAs in that same group. None of
-- it is an incident rate or a safety-performance measure (there is no exposure denominator such as hours worked).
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
              or s.name ilike v_like escape '\' or s.code ilike v_like escape '\' or o.name ilike v_like escape '\')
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

-- E. review history ----------------------------------------------------------------------------------------------------------------
-- Names for the people who acted on ONE JSA's audit trail; only if the caller is Ministry staff with scope over that JSA's site.
create or replace function public.mg_jsa_actor_names(p_jsa uuid, p_ids uuid[])
returns table (user_id uuid, display text)
language sql
stable
security definer set search_path = public
as $mg$
  select p.id,
         case when p.role in ('admin', 'supervisor', 'inspector', 'registrar') then 'Ministry'
              else coalesce(nullif(btrim(p.name), ''), 'Company member') end
    from public.profiles p
   where public.mg_has_permission('jsa.read')
     and cardinality(coalesce(p_ids, '{}'::uuid[])) between 1 and 50
     and p.id = any (p_ids)
     and exists (select 1 from public.job_safety_analyses j join public.sites s on s.id = j.site_id
                  where j.id = p_jsa and j.status <> 'draft'
                    and public.mg_can_access_site_row(s.id, s.county, s.district, s.operator_name, s.organization_id))
     and exists (select 1 from public.audit_log a where a.entity_type = 'job_safety_analyses' and a.entity_id = p_jsa::text and a.actor_id = p.id)
$mg$;

create or replace function public.mg_jsa_review_history(p_id uuid)
returns jsonb
language plpgsql
stable
security invoker set search_path = public
as $mg$
declare
  v_out jsonb; v_actors uuid[];
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if not public.mg_has_permission('jsa.read') then raise exception 'FORBIDDEN: Ministry job safety oversight only'; end if;
  if not exists (select 1 from public.job_safety_analyses j where j.id = p_id and j.status <> 'draft') then raise exception 'NOT_FOUND'; end if;
  -- invoker rights: audit_log's own geographic policy decides which entries the caller can read at all
  select array_agg(distinct a.actor_id) into v_actors from public.audit_log a
   where a.entity_type = 'job_safety_analyses' and a.entity_id = p_id::text and a.actor_id is not null;
  with names as (select n.user_id, n.display from public.mg_jsa_actor_names(p_id, coalesce(v_actors, '{}')) n),
  ev as (
    select a.id, a.created_at, a.actor_id, a.action, a.details,
           (a.details -> 'before') as b, (a.details -> 'after') as af
      from public.audit_log a
     where a.entity_type = 'job_safety_analyses' and a.entity_id = p_id::text
     order by a.created_at, a.id limit 200)
  select coalesce(jsonb_agg(jsonb_build_object(
      'at', e.created_at,
      'by', coalesce((select display from names where user_id = e.actor_id), case when e.actor_id is null then 'System' else 'A user' end),
      'event', case
                 when e.action = 'job_safety_analyses.insert' then 'prepared'
                 when e.af ->> 'status' = 'submitted' then 'submitted'
                 when e.af ->> 'status' = 'approved' then case when e.af ->> 'auto_approved' = 'true' then 'approved_automatically' else 'approved' end
                 when e.af ->> 'status' = 'rejected' then 'returned'
                 when e.af ->> 'status' = 'draft' then 'revised'
                 else 'edited' end,
      'note', nullif(btrim(e.af ->> 'review_note'), ''),
      'changes', case when e.action = 'job_safety_analyses.insert' or jsonb_typeof(e.b) <> 'object' then '[]'::jsonb else (
          select coalesce(jsonb_agg(jsonb_build_object(
                   'field', k.key,
                   'before', case k.key when 'hazards' then (select to_jsonb(count(*)) from jsonb_array_elements(case when jsonb_typeof(e.b -> 'hazards') = 'array' then e.b -> 'hazards' else '[]'::jsonb end))
                                        when 'ppe' then e.b -> 'ppe' else to_jsonb(left(e.b ->> k.key, 300)) end,
                   'after',  case k.key when 'hazards' then (select to_jsonb(count(*)) from jsonb_array_elements(case when jsonb_typeof(e.af -> 'hazards') = 'array' then e.af -> 'hazards' else '[]'::jsonb end))
                                        when 'ppe' then e.af -> 'ppe' else to_jsonb(left(e.af ->> k.key, 300)) end,
                   'added', case when k.key = 'hazards' then (select coalesce(jsonb_agg(distinct x ->> 'hazard') filter (where x ->> 'hazard' is not null), '[]'::jsonb)
                              from jsonb_array_elements(case when jsonb_typeof(e.af -> 'hazards') = 'array' then e.af -> 'hazards' else '[]'::jsonb end) x
                             where not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(e.b -> 'hazards') = 'array' then e.b -> 'hazards' else '[]'::jsonb end) y where y ->> 'hazard' = x ->> 'hazard')) end,
                   'removed', case when k.key = 'hazards' then (select coalesce(jsonb_agg(distinct y ->> 'hazard') filter (where y ->> 'hazard' is not null), '[]'::jsonb)
                              from jsonb_array_elements(case when jsonb_typeof(e.b -> 'hazards') = 'array' then e.b -> 'hazards' else '[]'::jsonb end) y
                             where not exists (select 1 from jsonb_array_elements(case when jsonb_typeof(e.af -> 'hazards') = 'array' then e.af -> 'hazards' else '[]'::jsonb end) x where x ->> 'hazard' = y ->> 'hazard')) end
                 ) order by k.key), '[]'::jsonb)
            from jsonb_each(e.b) k
           where k.key in ('task_description', 'location_area', 'job_date', 'hazards', 'ppe', 'review_note', 'status')) end
    ) order by e.created_at, e.id), '[]'::jsonb) into v_out
    from ev e;
  return v_out;
end;
$mg$;

-- grants -----------------------------------------------------------------------------------------------------------------------------
do $do$
declare f text;
begin
  foreach f in array array['mg_jsa_brief(uuid)', 'mg_jsa_related(uuid)', 'mg_record_jsas(text,uuid)', 'mg_jsa_risk_report(jsonb)',
                           'mg_jsa_actor_names(uuid,uuid[])', 'mg_jsa_review_history(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end $do$;

notify pgrst, 'reload schema';
commit;

-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0110 — dashboard figures that match the records.
--
--  * Deaths are counted from the fatalities field of EVERY incident, not only those typed 'fatality'
--    (an incident typed 'fatality' with no number still counts as one death). Risk scores use the same rule.
--  * Command-centre stats gain open findings and the breakdowns the charts used to count
--    in the browser.
--  * Default weekly and monthly trends start on a whole week or month.
--  * mg_audit_activity(): the audit charts are counted over the whole period, not the newest 200 entries.
--  * The incident status type is named incident_status everywhere (production already is).
--
--  * One overdue rule: past the deadline and not submitted, verified or closed.
--
-- No data is changed. Idempotent. Rollback: supabase/maintenance/rollback_0110_dashboard_accuracy.sql
-- ===========================================================================

begin;

create or replace function public.mg_command_center_stats()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $mg$
  select jsonb_build_object(
    'scope',
      coalesce((select p.scope::text from public.mg_profile() p), 'national'),
    'sites',
      (select count(*) from public.sites),
    'activeSites',
      (select count(*) from public.sites where status = 'active'),
    'inspectionsTotal',
      (select count(*) from public.inspections),
    'inspectionsUnderReview',
      (select count(*) from public.inspections where status = 'under_review'),
    'findingsTotal',
      (select count(*) from public.findings),
    'findingsOpen',
      (select count(*) from public.findings
        where status in ('open', 'acknowledged')),
    'findingsCriticalOpen',
      (select count(*) from public.findings
        where severity = 'critical' and status in ('open', 'acknowledged')),
    'correctiveActionsOpen',
      (select count(*) from public.corrective_actions
        where status not in ('closed', 'verified')),
    'correctiveActionsAwaitingReview',
      (select count(*) from public.corrective_actions where status = 'submitted'),
    'correctiveActionsOverdue',
      (select count(*) from public.corrective_actions
        where status not in ('closed', 'verified', 'submitted') and due_at < now()),
    'incidentsTotal',
      (select count(*) from public.incidents),
    'fatalities',
      (select coalesce(sum(coalesce(fatalities, case when type = 'fatality' then 1 else 0 end)), 0)
         from public.incidents),
    'envAlerts',
      (select count(*) from public.environmental_observations
        where status <> 'resolved'
          and verification in ('measured', 'verified')),
    'envByCategory',
      (select coalesce(jsonb_object_agg(g.category::text, g.n), '{}'::jsonb)
         from (select category, count(*) as n
                 from public.environmental_observations
                group by category) g),
    'communityReports',
      (select count(*) from public.community_reports),
    'communityReportsPending',
      (select count(*) from public.community_reports
        where status = 'submitted'),
    'inspectionCoveragePct',
      (select case
                when count(*) = 0 then 0
                else round(
                  100.0
                  * (select count(distinct i.site_id)
                       from public.inspections i
                      where i.status = 'approved')
                  / count(*))
              end
         from public.sites),
    'envAlertsByCategory',
      (select coalesce(jsonb_object_agg(g.category::text, g.n), '{}'::jsonb)
         from (select category, count(*) as n
                 from public.environmental_observations
                where status <> 'resolved' and verification in ('measured', 'verified')
                group by category) g),
    'communityByStatus',
      (select coalesce(jsonb_object_agg(g.status::text, g.n), '{}'::jsonb)
         from (select status, count(*) as n from public.community_reports group by status) g),
    'communityByCategory',
      (select coalesce(jsonb_object_agg(g.category::text, g.n), '{}'::jsonb)
         from (select category, count(*) as n from public.community_reports group by category) g),
    'countyCounts',
      (select coalesce(jsonb_object_agg(g.county::text, g.n), '{}'::jsonb)
         from (select county, count(*) as n
                 from public.sites
                group by county) g),
    'incidentTypes',
      (select coalesce(jsonb_object_agg(g.type::text, g.n), '{}'::jsonb)
         from (select type, count(*) as n
                 from public.incidents
                group by type) g)
  )
$mg$;

create or replace function public.mg_trend_events(p_metric text)
returns table (ts timestamptz, v numeric, county text)
language sql
stable
security invoker
set search_path = public
as $mg$
  select i.occurred_at, 1::numeric, s.county
    from public.incidents i join public.sites s on s.id = i.site_id
   where p_metric = 'incidents'
  union all
  select i.occurred_at, coalesce(i.fatalities, case when i.type = 'fatality' then 1 else 0 end)::numeric, s.county
    from public.incidents i join public.sites s on s.id = i.site_id
   where p_metric = 'fatalities' and (i.type = 'fatality' or i.fatalities > 0)
  union all
  select i.submitted_at, 1::numeric, s.county
    from public.inspections i join public.sites s on s.id = i.site_id
   where p_metric = 'inspections' and i.submitted_at is not null
  union all
  select f.created_at, 1::numeric, s.county
    from public.findings f join public.sites s on s.id = f.site_id
   where p_metric = 'findings'
  union all
  select f.created_at, 1::numeric, s.county
    from public.findings f join public.sites s on s.id = f.site_id
   where p_metric = 'critical_findings' and f.severity = 'critical'
  union all
  select o.observed_at, 1::numeric, s.county
    from public.environmental_observations o join public.sites s on s.id = o.site_id
   where p_metric = 'observations'
  union all
  select r.created_at, 1::numeric, r.county
    from public.community_reports r
   where p_metric = 'community_reports'
$mg$;

create or replace function public.mg_trend_series(
  p_metric text,
  p_bucket text default 'month',
  p_from   date default null,
  p_to     date default null
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $mg$
declare
  v_to    date;
  v_from  date;
  v_step  interval;
  v_first timestamp;
  v_last  timestamp;
  v_n     integer;
  v_pts   jsonb;
  v_total numeric;
begin
  if p_metric is null or p_metric not in (
       'incidents', 'fatalities', 'inspections', 'findings',
       'critical_findings', 'observations', 'community_reports') then
    raise exception 'INVALID_INPUT: unknown trend metric %', coalesce(p_metric, '<null>');
  end if;
  if p_bucket is null or p_bucket not in ('day', 'week', 'month') then
    raise exception 'INVALID_INPUT: bucket must be day, week or month';
  end if;

  v_to := coalesce(p_to, (now() at time zone 'UTC')::date);
  -- The default window starts on a whole week or month, so the first bar is never a part-period.
  v_from := coalesce(p_from, case p_bucket
              when 'day'  then v_to - 29
              when 'week' then (date_trunc('week', v_to::timestamp) - interval '11 weeks')::date
              else (date_trunc('month', v_to::timestamp) - interval '11 months')::date end);
  if v_from > v_to then
    raise exception 'INVALID_INPUT: from must not be after to';
  end if;

  v_step  := case p_bucket when 'day' then interval '1 day'
                           when 'week' then interval '1 week'
                           else interval '1 month' end;
  v_first := date_trunc(p_bucket, v_from::timestamp);
  v_last  := date_trunc(p_bucket, v_to::timestamp);
  v_n := case p_bucket
           when 'day'   then (v_last::date - v_first::date) + 1
           when 'week'  then ((v_last::date - v_first::date) / 7) + 1
           else (extract(year from age(v_last, v_first))::int * 12
                 + extract(month from age(v_last, v_first))::int) + 1 end;
  if v_n > 400 then
    raise exception 'INVALID_INPUT: range too large (% buckets, max 400)', v_n;
  end if;

  with b as (
    select g::date as bucket
      from generate_series(v_first, v_last, v_step) g
  ), ev as (
    select date_trunc(p_bucket, e.ts at time zone 'UTC')::date as bucket, e.v
      from public.mg_trend_events(p_metric) e
     where e.ts >= (v_from::timestamp at time zone 'UTC')
       and e.ts <  ((v_to + 1)::timestamp at time zone 'UTC')
  ), agg as (
    select b.bucket, coalesce(sum(ev.v), 0) as value
      from b left join ev on ev.bucket = b.bucket
     group by b.bucket
  )
  select jsonb_agg(jsonb_build_object('bucket', a.bucket, 'value', a.value) order by a.bucket),
         coalesce(sum(a.value), 0)
    into v_pts, v_total
    from agg a;

  return jsonb_build_object(
    'metric', p_metric, 'bucket', p_bucket,
    'from', v_from, 'to', v_to,
    'total', v_total, 'points', coalesce(v_pts, '[]'::jsonb));
end
$mg$;

create or replace function public.mg_summary_report(
  p_from date default null,
  p_to   date default null
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $mg$
declare
  v_to     date;
  v_from   date;
  v_lo     timestamptz;
  v_hi     timestamptz;
  v_scope  text;
  v_out    jsonb;
begin
  v_to   := coalesce(p_to, (now() at time zone 'UTC')::date);
  v_from := coalesce(p_from, v_to - 89);
  if v_from > v_to then
    raise exception 'INVALID_INPUT: from must not be after to';
  end if;
  if (v_to - v_from) > 800 then
    raise exception 'INVALID_INPUT: range too large (max 800 days)';
  end if;
  v_lo := (v_from::timestamp at time zone 'UTC');
  v_hi := ((v_to + 1)::timestamp at time zone 'UTC');
  v_scope := coalesce((select p.scope::text from public.mg_profile() p), 'national');

  select jsonb_build_object(
    'generatedAt', now(),
    'scope', v_scope,
    'period', jsonb_build_object('from', v_from, 'to', v_to),
    'activity', jsonb_build_object(
      'incidents',
        (select count(*) from public.incidents
          where occurred_at >= v_lo and occurred_at < v_hi),
      'fatalities',
        (select coalesce(sum(coalesce(fatalities, case when type = 'fatality' then 1 else 0 end)), 0) from public.incidents
          where occurred_at >= v_lo and occurred_at < v_hi),
      'inspectionsSubmitted',
        (select count(*) from public.inspections
          where submitted_at >= v_lo and submitted_at < v_hi),
      'findings',
        (select count(*) from public.findings
          where created_at >= v_lo and created_at < v_hi),
      'criticalFindings',
        (select count(*) from public.findings
          where severity = 'critical' and created_at >= v_lo and created_at < v_hi),
      'observations',
        (select count(*) from public.environmental_observations
          where observed_at >= v_lo and observed_at < v_hi),
      'communityReports',
        (select count(*) from public.community_reports
          where created_at >= v_lo and created_at < v_hi)),
    'position', jsonb_build_object(
      'sites', (select count(*) from public.sites),
      'activeSites', (select count(*) from public.sites where status = 'active'),
      'openCorrectiveActions',
        (select count(*) from public.corrective_actions
          where status not in ('closed', 'verified')),
      'overdueCorrectiveActions',
        (select count(*) from public.corrective_actions
          where status not in ('closed', 'verified', 'submitted') and due_at < now()),
      'openCriticalFindings',
        (select count(*) from public.findings
          where severity = 'critical' and status in ('open', 'acknowledged')),
      'unresolvedVerifiedEnvAlerts',
        (select count(*) from public.environmental_observations
          where status <> 'resolved' and verification in ('measured', 'verified')),
      'reportsAwaitingTriage',
        (select count(*) from public.community_reports where status = 'submitted')),
    'byCounty',
      (select coalesce(jsonb_agg(c order by (c->>'county')), '[]'::jsonb)
         from (
           select jsonb_build_object(
                    'county', s.county,
                    'sites', count(*),
                    'incidents', coalesce(sum(x.inc), 0),
                    'fatalities', coalesce(sum(x.fat), 0),
                    'criticalFindings', coalesce(sum(x.crit), 0),
                    'overdueCorrectiveActions', coalesce(sum(x.od), 0)) as c
             from public.sites s
             left join lateral (
               select
                 (select count(*) from public.incidents i
                   where i.site_id = s.id
                     and i.occurred_at >= v_lo and i.occurred_at < v_hi) as inc,
                 (select coalesce(sum(coalesce(i.fatalities, case when i.type = 'fatality' then 1 else 0 end)), 0) from public.incidents i
                   where i.site_id = s.id
                     and i.occurred_at >= v_lo and i.occurred_at < v_hi) as fat,
                 (select count(*) from public.findings f
                   where f.site_id = s.id and f.severity = 'critical'
                     and f.created_at >= v_lo and f.created_at < v_hi) as crit,
                 (select count(*) from public.corrective_actions ca
                   where ca.site_id = s.id
                     and ca.status not in ('closed', 'verified', 'submitted')
                     and ca.due_at < now()) as od
             ) x on true
            group by s.county
         ) t),
    'topRiskSites',
      (select coalesce(jsonb_agg(r order by (r->>'score')::numeric desc, r->>'code'), '[]'::jsonb)
         from (
           select jsonb_build_object(
                    'siteId', s.id, 'code', s.code, 'name', s.name,
                    'county', s.county,
                    'score', rs->'score',
                    'configVersion', rs->'configVersion') as r
             from public.mg_risk_scores() rs
             join public.sites s on s.id = (rs->>'siteId')::uuid
            order by (rs->>'score')::numeric desc, s.code
            limit 10
         ) t)
  ) into v_out;

  return v_out;
end
$mg$;

create or replace function public.mg_risk_scores(
  p_version integer default null,
  p_as_of   timestamptz default null
)
returns setof jsonb
language plpgsql
stable
security invoker
set search_path = public
as $mg$
declare
  cfg  public.risk_config_versions;
  asof timestamptz := coalesce(p_as_of, now());
begin
  if p_version is not null then
    select * into cfg from public.risk_config_versions where version = p_version;
    if not found then
      raise exception 'RISK_CONFIG_NOT_FOUND: no risk configuration version %', p_version;
    end if;
  else
    cfg := public.mg_risk_config_at(asof);
    if cfg.id is null then
      return; -- caller cannot read any configuration (no role): no scores
    end if;
  end if;

  return query
  with counts as (
    select s.id as site_id,
           jsonb_build_object(
             'siteId', s.id,
             'findingsTotal', f.total,
             'lowFindings', f.low,
             'mediumFindings', f.med,
             'highFindings', f.high,
             'criticalFindings', f.crit,
             'overdueCAs', c.overdue,
             'lateClosedCAs', c.late_closed,
             'fatalityIncidents', i.fat,
             'seriousIncidents', i.ser,
             'envAlerts', e.alerts) as j
      from public.sites s
      left join lateral (
        select count(*) as total,
               count(*) filter (where f2.severity = 'low') as low,
               count(*) filter (where f2.severity = 'medium') as med,
               count(*) filter (where f2.severity = 'high') as high,
               count(*) filter (where f2.severity = 'critical') as crit
          from public.findings f2
         where f2.site_id = s.id
      ) f on true
      left join lateral (
        select count(*) filter (
                 where c2.status not in ('closed', 'verified', 'submitted')
                   and c2.due_at < now()) as overdue,
               count(*) filter (
                 where c2.status in ('closed', 'verified')
                   and c2.closed_at is not null
                   and c2.closed_at > c2.due_at
                   and c2.closed_at >= asof - make_interval(days => cfg.historical_lookback_days)
                   and c2.closed_at <= asof) as late_closed
          from public.corrective_actions c2
         where c2.site_id = s.id
      ) c on true
      left join lateral (
        select count(*) filter (where i2.type = 'fatality' or coalesce(i2.fatalities, 0) > 0) as fat,
               count(*) filter (where i2.type <> 'fatality' and coalesce(i2.fatalities, 0) = 0
                                  and i2.severity in ('high', 'critical')) as ser
          from public.incidents i2
         where i2.site_id = s.id
      ) i on true
      left join lateral (
        select count(*) as alerts
          from public.environmental_observations o2
         where o2.site_id = s.id
           and o2.status <> 'resolved'
           and o2.verification in ('measured', 'verified')
      ) e on true
  )
  select counts.j
         || public.mg_risk_build(counts.j, cfg.weights, cfg.historical_lookback_days)
         || jsonb_build_object('configVersion', cfg.version,
                               'configEffectiveFrom', cfg.effective_from)
    from counts;
end
$mg$;

create or replace function public.mg_risk_explanation(
  p_site_id uuid,
  p_version integer default null,
  p_as_of   timestamptz default null
)
returns jsonb
language plpgsql
stable
security invoker
set search_path = public
as $mg$
declare
  cfg  public.risk_config_versions;
  asof timestamptz := coalesce(p_as_of, now());
  res  jsonb;
begin
  if p_version is not null then
    select * into cfg from public.risk_config_versions where version = p_version;
    if not found then
      raise exception 'RISK_CONFIG_NOT_FOUND: no risk configuration version %', p_version;
    end if;
  else
    cfg := public.mg_risk_config_at(asof);
    if cfg.id is null then
      return null;
    end if;
  end if;

  select base.j
         || public.mg_risk_build(base.j, cfg.weights, cfg.historical_lookback_days)
         || jsonb_build_object('configVersion', cfg.version,
                               'configEffectiveFrom', cfg.effective_from)
    into res
    from (
      select jsonb_build_object(
        'siteId', s.id,
        'code', s.code,
        'name', s.name,
        'findingsTotal', f.total,
        'lowFindings', f.low,
        'mediumFindings', f.med,
        'highFindings', f.high,
        'criticalFindings', f.crit,
        'overdueCAs', c.overdue,
        'lateClosedCAs', c.late_closed,
        'fatalityIncidents', i.fat,
        'seriousIncidents', i.ser,
        'envAlerts', e.alerts,
        'lowIds', f.low_ids,
        'mediumIds', f.med_ids,
        'highIds', f.high_ids,
        'criticalIds', f.crit_ids,
        'overdueCaIds', c.overdue_ids,
        'lateClosedCaIds', c.late_ids,
        'fatalityIds', i.fat_ids,
        'seriousIncidentIds', i.ser_ids,
        'envAlertIds', e.alert_ids,
        'allFindingIds', f.all_ids) as j
      from public.sites s
      left join lateral (
        select count(*) as total,
               count(*) filter (where f2.severity = 'low') as low,
               count(*) filter (where f2.severity = 'medium') as med,
               count(*) filter (where f2.severity = 'high') as high,
               count(*) filter (where f2.severity = 'critical') as crit,
               coalesce(jsonb_agg(f2.id::text order by f2.id)
                          filter (where f2.severity = 'low'), '[]'::jsonb) as low_ids,
               coalesce(jsonb_agg(f2.id::text order by f2.id)
                          filter (where f2.severity = 'medium'), '[]'::jsonb) as med_ids,
               coalesce(jsonb_agg(f2.id::text order by f2.id)
                          filter (where f2.severity = 'high'), '[]'::jsonb) as high_ids,
               coalesce(jsonb_agg(f2.id::text order by f2.id)
                          filter (where f2.severity = 'critical'), '[]'::jsonb) as crit_ids,
               coalesce(jsonb_agg(f2.id::text order by f2.id), '[]'::jsonb) as all_ids
          from public.findings f2
         where f2.site_id = s.id
      ) f on true
      left join lateral (
        select count(*) filter (
                 where c2.status not in ('closed', 'verified', 'submitted')
                   and c2.due_at < now()) as overdue,
               count(*) filter (
                 where c2.status in ('closed', 'verified')
                   and c2.closed_at is not null
                   and c2.closed_at > c2.due_at
                   and c2.closed_at >= asof - make_interval(days => cfg.historical_lookback_days)
                   and c2.closed_at <= asof) as late_closed,
               coalesce(jsonb_agg(c2.id::text order by c2.id) filter (
                 where c2.status not in ('closed', 'verified', 'submitted')
                   and c2.due_at < now()), '[]'::jsonb) as overdue_ids,
               coalesce(jsonb_agg(c2.id::text order by c2.id) filter (
                 where c2.status in ('closed', 'verified')
                   and c2.closed_at is not null
                   and c2.closed_at > c2.due_at
                   and c2.closed_at >= asof - make_interval(days => cfg.historical_lookback_days)
                   and c2.closed_at <= asof), '[]'::jsonb) as late_ids
          from public.corrective_actions c2
         where c2.site_id = s.id
      ) c on true
      left join lateral (
        select count(*) filter (where i2.type = 'fatality' or coalesce(i2.fatalities, 0) > 0) as fat,
               count(*) filter (where i2.type <> 'fatality' and coalesce(i2.fatalities, 0) = 0
                                  and i2.severity in ('high', 'critical')) as ser,
               coalesce(jsonb_agg(i2.id::text order by i2.id)
                          filter (where i2.type = 'fatality' or coalesce(i2.fatalities, 0) > 0), '[]'::jsonb) as fat_ids,
               coalesce(jsonb_agg(i2.id::text order by i2.id)
                          filter (where i2.type <> 'fatality' and coalesce(i2.fatalities, 0) = 0
                                    and i2.severity in ('high', 'critical')),
                          '[]'::jsonb) as ser_ids
          from public.incidents i2
         where i2.site_id = s.id
      ) i on true
      left join lateral (
        select count(*) as alerts,
               coalesce(jsonb_agg(o2.id::text order by o2.id), '[]'::jsonb) as alert_ids
          from public.environmental_observations o2
         where o2.site_id = s.id
           and o2.status <> 'resolved'
           and o2.verification in ('measured', 'verified')
      ) e on true
     where s.id = p_site_id
    ) base;

  return res; -- NULL when the site is absent or not visible to the caller (RLS)
end
$mg$;

create or replace function public.mg_company_oversight()
returns table (organization_id uuid, name text, status text, sites integer, open_actions integer,
               overdue_actions integer, incidents_30d integer, last_inspection timestamptz)
language plpgsql stable security invoker set search_path = public
as $mg$
begin
  if auth.uid() is null or not public.mg_is_staff() then
    raise exception 'FORBIDDEN: Ministry staff only';
  end if;
  return query
    select o.id, o.name, o.status,
           (select count(*)::int from public.sites s where s.organization_id = o.id),
           (select count(*)::int from public.corrective_actions ca join public.sites s on s.id = ca.site_id
             where s.organization_id = o.id and ca.status not in ('verified', 'closed')),
           (select count(*)::int from public.corrective_actions ca join public.sites s on s.id = ca.site_id
             where s.organization_id = o.id and ca.status not in ('closed', 'verified', 'submitted') and ca.due_at < now()),
           (select count(*)::int from public.incidents i join public.sites s on s.id = i.site_id
             where s.organization_id = o.id and i.occurred_at > now() - interval '30 days'),
           (select max(coalesce(n.submitted_at, n.created_at)) from public.inspections n join public.sites s on s.id = n.site_id
             where s.organization_id = o.id)
      from public.organizations o
     where public.mg_is_admin()
        or exists (select 1 from public.sites s where s.organization_id = o.id)
     order by 6 desc, 5 desc, o.name;
end;
$mg$;

-- Audit activity over the last p_days UTC days. SECURITY INVOKER: audit_log's own policies decide what is counted.
create or replace function public.mg_audit_activity(p_days integer default 14)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $mg$
  with w as (
    select (now() at time zone 'UTC')::date - (least(greatest(coalesce(p_days, 14), 1), 92) - 1) as first_day
  ), e as (
    select (a.created_at at time zone 'UTC')::date as day, a.action
      from public.audit_log a, w
     where a.created_at >= (w.first_day::timestamp at time zone 'UTC') and a.created_at <= now()
  )
  select jsonb_build_object(
    'total', (select count(*) from e),
    'days', (select jsonb_agg(jsonb_build_object('day', d::date,
                      'entries', (select count(*) from e where e.day = d::date)) order by d)
               from w, generate_series(w.first_day::timestamp, (now() at time zone 'UTC')::date::timestamp, interval '1 day') d),
    'actions', (select coalesce(jsonb_agg(jsonb_build_object('action', action, 'n', n) order by n desc, action), '[]'::jsonb)
                  from (select action, count(*) as n from e group by action order by n desc, action limit 6) t))
$mg$;
revoke all on function public.mg_audit_activity(integer) from public, anon;
grant execute on function public.mg_audit_activity(integer) to authenticated;

do $do$
begin
  if to_regtype('public.incident_state') is not null and to_regtype('public.incident_status') is null then
    alter type public.incident_state rename to incident_status;
  end if;
end
$do$;

notify pgrst, 'reload schema';

commit;

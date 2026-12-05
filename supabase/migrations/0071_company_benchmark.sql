-- ============================================================================
-- MINEGUARD LIBERIA — migration 0071: anonymous national benchmark for company analytics
--
-- WHY (company analytics audit, 2026-12-04)
--   A company can see its own incident figures but has nothing to compare them with. A comparison needs figures from
--   OTHER companies, which Row Level Security (rightly) never lets a company read. This adds one narrow, read-only
--   function that returns only anonymous medians, never a company, site, person or record.
--
-- WHAT
--   mg_company_benchmark(p_days integer default 90) -> jsonb
--     The caller must be an ACTIVE member of an APPROVED company. For the last p_days days (7 to 730) it returns, for the
--     caller's own company and as the MEDIAN across all approved companies that have at least one site:
--        incidents_per_site   incidents reported / number of sites
--        injured_per_site     people reported injured / number of sites
--        near_miss_share      near misses as a % of all incidents (companies with no incident are left out)
--     Privacy rules, enforced here and not in the app:
--        * nothing is returned unless at least 5 companies are in the comparison (otherwise {available:false});
--        * the near-miss median needs 5 companies with incidents of their own, else it is null;
--        * no ranking, no percentile, no company identifier, no cohort size is ever returned;
--        * figures are rounded to one decimal.
--     SECURITY DEFINER because it must read across companies; search_path is empty and every name is qualified.
--     Execute is revoked from public and anon.
--
-- Idempotent. One transaction. Rollback: supabase/maintenance/rollback_0071_company_benchmark.sql
-- ============================================================================

begin;

create or replace function public.mg_company_benchmark(p_days integer default 90)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $mg$
declare
  c_min constant integer := 5;
  v_days integer := least(greatest(coalesce(p_days, 90), 7), 730);
  v_from timestamptz := now() - make_interval(days => least(greatest(coalesce(p_days, 90), 7), 730));
  v_org uuid;
  v_cohort integer;
  v_with_incidents integer;
  y_sites bigint; y_incidents bigint; y_near bigint; y_injured bigint;
  m_incidents numeric; m_injured numeric; m_near numeric;
begin
  if auth.uid() is null then
    raise exception 'FORBIDDEN';
  end if;

  select m.organization_id into v_org
    from public.organization_members m
    join public.organizations o on o.id = m.organization_id
   where m.user_id = auth.uid() and m.status = 'active' and o.status = 'approved'
   limit 1;
  if v_org is null then
    raise exception 'FORBIDDEN';
  end if;

  with per_org as (
    select o.id as org_id,
           count(distinct s.id) as sites,
           count(i.id) as incidents,
           count(i.id) filter (where i.type = 'near_miss') as near_misses,
           coalesce(sum(greatest(i.injured, 0)), 0) as injured
      from public.organizations o
      join public.sites s on s.organization_id = o.id
      left join public.incidents i
             on i.site_id = s.id and i.occurred_at >= v_from and i.occurred_at <= now()
     where o.status = 'approved'
     group by o.id
  )
  select
    (select count(*) from per_org),
    (select count(*) from per_org where incidents > 0),
    (select sites from per_org where org_id = v_org),
    (select incidents from per_org where org_id = v_org),
    (select near_misses from per_org where org_id = v_org),
    (select injured from per_org where org_id = v_org),
    (select percentile_cont(0.5) within group (order by incidents::numeric / sites) from per_org),
    (select percentile_cont(0.5) within group (order by injured::numeric / sites) from per_org),
    (select percentile_cont(0.5) within group (order by 100.0 * near_misses / incidents) from per_org where incidents > 0)
    into v_cohort, v_with_incidents, y_sites, y_incidents, y_near, y_injured, m_incidents, m_injured, m_near;

  if y_sites is null or y_sites = 0 then
    return jsonb_build_object('available', false, 'reason', 'no_sites', 'period_days', v_days);
  end if;
  if v_cohort < c_min then
    return jsonb_build_object('available', false, 'reason', 'cohort_too_small', 'min_companies', c_min, 'period_days', v_days);
  end if;

  return jsonb_build_object(
    'available', true,
    'period_days', v_days,
    'min_companies', c_min,
    'you', jsonb_build_object(
      'incidents_per_site', round(y_incidents::numeric / y_sites, 1),
      'injured_per_site',   round(y_injured::numeric / y_sites, 1),
      'near_miss_share',    case when y_incidents > 0 then round(100.0 * y_near / y_incidents, 1) end),
    'national_median', jsonb_build_object(
      'incidents_per_site', round(m_incidents, 1),
      'injured_per_site',   round(m_injured, 1),
      'near_miss_share',    case when v_with_incidents >= c_min then round(m_near, 1) end));
end;
$mg$;

revoke execute on function public.mg_company_benchmark(integer) from public, anon;
grant execute on function public.mg_company_benchmark(integer) to authenticated;

commit;

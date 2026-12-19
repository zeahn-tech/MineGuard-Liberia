-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0114 — audit_log READ is now geographically scoped (database-enforced)
--
-- WHY (independent JSA audit, 18 Dec 2026): the only audit_log SELECT policy, "audit staff read" (0010), checked ONLY
-- mg_has_permission('audit.read'). Every admin, supervisor and inspector holds that permission, so a Bomi county inspector
-- could read the audit row — summary plus before/after snapshots in `details` — of a record at a Grand Cape Mount site, while
-- the record itself (the JSA, finding, incident ...) was correctly hidden by its own read policy. It affects EVERY audited
-- entity type, not only JSA. audit_log has no site_id / county_id column: ownership has to be traced through the audited entity.
--
-- WHAT THIS ADDS
--   * mg_audit_entry_in_scope(entity_type, entity_id, details) — SECURITY DEFINER, STABLE, default-DENY (the reference
--     decision; the policy runs the same logic split for speed, see PERFORMANCE below). It
--       1. keeps the existing gate: the caller must hold audit.read (so operators/company users, the Registrar and
--          role-less accounts stay excluded exactly as before);
--       2. platform administrators (mg_is_admin(): admin role / developer) keep their existing full read;
--       3. resolves the audited entity to its SITE (or, for community reports, its county/district) from the LIVE source row
--          and applies the SAME site matrix the entity's own read policy uses (mg_can_access_site / mg_can_access_site_row:
--          national, regional, county, district scope, and active site assignment);
--       4. if the source row no longer exists (deleted/unavailable) it falls back to the geography recorded in the audit
--          row's own server-written snapshot, and allows only if EVERY recorded geography is in the caller's scope; with
--          no recoverable geography the entry is DENIED (admins excepted, as above);
--       5. entities that have no geography (companies and their membership/invitation/import records, accounts, templates,
--          risk configuration, Ministry notices, public content, platform settings, exports) are readable by NATIONAL-scope
--          Ministry staff and administrators only;
--       6. any entity type it does not know is DENIED for non-administrators, so a newly audited table is invisible to
--          scoped staff until it is classified here (fail closed).
--   * "audit staff read" is recreated to call it. The policy surface stays exactly one row. details (before/after) is
--     protected by the same row decision: a caller who cannot read the row cannot read its snapshot.
--
-- BEHAVIOUR CHANGES TO REVIEW (not silent): non-national staff no longer read audit rows for company, membership,
-- invitation, account and other non-geographic entities, which they could read before. National staff and admins are unchanged.
-- Unchanged: the permission model (audit.read), audit_log writes, mg_company_activity (own authorisation), the Registrar and
-- company exclusion. mg_audit_activity is SECURITY INVOKER, so its counts are now scoped by the same policy.
--
-- PERFORMANCE: the policy must not redo the caller checks for every row. The caller's mode (none / all / national / scoped)
-- is computed ONCE per statement through an uncorrelated sub-select (an InitPlan); administrators then pay nothing per row,
-- and non-geographic entity types are decided in plain SQL. Only geographic rows of scoped/national staff call the resolver,
-- which uses static SQL (cached plan) instead of dynamic EXECUTE. Site-owned rows are decided by membership in the caller's
-- visible-site set, computed once per statement (mg_audit_visible_sites), so the per-site access check is not repeated per row.
--
-- Additive (new functions, one policy, one policy replaced). Idempotent. Not applied by the PR.
-- Rollback: supabase/maintenance/rollback_0114_audit_log_geographic_scope.sql
-- ===========================================================================
begin;

-- The caller's audit mode, evaluated once per statement by the policy: 'none' (no audit.read, or not signed in),
-- 'all' (platform administrator / developer, as before), 'national' (national-scope supervisor/inspector), 'scoped' (any other
-- holder of audit.read: regional, county, district, or site-assigned).
create or replace function public.mg_audit_caller_mode()
returns text
language sql
stable
security definer set search_path = public
as $mg$
  select case
           when auth.uid() is null or not public.mg_has_permission('audit.read') then 'none'
           when public.mg_is_admin() then 'all'
           when exists (select 1 from public.mg_profile() p
                         where p.role in ('supervisor', 'inspector') and p.scope = 'national') then 'national'
           else 'scoped'
         end
$mg$;

-- Entity types with no geography: readable by national Ministry staff and administrators only.
create or replace function public.mg_audit_is_nongeographic(p_entity_type text)
returns boolean
language sql
immutable
as $mg$
  select p_entity_type in (
    'organizations', 'organization', 'organization_members', 'organization_member_blocks', 'organization_imports',
    'profiles', 'platform_developers', 'inspection_templates', 'risk_config_versions', 'ministry_notices',
    'public_content', 'public_feedback', 'admin_boundaries', 'platform_settings', 'export_schedule', 'report')
$mg$;

-- Geographic resolution only (no caller gates: the policy and mg_audit_entry_in_scope apply them first). Default-deny.
create or replace function public.mg_audit_geo_in_scope(p_entity_type text, p_entity_id text, p_details jsonb)
returns boolean
language plpgsql
stable
security definer set search_path = public
as $mg$
declare
  v_uuid_re  constant text := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_id       uuid;
  v_site     uuid;
  v_county   text;
  v_district text;
  v_found    boolean := false;
  v_snap     jsonb;
  v_sid      uuid;
  v_any      boolean := false;
begin
  if p_entity_type is null or p_entity_type not in (
       'sites', 'corrective_actions', 'environmental_observations', 'evidence', 'findings', 'incidents',
       'inspection_assignments', 'inspections', 'job_safety_analyses', 'emergency_alerts', 'site_assignments',
       'site_boundaries', 'emergency_contacts', 'organization_invitations', 'site_registration_requests',
       'emergency_alert_acks', 'emergency_alert_deliveries', 'emergency_alert_revisions', 'emergency_alert_views',
       'community_reports') then
    return false;                                     -- unknown entity type: fail closed
  end if;

  if p_entity_id ~* v_uuid_re then
    v_id := p_entity_id::uuid;
    -- the audited entity's LIVE source row (one static statement: cached plan, one-time filters skip the other branches)
    select x.site_id, x.county, x.district, true into v_site, v_county, v_district, v_found
      from (
        select s.id as site_id, null::text as county, null::text as district from public.sites s
         where p_entity_type = 'sites' and s.id = v_id
        union all select t.site_id, null, null from public.corrective_actions t where p_entity_type = 'corrective_actions' and t.id = v_id
        union all select t.site_id, null, null from public.environmental_observations t where p_entity_type = 'environmental_observations' and t.id = v_id
        union all select t.site_id, null, null from public.evidence t where p_entity_type = 'evidence' and t.id = v_id
        union all select t.site_id, null, null from public.findings t where p_entity_type = 'findings' and t.id = v_id
        union all select t.site_id, null, null from public.incidents t where p_entity_type = 'incidents' and t.id = v_id
        union all select t.site_id, null, null from public.inspection_assignments t where p_entity_type = 'inspection_assignments' and t.id = v_id
        union all select t.site_id, null, null from public.inspections t where p_entity_type = 'inspections' and t.id = v_id
        union all select t.site_id, null, null from public.job_safety_analyses t where p_entity_type = 'job_safety_analyses' and t.id = v_id
        union all select t.site_id, null, null from public.emergency_alerts t where p_entity_type = 'emergency_alerts' and t.id = v_id
        union all select t.site_id, null, null from public.site_assignments t where p_entity_type = 'site_assignments' and t.id = v_id
        union all select t.site_id, null, null from public.site_boundaries t where p_entity_type = 'site_boundaries' and t.id = v_id
        union all select t.site_id, null, null from public.emergency_contacts t where p_entity_type = 'emergency_contacts' and t.id = v_id
        union all select t.site_id, null, null from public.organization_invitations t where p_entity_type = 'organization_invitations' and t.id = v_id
        union all select t.site_id, t.county, t.district from public.site_registration_requests t where p_entity_type = 'site_registration_requests' and t.id = v_id
        union all select a.site_id, null, null from public.emergency_alert_acks c join public.emergency_alerts a on a.id = c.alert_id
         where p_entity_type = 'emergency_alert_acks' and c.id = v_id
        union all select a.site_id, null, null from public.emergency_alert_deliveries c join public.emergency_alerts a on a.id = c.alert_id
         where p_entity_type = 'emergency_alert_deliveries' and c.id = v_id
        union all select a.site_id, null, null from public.emergency_alert_revisions c join public.emergency_alerts a on a.id = c.alert_id
         where p_entity_type = 'emergency_alert_revisions' and c.id = v_id
        union all select a.site_id, null, null from public.emergency_alert_views c join public.emergency_alerts a on a.id = c.alert_id
         where p_entity_type = 'emergency_alert_views' and c.id = v_id
        union all select null, r.county, r.district from public.community_reports r where p_entity_type = 'community_reports' and r.id = v_id
      ) x
     limit 1;
  end if;

  if v_found then
    if v_site is not null then
      return public.mg_can_access_site(v_site);       -- same matrix as the entity's own read policy
    end if;
    if v_county is not null then                      -- community report, or a site-less registration request
      return public.mg_can_access_site_row(null, v_county, v_district, null, null);
    end if;
    -- live row with no geography (a company-level contact or invitation): national staff only
    return public.mg_audit_caller_mode() = 'national';
  end if;

  -- source row deleted/unavailable: use the geography recorded in the audit row's own snapshot; every recorded
  -- geography must be in scope, and at least one must exist.
  foreach v_snap in array array[
      case when jsonb_typeof(p_details -> 'after')  = 'object' then p_details -> 'after'  else '{}'::jsonb end,
      case when jsonb_typeof(p_details -> 'before') = 'object' then p_details -> 'before' else '{}'::jsonb end]
  loop
    v_sid := case when (v_snap ->> 'site_id') ~* v_uuid_re then (v_snap ->> 'site_id')::uuid end;
    if v_sid is not null then
      v_any := true;
      if not public.mg_can_access_site(v_sid) then return false; end if;
    elsif nullif(btrim(coalesce(v_snap ->> 'county', '')), '') is not null then
      v_any := true;
      if not public.mg_can_access_site_row(null, v_snap ->> 'county', v_snap ->> 'district', null, null) then
        return false;
      end if;
    end if;
  end loop;
  return v_any;
end;
$mg$;

-- Fast path. The site an audited entity belongs to, from its LIVE source row (null when it has no site, is not found, or
-- is not a site-owned type: the caller then falls back to mg_audit_geo_in_scope). Static SQL, cached plan.
create or replace function public.mg_audit_row_site(p_entity_type text, p_entity_id text)
returns uuid
language plpgsql
stable
security definer set search_path = public
as $mg$
declare
  v_id   uuid;
  v_site uuid;
begin
  if p_entity_id is null or p_entity_id !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return null;
  end if;
  v_id := p_entity_id::uuid;
  select x.site_id into v_site
    from (
      select s.id as site_id from public.sites s where p_entity_type = 'sites' and s.id = v_id
      union all select t.site_id from public.corrective_actions t where p_entity_type = 'corrective_actions' and t.id = v_id
      union all select t.site_id from public.environmental_observations t where p_entity_type = 'environmental_observations' and t.id = v_id
      union all select t.site_id from public.evidence t where p_entity_type = 'evidence' and t.id = v_id
      union all select t.site_id from public.findings t where p_entity_type = 'findings' and t.id = v_id
      union all select t.site_id from public.incidents t where p_entity_type = 'incidents' and t.id = v_id
      union all select t.site_id from public.inspection_assignments t where p_entity_type = 'inspection_assignments' and t.id = v_id
      union all select t.site_id from public.inspections t where p_entity_type = 'inspections' and t.id = v_id
      union all select t.site_id from public.job_safety_analyses t where p_entity_type = 'job_safety_analyses' and t.id = v_id
      union all select t.site_id from public.emergency_alerts t where p_entity_type = 'emergency_alerts' and t.id = v_id
      union all select t.site_id from public.site_assignments t where p_entity_type = 'site_assignments' and t.id = v_id
      union all select t.site_id from public.site_boundaries t where p_entity_type = 'site_boundaries' and t.id = v_id
      union all select t.site_id from public.emergency_contacts t where p_entity_type = 'emergency_contacts' and t.id = v_id
      union all select t.site_id from public.organization_invitations t where p_entity_type = 'organization_invitations' and t.id = v_id
      union all select t.site_id from public.site_registration_requests t where p_entity_type = 'site_registration_requests' and t.id = v_id
      union all select a.site_id from public.emergency_alert_acks c join public.emergency_alerts a on a.id = c.alert_id
       where p_entity_type = 'emergency_alert_acks' and c.id = v_id
      union all select a.site_id from public.emergency_alert_deliveries c join public.emergency_alerts a on a.id = c.alert_id
       where p_entity_type = 'emergency_alert_deliveries' and c.id = v_id
      union all select a.site_id from public.emergency_alert_revisions c join public.emergency_alerts a on a.id = c.alert_id
       where p_entity_type = 'emergency_alert_revisions' and c.id = v_id
      union all select a.site_id from public.emergency_alert_views c join public.emergency_alerts a on a.id = c.alert_id
       where p_entity_type = 'emergency_alert_views' and c.id = v_id
    ) x
   limit 1;
  return v_site;
end;
$mg$;

-- Every site the CALLER can access, by the very same check the entity read policies use (mg_can_access_site). The policy
-- evaluates it once per statement; its cost grows with the number of sites, not with the number of audit rows.
create or replace function public.mg_audit_visible_sites()
returns uuid[]
language sql
stable
security definer set search_path = public
as $mg$
  select coalesce(array_agg(s.id), '{}'::uuid[]) from public.sites s where public.mg_can_access_site(s.id)
$mg$;

-- The complete decision for one audit entry (gates + classification + resolution). The policy below performs the same steps,
-- with the caller mode hoisted out of the per-row work.
create or replace function public.mg_audit_entry_in_scope(p_entity_type text, p_entity_id text, p_details jsonb)
returns boolean
language sql
stable
security definer set search_path = public
as $mg$
  select case public.mg_audit_caller_mode()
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

revoke all on function public.mg_audit_caller_mode() from public, anon;
revoke all on function public.mg_audit_is_nongeographic(text) from public, anon;
revoke all on function public.mg_audit_geo_in_scope(text, text, jsonb) from public, anon;
revoke all on function public.mg_audit_row_site(text, text) from public, anon;
revoke all on function public.mg_audit_visible_sites() from public, anon;
revoke all on function public.mg_audit_entry_in_scope(text, text, jsonb) from public, anon;
grant execute on function public.mg_audit_caller_mode() to authenticated;
grant execute on function public.mg_audit_is_nongeographic(text) to authenticated;
grant execute on function public.mg_audit_geo_in_scope(text, text, jsonb) to authenticated;
grant execute on function public.mg_audit_row_site(text, text) to authenticated;
grant execute on function public.mg_audit_visible_sites() to authenticated;
grant execute on function public.mg_audit_entry_in_scope(text, text, jsonb) to authenticated;

-- The mode sub-select is uncorrelated, so Postgres evaluates it once per statement (InitPlan), not per row.
drop policy if exists "audit staff read" on public.audit_log;
create policy "audit staff read" on public.audit_log
  for select using (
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
  );

commit;

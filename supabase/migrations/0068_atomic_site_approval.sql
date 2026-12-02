-- ============================================================================
-- MINEGUARD LIBERIA — migration 0068: atomic site-request approval, duplicate-site guard, request position check
--
-- WHY (audit of company registration / site registration / site-request approval, 2026-12-02)
--   1. Approving a request was TWO browser calls: insert the site, then link it with mg_decide_site_request. If the second call
--      failed, or two administrators approved at once, a site existed while the request stayed pending, and the on-screen advice
--      ("try Approve once more") created a SECOND site. Sites are never deleted, so the duplicate stayed.
--   2. The company's request form accepted any coordinates within +-90/+-180, but approval requires a position inside Liberia, so
--      such a request could never be approved (only declined).
--   3. The approval looked the company up by NAME, not by id, and the Ministry could not correct anything before approving.
--   4. Nothing stopped two sites with the same name for the same company in the same county.
--
-- WHAT
--   A. mg_approve_site_request(p_id, p_edits, p_note): ONE transaction. Locks the request, requires it to be pending and the company
--      still approved, applies the Ministry's optional edits (name, county, district, community, mineral_type, latitude, longitude,
--      geo_source, notes), validates them (official county, position inside Liberia, lengths), creates the site for the request's
--      company ID (never by name), links the request, records the decision and tells the company administrators. Any failure
--      rolls back everything: no orphan site, no half-approved request. The code is still allocated by the 0065 trigger.
--      Requires the same permission as registering a site (sites.insert, admin only).
--   B. Duplicate guard: one company cannot have two sites with the same name (case, spaces and punctuation ignored) in the same
--      county. Friendly DUPLICATE_SITE error from a trigger (runs after the company is resolved and the county is canonical) and a
--      unique index as the race-safe arbiter. Applies to direct registration AND to approval. Only checked on insert and when
--      name, county or company change, so legacy rows are never blocked from unrelated edits. If legacy data already collides the
--      index is skipped with a WARNING (the trigger still blocks new duplicates).
--   C. mg_request_site: a requested position must be inside Liberia, a request for a site the company already has is refused, and
--      "the same pending request" is judged by name AND county with the same normalisation as the duplicate guard (body of 0065
--      plus the three changes marked NEW).
--
-- NOT CHANGED: mg_decide_site_request stays exactly as in 0037 (it still serves declining, and the previous app version during the
-- deploy window). Site codes, licence rules, grace period, notifications kinds and every table are untouched; no data is rewritten.
--
-- Idempotent. One transaction. Rollback: supabase/maintenance/rollback_0068_atomic_site_approval.sql
-- ============================================================================

begin;

-- B. duplicate-site guard -----------------------------------------------------------------------------------------------
do $mg$
begin
  if exists (
    select 1 from public.sites
     where organization_id is not null
     group by organization_id,
              lower(regexp_replace(coalesce(name, ''), '[^[:alnum:]]', '', 'g')),
              lower(regexp_replace(coalesce(county, ''), '[^A-Za-z]', '', 'g'))
    having count(*) > 1
  ) then
    raise warning 'sites_company_name_county_uq NOT created: existing sites of one company share a normalised name and county. Resolve them and re-run this migration; new duplicates are still blocked by the trigger.';
  else
    create unique index if not exists sites_company_name_county_uq
      on public.sites (
        organization_id,
        (lower(regexp_replace(coalesce(name, ''), '[^[:alnum:]]', '', 'g'))),
        (lower(regexp_replace(coalesce(county, ''), '[^A-Za-z]', '', 'g')))
      )
      where organization_id is not null;
  end if;
end
$mg$;

-- friendly error. Named so that it sorts AFTER sites_org (which binds the company) and sites_code_guard (which canonicalises
-- the county): triggers of one event fire in name order.
create or replace function public.mg_sites_duplicate_guard()
returns trigger
language plpgsql
security definer set search_path = public
as $mg$
declare
  v_code text;
  v_nn   text := lower(regexp_replace(coalesce(new.name, ''), '[^[:alnum:]]', '', 'g'));
  v_ck   text := lower(regexp_replace(coalesce(new.county, ''), '[^A-Za-z]', '', 'g'));
begin
  if new.organization_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE'
     and new.organization_id is not distinct from old.organization_id
     and v_nn = lower(regexp_replace(coalesce(old.name, ''), '[^[:alnum:]]', '', 'g'))
     and v_ck = lower(regexp_replace(coalesce(old.county, ''), '[^A-Za-z]', '', 'g')) then
    return new;   -- nothing identity-related changed: never block an unrelated edit of a legacy row
  end if;
  select s.code into v_code
    from public.sites s
   where s.id <> new.id
     and s.organization_id = new.organization_id
     and lower(regexp_replace(coalesce(s.name, ''), '[^[:alnum:]]', '', 'g')) = v_nn
     and lower(regexp_replace(coalesce(s.county, ''), '[^A-Za-z]', '', 'g')) = v_ck
   limit 1;
  if v_code is not null then
    raise exception 'DUPLICATE_SITE: this company already has a site named "%" in % (site code %). Open that site instead of registering it again.',
      btrim(new.name), new.county, v_code
      using errcode = '23505';
  end if;
  return new;
end;
$mg$;

drop trigger if exists sites_org_duplicate_guard on public.sites;
create trigger sites_org_duplicate_guard before insert or update of name, county, organization_id on public.sites
  for each row execute function public.mg_sites_duplicate_guard();

-- C. company site requests: position inside Liberia + no request for a site the company already has -----------------------
create or replace function public.mg_request_site(
  p_org uuid, p_name text, p_county text, p_district text, p_community text,
  p_mineral text, p_lat double precision, p_lng double precision, p_notes text)
returns uuid
language plpgsql security definer set search_path = public
as $mg$
declare
  v_name text := btrim(coalesce(p_name, ''));
  v_county text;
  v_id uuid;
  v_org public.organizations;
  v_bad_setting boolean;
  v_code text;
  r record;
begin
  if auth.uid() is null
     or not exists (select 1 from public.organization_members m
                     where m.user_id = auth.uid() and m.organization_id = p_org
                       and m.org_role = 'company_admin' and m.status = 'active') then
    raise exception 'FORBIDDEN: only a company administrator can request a site';
  end if;
  select * into v_org from public.organizations where id = p_org;
  if not found or v_org.status <> 'approved' then raise exception 'ORG_NOT_APPROVED'; end if;
  if v_org.licence_number is null and not coalesce(public.mg_licence_grace_until() >= current_date, false) then
    v_bad_setting := exists (select 1 from public.platform_settings
                              where key = 'licence_grace_until_for_site_requests'
                                and nullif(btrim(coalesce(value, '')), '') is not null
                                and public.mg_licence_grace_until() is null);
    raise exception 'LICENCE_REQUIRED: the Ministry has not recorded a licence number for this company yet. Ask the Ministry registrar to add it before requesting new sites%',
      case when v_bad_setting then ' (the grace-period setting holds an unusable date and is treated as off: tell the administrator)' else '' end;
  end if;
  if char_length(v_name) < 2 or char_length(v_name) > 120 then
    raise exception 'INVALID_NAME: site name must be 2 to 120 characters';
  end if;
  v_county := public.mg_county_canonical(p_county);
  if (p_lat is null) <> (p_lng is null) or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'INVALID_POSITION: give both latitude and longitude, within range';
  end if;
  -- NEW: the position must be inside Liberia (the same box the site form, the API and the map use), so an approvable request
  -- can always be registered. Liberia is west of the prime meridian: its longitudes are negative.
  if p_lat is not null and not (p_lat between 4.3 and 8.6 and p_lng between -11.6 and -7.3) then
    raise exception 'INVALID_POSITION: the position is outside Liberia (latitude 4.3 to 8.6, longitude -11.6 to -7.3; west is negative)';
  end if;
  -- NEW: a request for a site this company already has is pointless (the Ministry could not register it)
  select s.code into v_code from public.sites s
   where s.organization_id = p_org
     and lower(regexp_replace(coalesce(s.name, ''), '[^[:alnum:]]', '', 'g')) = lower(regexp_replace(v_name, '[^[:alnum:]]', '', 'g'))
     and lower(regexp_replace(coalesce(s.county, ''), '[^A-Za-z]', '', 'g')) = lower(regexp_replace(v_county, '[^A-Za-z]', '', 'g'))
   limit 1;
  if v_code is not null then
    raise exception 'DUPLICATE_SITE: your company already has a site named "%" in % (site code %).', v_name, v_county, v_code
      using errcode = '23505';
  end if;

  -- retry-safe: the same pending request is returned, never duplicated. NEW: "same" now means the same name (case, spaces and
  -- punctuation ignored) in the same county, exactly the rule the duplicate-site guard applies; before, only the lower-cased name
  -- was compared, so "Bomi  North Pit" created a second pending request and the same name in another county was merged.
  select id into v_id from public.site_registration_requests
   where organization_id = p_org and status = 'pending'
     and lower(regexp_replace(coalesce(name, ''), '[^[:alnum:]]', '', 'g')) = lower(regexp_replace(v_name, '[^[:alnum:]]', '', 'g'))
     and lower(regexp_replace(coalesce(county, ''), '[^A-Za-z]', '', 'g')) = lower(regexp_replace(v_county, '[^A-Za-z]', '', 'g'))
   limit 1;
  if found then return v_id; end if;
  if (select count(*) from public.site_registration_requests
       where organization_id = p_org and status = 'pending') >= 20 then
    raise exception 'TOO_MANY_PENDING: wait for the Ministry to review the open requests';
  end if;

  insert into public.site_registration_requests
    (organization_id, requested_by, name, county, district, community, mineral_type, latitude, longitude, notes)
  values (p_org, auth.uid(), v_name, v_county,
          nullif(btrim(coalesce(p_district, '')), ''), nullif(btrim(coalesce(p_community, '')), ''),
          nullif(btrim(coalesce(p_mineral, '')), ''), p_lat, p_lng, nullif(btrim(coalesce(p_notes, '')), ''))
  returning id into v_id;

  for r in select id from public.profiles where role = 'admin' and deleted_at is null loop
    perform public.mg_notify(r.id, 'sreq:' || v_id, 'org_site_request', 'info',
      'New site registration request', v_org.name || ' asked to register a site. Review it in Site requests.',
      '/portal/site-requests');
  end loop;
  return v_id;
end;
$mg$;

-- A. atomic approval ---------------------------------------------------------------------------------------------------------
-- p_edits: optional JSON object. Only the keys present are changed; an optional field set to "" or null is cleared.
--   keys: name, county, district, community, mineral_type, latitude, longitude, geo_source, notes
-- Returns the new site's id. Raises (and therefore changes NOTHING) on any problem.
create or replace function public.mg_approve_site_request(
  p_id uuid, p_edits jsonb default '{}'::jsonb, p_note text default null)
returns uuid
language plpgsql security definer set search_path = public
as $mg$
declare
  q          public.site_registration_requests;
  v_org      public.organizations;
  e          jsonb := coalesce(p_edits, '{}'::jsonb);
  v_name     text;
  v_county   text;
  v_district text;
  v_comm     text;
  v_mineral  text;
  v_lat      double precision;
  v_lng      double precision;
  v_src      text;
  v_notes    text;
  v_note     text := nullif(btrim(coalesce(p_note, '')), '');
  v_changed  text[] := '{}';
  v_site     uuid;
  v_code     text;
  r          record;
begin
  if auth.uid() is null or not public.mg_has_permission('sites.insert') then
    raise exception 'FORBIDDEN: site registration authority required';
  end if;
  if jsonb_typeof(e) <> 'object' then
    raise exception 'INVALID_EDITS: the changes must be an object';
  end if;

  select * into q from public.site_registration_requests where id = p_id for update;
  if not found then raise exception 'NOT_FOUND: request'; end if;
  if q.status <> 'pending' then raise exception 'REQUEST_NOT_PENDING: this request has already been decided'; end if;

  select * into v_org from public.organizations where id = q.organization_id;
  if not found or v_org.status <> 'approved' then
    raise exception 'COMPANY_NOT_APPROVED: sites can only be registered for an approved company';
  end if;

  -- the Ministry's edits (or the request as submitted)
  v_name := btrim(coalesce(case when e ? 'name' then e->>'name' else q.name end, ''));
  if char_length(v_name) < 2 or char_length(v_name) > 120 then
    raise exception 'INVALID_NAME: site name must be 2 to 120 characters';
  end if;
  v_county := public.mg_county_canonical(case when e ? 'county' then e->>'county' else q.county end);   -- raises INVALID_COUNTY
  v_district := case when e ? 'district' then nullif(btrim(coalesce(e->>'district', '')), '') else q.district end;
  v_comm     := case when e ? 'community' then nullif(btrim(coalesce(e->>'community', '')), '') else q.community end;
  v_mineral  := case when e ? 'mineral_type' then nullif(btrim(coalesce(e->>'mineral_type', '')), '') else q.mineral_type end;
  v_notes    := case when e ? 'notes' then nullif(btrim(coalesce(e->>'notes', '')), '') else q.notes end;
  if char_length(coalesce(v_district, '')) > 120 or char_length(coalesce(v_comm, '')) > 120 then
    raise exception 'INVALID_TEXT: district and community are at most 120 characters';
  end if;
  if char_length(coalesce(v_mineral, '')) > 80 then
    raise exception 'INVALID_TEXT: mineral type is at most 80 characters';
  end if;
  if char_length(coalesce(v_notes, '')) > 1000 then
    raise exception 'INVALID_TEXT: notes are at most 1000 characters';
  end if;
  if char_length(coalesce(v_note, '')) > 500 then
    raise exception 'INVALID_NOTE: the decision note is at most 500 characters';
  end if;

  begin
    v_lat := case when e ? 'latitude'  then nullif(btrim(coalesce(e->>'latitude', '')), '')::double precision  else q.latitude  end;
    v_lng := case when e ? 'longitude' then nullif(btrim(coalesce(e->>'longitude', '')), '')::double precision else q.longitude end;
  exception when others then
    raise exception 'INVALID_POSITION: latitude and longitude must be numbers';
  end;
  if (v_lat is null) <> (v_lng is null) then
    raise exception 'INVALID_POSITION: give both latitude and longitude, or neither';
  end if;
  if v_lat is not null and not (v_lat between 4.3 and 8.6 and v_lng between -11.6 and -7.3) then
    raise exception 'INVALID_POSITION: the position is outside Liberia (latitude 4.3 to 8.6, longitude -11.6 to -7.3; west is negative)';
  end if;
  v_src := coalesce(nullif(btrim(coalesce(e->>'geo_source', '')), ''), 'manual_entry');
  if v_src not in ('device_gps', 'map_pick', 'manual_entry') then
    raise exception 'INVALID_SOURCE: position source must be device_gps, map_pick or manual_entry';
  end if;

  -- which fields did the Ministry change? (kept in the decision note so the company and the audit trail can see it)
  if v_name is distinct from q.name then v_changed := array_append(v_changed, 'name'::text); end if;
  if v_county is distinct from q.county then v_changed := array_append(v_changed, 'county'::text); end if;
  if v_district is distinct from q.district then v_changed := array_append(v_changed, 'district'::text); end if;
  if v_comm is distinct from q.community then v_changed := array_append(v_changed, 'community'::text); end if;
  if v_mineral is distinct from q.mineral_type then v_changed := array_append(v_changed, 'mineral type'::text); end if;
  if v_lat is distinct from q.latitude or v_lng is distinct from q.longitude then v_changed := array_append(v_changed, 'position'::text); end if;
  if v_notes is distinct from q.notes then v_changed := array_append(v_changed, 'notes'::text); end if;

  -- the site: for the request's company ID (never by name). Code, canonical county, company-approved and duplicate checks run in
  -- the sites triggers (0033, 0065, this file).
  insert into public.sites
    (name, operator_name, organization_id, county, district, community, mineral_type, latitude, longitude,
     geo_source, geo_accuracy_m, notes, status, created_by)
  values
    (v_name, v_org.name, q.organization_id, v_county, v_district, v_comm, v_mineral, v_lat, v_lng,
     case when v_lat is not null then v_src end, null, v_notes, 'pending_verification', auth.uid())
  returning id, code into v_site, v_code;

  update public.site_registration_requests
     set status = 'approved', decided_by = auth.uid(), decided_at = now(),
         decision_note = coalesce(v_note,
           case when cardinality(v_changed) > 0 then 'Approved with changes by the Ministry: ' || array_to_string(v_changed, ', ') || '.' end),
         site_id = v_site
   where id = p_id;

  for r in select m.user_id from public.organization_members m
            where m.organization_id = q.organization_id and m.org_role = 'company_admin' and m.status = 'active' loop
    perform public.mg_notify(r.user_id, 'sdec:' || p_id, 'org_site_request', 'info',
      'Site request approved',
      '"' || v_name || '" was registered for ' || v_org.name || ' (site code ' || v_code || ').'
        || case when cardinality(v_changed) > 0 then ' The Ministry adjusted: ' || array_to_string(v_changed, ', ') || '.' else '' end,
      '/operate/site-requests');
  end loop;

  return v_site;
end;
$mg$;

-- grants ------------------------------------------------------------------------------------------------------------------------
do $mg$
declare f text;
begin
  revoke all on function public.mg_sites_duplicate_guard() from public, anon, authenticated;
  foreach f in array array[
    'mg_approve_site_request(uuid, jsonb, text)',
    'mg_request_site(uuid, text, text, text, text, text, double precision, double precision, text)'
  ] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end
$mg$;

commit;

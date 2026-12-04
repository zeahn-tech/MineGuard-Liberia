-- ============================================================================
-- MINEGUARD LIBERIA — migration 0070: the site's position must agree with its county
--
-- WHY (audit of the National map, 2026-12-03)
--   A site's county is a dropdown and its position is a separate pair of numbers; the only check was "somewhere inside Liberia".
--   A company administrator in Monrovia could register a Nimba site with the device GPS (Monrovia) and it was accepted and drawn
--   in Montserrado.
--
-- WHAT
--   A. mg_geo_ring_contains / mg_geo_contains / mg_geo_edge_km: point-in-polygon and distance-to-edge on the stored GeoJSON
--      (no PostGIS, as in 0015). Polygon and MultiPolygon, holes respected.
--   B. mg_county_position_check(county, lat, lng, tolerance_km = 5) -> jsonb {status, actual_county, distance_km}
--        match    the point is inside the chosen county
--        near     outside it but within the tolerance of its border (coasts, simplified borders)
--        mismatch outside it by more than the tolerance (actual_county = the county that does contain it, or null)
--        unknown  no position, or no boundary for that county has been loaded (never blocks)
--      It reads admin_boundaries (level county), so it is only as good as the loaded boundary dataset.
--   C. sites and site_registration_requests get position_check / position_county, filled by a trigger whenever county, latitude
--      or longitude is written. Informational: the map and the review screens show it; it never blocks a direct write.
--   D. mg_approve_site_request (0069 body + one block): a 'mismatch' is refused with COUNTY_POSITION_MISMATCH unless the Ministry
--      sends accept_county_mismatch = true in p_edits.
--   E. mg_recheck_site_positions(): geo.write holders re-run the check for existing rows (after loading boundaries, or fixing data).
--
-- Idempotent. One transaction. Rollback: supabase/maintenance/rollback_0070_county_position_check.sql
-- ============================================================================

begin;

alter table public.sites
  add column if not exists position_check  text check (position_check in ('match', 'near', 'mismatch', 'unknown')),
  add column if not exists position_county text;
alter table public.site_registration_requests
  add column if not exists position_check  text check (position_check in ('match', 'near', 'mismatch', 'unknown')),
  add column if not exists position_county text;

-- A. geometry helpers ----------------------------------------------------------------------------------------------------------
create or replace function public.mg_geo_ring_contains(p_lat double precision, p_lng double precision, p_ring jsonb)
returns boolean
language plpgsql immutable
as $mg$
declare
  n int := coalesce(jsonb_array_length(p_ring), 0);
  i int; j int;
  inside boolean := false;
  xi double precision; yi double precision; xj double precision; yj double precision;
begin
  if n < 4 then return false; end if;
  j := n - 1;
  for i in 0 .. n - 1 loop
    xi := (p_ring -> i ->> 0)::double precision; yi := (p_ring -> i ->> 1)::double precision;
    xj := (p_ring -> j ->> 0)::double precision; yj := (p_ring -> j ->> 1)::double precision;
    if ((yi > p_lat) <> (yj > p_lat)) and (p_lng < (xj - xi) * (p_lat - yi) / (yj - yi) + xi) then
      inside := not inside;
    end if;
    j := i;
  end loop;
  return inside;
end;
$mg$;

create or replace function public.mg_geo_contains(p_lat double precision, p_lng double precision, p_geom jsonb)
returns boolean
language plpgsql immutable
as $mg$
declare
  polys jsonb;
  poly jsonb;
  k int;
begin
  if p_geom is null then return false; end if;
  polys := case p_geom ->> 'type'
             when 'Polygon' then jsonb_build_array(p_geom -> 'coordinates')
             when 'MultiPolygon' then p_geom -> 'coordinates'
             else '[]'::jsonb end;
  for poly in select value from jsonb_array_elements(polys) loop
    if public.mg_geo_ring_contains(p_lat, p_lng, poly -> 0) then
      k := 1;
      while k < jsonb_array_length(poly) loop
        if public.mg_geo_ring_contains(p_lat, p_lng, poly -> k) then k := -1; exit; end if;
        k := k + 1;
      end loop;
      if k <> -1 then return true; end if;
    end if;
  end loop;
  return false;
end;
$mg$;

-- distance (km, flat-earth approximation: fine at county scale) from a point to the nearest edge of a polygon's outer rings
create or replace function public.mg_geo_edge_km(p_lat double precision, p_lng double precision, p_geom jsonb)
returns double precision
language plpgsql immutable
as $mg$
declare
  polys jsonb;
  poly jsonb;
  ring jsonb;
  n int; i int;
  kx double precision := cos(radians(p_lat)) * 111.32;
  ky double precision := 110.57;
  ax double precision; ay double precision; bx double precision; b_y double precision;
  dx double precision; dy double precision; t double precision; d double precision;
  best double precision := null;
begin
  if p_geom is null then return null; end if;
  polys := case p_geom ->> 'type'
             when 'Polygon' then jsonb_build_array(p_geom -> 'coordinates')
             when 'MultiPolygon' then p_geom -> 'coordinates'
             else '[]'::jsonb end;
  for poly in select value from jsonb_array_elements(polys) loop
    ring := poly -> 0;
    n := coalesce(jsonb_array_length(ring), 0);
    for i in 0 .. n - 2 loop
      ax := ((ring -> i ->> 0)::double precision - p_lng) * kx;       ay := ((ring -> i ->> 1)::double precision - p_lat) * ky;
      bx := ((ring -> (i + 1) ->> 0)::double precision - p_lng) * kx; b_y := ((ring -> (i + 1) ->> 1)::double precision - p_lat) * ky;
      dx := bx - ax; dy := b_y - ay;
      if dx = 0 and dy = 0 then t := 0;
      else t := greatest(0, least(1, (-(ax * dx + ay * dy)) / (dx * dx + dy * dy))); end if;
      d := sqrt((ax + t * dx) ^ 2 + (ay + t * dy) ^ 2);
      if best is null or d < best then best := d; end if;
    end loop;
  end loop;
  return best;
end;
$mg$;

-- B. the check -----------------------------------------------------------------------------------------------------------------
create or replace function public.mg_county_position_check(
  p_county text, p_lat double precision, p_lng double precision, p_tol_km double precision default 5)
returns jsonb
language plpgsql stable
security definer set search_path = public
as $mg$
declare
  v_key    text := lower(regexp_replace(coalesce(p_county, ''), '[^A-Za-z]', '', 'g'));
  b        record;
  v_have   boolean := false;
  v_actual text := null;
  v_dist   double precision := null;
  d        double precision;
begin
  if p_lat is null or p_lng is null or v_key = '' then
    return jsonb_build_object('status', 'unknown', 'actual_county', null, 'distance_km', null);
  end if;
  -- inside the chosen county?
  for b in select name, geometry_geojson from public.admin_boundaries
            where level = 'county' and lower(regexp_replace(coalesce(name, ''), '[^A-Za-z]', '', 'g')) = v_key loop
    v_have := true;
    if public.mg_geo_contains(p_lat, p_lng, b.geometry_geojson) then
      return jsonb_build_object('status', 'match', 'actual_county', b.name, 'distance_km', 0);
    end if;
    d := public.mg_geo_edge_km(p_lat, p_lng, b.geometry_geojson);
    if d is not null and (v_dist is null or d < v_dist) then v_dist := d; end if;
  end loop;
  if not v_have then
    return jsonb_build_object('status', 'unknown', 'actual_county', null, 'distance_km', null);
  end if;
  -- which county does hold it?
  for b in select name, geometry_geojson from public.admin_boundaries where level = 'county' loop
    if public.mg_geo_contains(p_lat, p_lng, b.geometry_geojson) then v_actual := b.name; exit; end if;
  end loop;
  return jsonb_build_object(
    'status', case when v_dist is not null and v_dist <= p_tol_km then 'near' else 'mismatch' end,
    'actual_county', v_actual,
    'distance_km', round(v_dist::numeric, 2));
end;
$mg$;

-- C. record the result on every write of county / position --------------------------------------------------------------------
create or replace function public.mg_stamp_position_check()
returns trigger
language plpgsql
security definer set search_path = public
as $mg$
declare
  v jsonb;
begin
  if new.latitude is null or new.longitude is null then
    new.position_check := null; new.position_county := null;
    return new;
  end if;
  v := public.mg_county_position_check(new.county, new.latitude, new.longitude);
  new.position_check := v ->> 'status';
  new.position_county := v ->> 'actual_county';
  return new;
end;
$mg$;

drop trigger if exists sites_position_check on public.sites;
create trigger sites_position_check before insert or update of county, latitude, longitude on public.sites
  for each row execute function public.mg_stamp_position_check();
drop trigger if exists site_requests_position_check on public.site_registration_requests;
create trigger site_requests_position_check before insert or update of county, latitude, longitude on public.site_registration_requests
  for each row execute function public.mg_stamp_position_check();

-- D. approval (body of 0069 plus the marked block) ---------------------------------------------------------------------------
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
  v_chk      jsonb;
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
  -- 0069: the company's note on the REQUEST ("Notes for the Ministry") stays on the request card. It is never copied to the site.
  -- The site's Notes are the Ministry's own: only what the Ministry types in the approval review (p_edits.notes) is stored.
  v_notes    := case when e ? 'notes' then nullif(btrim(coalesce(e->>'notes', '')), '') else null end;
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

  -- NEW (0070): the position must lie in the chosen county (5 km tolerance for coastlines and simplified borders). A mismatch is
  -- refused unless the Ministry confirms it with accept_county_mismatch = true; no boundary data loaded = 'unknown' = no objection.
  if v_lat is not null then
    v_chk := public.mg_county_position_check(v_county, v_lat, v_lng);
    if v_chk->>'status' = 'mismatch' and coalesce(e->>'accept_county_mismatch', '') <> 'true' then
      raise exception 'COUNTY_POSITION_MISMATCH: the position is %, not in % county. Correct the county or the position, or confirm that the position is right.',
        case when v_chk->>'actual_county' is null then 'outside every county boundary' else 'in ' || (v_chk->>'actual_county') || ' county' end, v_county;
    end if;
  end if;

  -- which fields did the Ministry change? (kept in the decision note so the company and the audit trail can see it)
  if v_name is distinct from q.name then v_changed := array_append(v_changed, 'name'::text); end if;
  if v_county is distinct from q.county then v_changed := array_append(v_changed, 'county'::text); end if;
  if v_district is distinct from q.district then v_changed := array_append(v_changed, 'district'::text); end if;
  if v_comm is distinct from q.community then v_changed := array_append(v_changed, 'community'::text); end if;
  if v_mineral is distinct from q.mineral_type then v_changed := array_append(v_changed, 'mineral type'::text); end if;
  if v_lat is distinct from q.latitude or v_lng is distinct from q.longitude then v_changed := array_append(v_changed, 'position'::text); end if;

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

-- E. re-check existing rows ----------------------------------------------------------------------------------------------------
create or replace function public.mg_recheck_site_positions()
returns integer
language plpgsql
security definer set search_path = public
as $mg$
declare
  n integer := 0;
  r record;
  v jsonb;
begin
  if auth.uid() is null or not public.mg_has_permission('geo.write') then
    raise exception 'FORBIDDEN: geo.write permission required';
  end if;
  for r in select id, county, latitude, longitude, position_check, position_county from public.sites loop
    if r.latitude is null or r.longitude is null then
      v := jsonb_build_object('status', null, 'actual_county', null);
    else
      v := public.mg_county_position_check(r.county, r.latitude, r.longitude);
    end if;
    if (v ->> 'status') is distinct from r.position_check or (v ->> 'actual_county') is distinct from r.position_county then
      update public.sites set position_check = v ->> 'status', position_county = v ->> 'actual_county' where id = r.id;
      n := n + 1;
    end if;
  end loop;
  return n;
end;
$mg$;

-- grants -----------------------------------------------------------------------------------------------------------------------
do $mg$
begin
  revoke all on function public.mg_stamp_position_check() from public, anon, authenticated;
  -- the geometry helpers are internal (called by the security-definer check above); the security posture check forbids anon execute
  revoke all on function public.mg_geo_ring_contains(double precision, double precision, jsonb) from public, anon, authenticated;
  revoke all on function public.mg_geo_contains(double precision, double precision, jsonb) from public, anon, authenticated;
  revoke all on function public.mg_geo_edge_km(double precision, double precision, jsonb) from public, anon, authenticated;
  revoke all on function public.mg_county_position_check(text, double precision, double precision, double precision) from public, anon;
  grant execute on function public.mg_county_position_check(text, double precision, double precision, double precision) to authenticated;
  revoke all on function public.mg_recheck_site_positions() from public, anon;
  grant execute on function public.mg_recheck_site_positions() to authenticated;
  revoke all on function public.mg_approve_site_request(uuid, jsonb, text) from public, anon;
  grant execute on function public.mg_approve_site_request(uuid, jsonb, text) to authenticated;
end
$mg$;

commit;

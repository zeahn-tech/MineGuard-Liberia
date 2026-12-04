-- ===========================================================================
-- ROLLBACK of migration 0070 (county / position check). Not in supabase/migrations.
--   * drops mg_recheck_site_positions, mg_county_position_check, the geometry helpers and the two stamp triggers
--   * restores mg_approve_site_request() to its 0069 definition (copied verbatim)
--   * drops sites.position_check / position_county and site_registration_requests.position_check / position_county
-- Data-safe: no site or request row is deleted. Roll the app back FIRST (it reads the new columns and sends accept_county_mismatch).
-- After this, remove the history row:  delete from supabase_migrations.schema_migrations where version = '0070';
-- ===========================================================================
begin;

drop trigger if exists sites_position_check on public.sites;
drop trigger if exists site_requests_position_check on public.site_registration_requests;
drop function if exists public.mg_stamp_position_check();
drop function if exists public.mg_recheck_site_positions();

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

drop function if exists public.mg_county_position_check(text, double precision, double precision, double precision);
drop function if exists public.mg_geo_edge_km(double precision, double precision, jsonb);
drop function if exists public.mg_geo_contains(double precision, double precision, jsonb);
drop function if exists public.mg_geo_ring_contains(double precision, double precision, jsonb);
alter table public.sites drop column if exists position_check, drop column if exists position_county;
alter table public.site_registration_requests drop column if exists position_check, drop column if exists position_county;

commit;

-- ===========================================================================
-- ROLLBACK of migration 0068 (atomic site-request approval, duplicate-site guard, request position check). Not in supabase/migrations.
--   * drops mg_approve_site_request(uuid, jsonb, text)
--   * drops the sites_org_duplicate_guard trigger, mg_sites_duplicate_guard() and the sites_company_name_county_uq index
--   * restores mg_request_site() to its 0065 definition (copied verbatim from 0065 section F)
-- NOT touched: sites, site requests and notifications created while 0068 was live (an approved request keeps its site and link),
-- mg_decide_site_request (never changed by 0068). Data-safe and idempotent.
-- After this, remove the history row:
--   delete from supabase_migrations.schema_migrations where version = '0068';
-- Order when rolling back several: 0068 first, then 0067, then 0066, then 0065.
-- The app of this release calls mg_approve_site_request: roll the app back FIRST (or accept that Approve shows an error).
-- ===========================================================================
begin;

drop function if exists public.mg_approve_site_request(uuid, jsonb, text);
drop trigger if exists sites_org_duplicate_guard on public.sites;
drop function if exists public.mg_sites_duplicate_guard();
drop index if exists public.sites_company_name_county_uq;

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
  -- NEW: a company without a licence number may request a site only while the grace period is on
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
  -- NEW: official county list, stored in its canonical spelling (raises INVALID_COUNTY)
  v_county := public.mg_county_canonical(p_county);
  if (p_lat is null) <> (p_lng is null) or p_lat not between -90 and 90 or p_lng not between -180 and 180 then
    raise exception 'INVALID_POSITION: give both latitude and longitude, within range';
  end if;

  -- retry-safe: the same pending request is returned, never duplicated
  select id into v_id from public.site_registration_requests
   where organization_id = p_org and status = 'pending' and lower(name) = lower(v_name);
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

revoke all on function public.mg_request_site(uuid, text, text, text, text, text, double precision, double precision, text) from public, anon;
grant execute on function public.mg_request_site(uuid, text, text, text, text, text, double precision, double precision, text) to authenticated;

commit;

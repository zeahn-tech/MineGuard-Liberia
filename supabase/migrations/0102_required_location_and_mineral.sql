-- 0102 — enforce, in the database, what the forms now require:
--   * a community report must name its district and community;
--   * a site must have a mineral type.
-- Why a trigger and not a NOT NULL column: existing rows (older reports and sites) have blanks and must stay valid, and
-- the report RPCs are security definer functions whose long, hardened bodies we do not want to rewrite. A BEFORE INSERT
-- trigger covers every insert path (both report RPCs, the site create call, site-request approval) in one place.
-- It only checks calls that arrive through the API with an 'anon' or 'authenticated' token, so migrations, the service
-- role and manual maintenance (no such token) are not blocked. Existing rows are never touched or re-validated.
-- Sites are also protected from being edited to a blank mineral type, but a site that is already blank can still be
-- edited for other reasons. Reversible: supabase/maintenance/rollback_0102_required_location_and_mineral.sql.
begin;

create or replace function public.mg_require_report_location()
returns trigger language plpgsql set search_path = public as $mg$
begin
  if coalesce(
           nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
           nullif(current_setting('request.jwt.claim.role', true), '')
         ) in ('anon', 'authenticated') then
    if btrim(coalesce(new.district, '')) = '' then
      raise exception 'INVALID_INPUT: district is required';
    end if;
    if btrim(coalesce(new.community, '')) = '' then
      raise exception 'INVALID_INPUT: community is required';
    end if;
  end if;
  return new;
end;
$mg$;

drop trigger if exists community_reports_require_location on public.community_reports;
create trigger community_reports_require_location
  before insert on public.community_reports
  for each row execute function public.mg_require_report_location();

create or replace function public.mg_require_site_mineral()
returns trigger language plpgsql set search_path = public as $mg$
begin
  if coalesce(
           nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
           nullif(current_setting('request.jwt.claim.role', true), '')
         ) in ('anon', 'authenticated') then
    if btrim(coalesce(new.mineral_type, '')) = '' then
      -- an update may leave an already-blank value alone; it may not blank a value that was filled in
      if tg_op = 'INSERT' or btrim(coalesce(old.mineral_type, '')) <> '' then
        raise exception 'INVALID_TEXT: mineral type is required';
      end if;
    end if;
  end if;
  return new;
end;
$mg$;

drop trigger if exists sites_require_mineral on public.sites;
create trigger sites_require_mineral
  before insert or update of mineral_type on public.sites
  for each row execute function public.mg_require_site_mineral();

-- trigger functions are never called directly
revoke all on function public.mg_require_report_location() from public, anon, authenticated;
revoke all on function public.mg_require_site_mineral() from public, anon, authenticated;

commit;

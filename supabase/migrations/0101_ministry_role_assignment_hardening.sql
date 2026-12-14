-- 0101 — Assign platform role: close three gaps found in the audit of 14 Dec 2026.
--  1. SELF-DEMOTION / LAST ADMIN: a signed-in account cannot change its own role directly, but the role-assignment
--     functions are SECURITY DEFINER and let an administrator lower their own role, which could leave no
--     administrator. The new function below refuses that (and refuses to demote the only administrator).
--  2. SITE SCOPE: the dialog offered "Site" but nothing could give the person a site, so the choice granted no
--     access. New function mg_provision_ministry_user() assigns the role, the scope and, for the Site scope, the
--     chosen sites (as site_assignments, the mechanism that already grants site access) in ONE transaction.
--     It also validates what the old function trusted: the role, the scope, the county (one of Liberia's 15,
--     canonical spelling) and the sites. Admins and registrars are national. provision_user_by_email() is untouched.
--  3. REVOKED ASSIGNMENTS: mg_staff_can_access_site() ignored revoked_at, so a revoked site assignment still granted
--     access through that function (mg_can_access_site_row already honoured it). It now does too.
-- Additive: one new function and one replaced function (same signature, one added condition). No table or trigger changes.
begin;

-- 1. one transaction: role + scope + county / sites ----------------------------------------------------------------
create or replace function public.mg_provision_ministry_user(
  p_email text, p_role text, p_scope text, p_county text default null, p_site_ids uuid[] default null)
returns void language plpgsql security definer set search_path = public as $mg$
declare
  v_uid uuid; v_old_scope text; v_county text; v_sites uuid[];
  v_counties text[] := array['Bomi','Bong','Gbarpolu','Grand Bassa','Grand Cape Mount','Grand Gedeh','Grand Kru',
                             'Lofa','Margibi','Maryland','Montserrado','Nimba','River Cess','River Gee','Sinoe'];
begin
  if not public.mg_is_admin() then raise exception 'FORBIDDEN: admin required'; end if;

  select id, scope::text into v_uid, v_old_scope from public.profiles
   where lower(email) = lower(btrim(coalesce(p_email, ''))) and deleted_at is null limit 1;
  if v_uid is null then
    raise exception 'USER_NOT_FOUND: no profile exists for that email yet (the person must sign up first)';
  end if;
  if not public.mg_can_edit_profile(v_uid) then
    raise exception 'FORBIDDEN: a developer account is managed by developers only';
  end if;

  if v_uid = auth.uid() and p_role is distinct from 'admin' then
    raise exception 'FORBIDDEN: you cannot lower your own access. Ask another administrator.';
  end if;
  if p_role is distinct from 'admin'
     and exists (select 1 from public.profiles where id = v_uid and role = 'admin')
     and not exists (select 1 from public.profiles
                      where role = 'admin' and id <> v_uid and deleted_at is null and restricted_at is null) then
    raise exception 'LAST_ADMIN: this is the only administrator. Make someone else an administrator first.';
  end if;
  if p_role is null or p_role not in ('admin','supervisor','inspector','registrar') then
    raise exception 'INVALID_ROLE: choose admin, supervisor, inspector or registrar';
  end if;
  if p_scope is null or p_scope not in ('national','county','site') then
    raise exception 'INVALID_SCOPE: choose national, county or site';
  end if;
  if p_role in ('admin','registrar') and p_scope <> 'national' then
    raise exception 'INVALID_SCOPE: an administrator or registrar covers the whole country';
  end if;

  if p_scope = 'county' then
    select c into v_county from unnest(v_counties) c where lower(c) = lower(btrim(coalesce(p_county, '')));
    if v_county is null then raise exception 'INVALID_COUNTY: choose one of the 15 counties'; end if;
  end if;

  if p_scope = 'site' then
    select coalesce(array_agg(distinct s), '{}') into v_sites from unnest(coalesce(p_site_ids, '{}')) s;
    if cardinality(v_sites) < 1 or cardinality(v_sites) > 50 then
      raise exception 'INVALID_SITES: choose between 1 and 50 sites';
    end if;
    if (select count(*) from public.sites where id = any (v_sites)) <> cardinality(v_sites) then
      raise exception 'INVALID_SITES: one of the chosen sites does not exist';
    end if;
  end if;

  update public.profiles
     set role = p_role::user_role, scope = p_scope::user_scope, county = v_county,
         scope_area_id = null, operator_name = null, profile_complete = true
   where id = v_uid;

  if p_scope = 'site' then
    update public.site_assignments
       set revoked_at = now(), revoked_by = auth.uid(), revoke_reason = 'Site list changed by a Ministry administrator'
     where user_id = v_uid and revoked_at is null and not (site_id = any (v_sites));
    insert into public.site_assignments (user_id, site_id, assigned_by, assign_reason)
      select v_uid, s, auth.uid(), 'Ministry site-scope assignment' from unnest(v_sites) s
    on conflict (user_id, site_id) do update
       set revoked_at = null, revoked_by = null, revoke_reason = null,
           assigned_by = auth.uid(), assign_reason = 'Ministry site-scope assignment'
     where public.site_assignments.revoked_at is not null;
  elsif v_old_scope = 'site' then
    update public.site_assignments
       set revoked_at = now(), revoked_by = auth.uid(), revoke_reason = 'Scope changed from site by a Ministry administrator'
     where user_id = v_uid and revoked_at is null;
  end if;
end;
$mg$;
revoke all on function public.mg_provision_ministry_user(text, text, text, text, uuid[]) from public, anon;
grant execute on function public.mg_provision_ministry_user(text, text, text, text, uuid[]) to authenticated;

-- 2. a revoked site assignment grants nothing --------------------------------------------------------------------
create or replace function public.mg_staff_can_access_site(p_user uuid, p_site uuid)
returns boolean language sql stable security definer set search_path = public as $mg$
  select coalesce((
    select p.role = 'admin'
        or (p.role in ('supervisor', 'inspector') and (
              p.scope = 'national'
           or (p.scope = 'county' and p.county = s.county)
           or (p.scope = 'regional' and exists (
                 select 1
                   from public.admin_areas c
                   join public.admin_areas r on r.id = c.parent_id
                  where c.level = 'county' and c.name = s.county and r.id = p.scope_area_id))
           or (p.scope = 'district' and exists (
                 select 1
                   from public.admin_areas d
                  where d.level = 'district' and d.id = p.scope_area_id
                    and d.name = s.district
                    and d.parent_id = (select a.id from public.admin_areas a
                                        where a.level = 'county' and a.name = s.county)))
           or exists (select 1 from public.site_assignments sa
                       where sa.user_id = p.id and sa.site_id = s.id and sa.revoked_at is null)
        ))
      from public.profiles p
      join public.sites s on s.id = p_site
     where p.id = p_user and p.deleted_at is null and p.restricted_at is null
  ), false)
$mg$;

commit;

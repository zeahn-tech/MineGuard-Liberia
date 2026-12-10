-- ===========================================================================
-- ROLLBACK of migration 0086 (site-assignment authority + developer profile guard).
-- RESTORES: the 0080 bodies of mg_assign_member_site / mg_unassign_member_site / mg_move_member_site, the 0049 body of
-- mg_guard_profile_update, the 0010 body of provision_user_by_email, and the INSERT/UPDATE grants and policies on
-- site_assignments that 0086 closed. DROPS mg_can_edit_profile.
-- After this a Ministry administrator can again assign company workers to sites and edit a developer's profile.
-- Not in supabase/migrations.
-- ===========================================================================
begin;
create or replace function public.mg_assign_member_site(p_member_id uuid, p_site_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $mg$
declare
  m public.organization_members;
  s public.sites;
  v_reason text;
  v_actor_name text;
  v_worker_name text;
begin
  if auth.uid() is null then raise exception 'FORBIDDEN'; end if;
  select * into m from public.organization_members where id = p_member_id;
  select * into s from public.sites where id = p_site_id;
  if m.id is null or s.id is null
     or m.organization_id is distinct from s.organization_id
     or not public.mg_can_manage_site_people(p_site_id) then
    raise exception 'FORBIDDEN';
  end if;
  v_reason := public.mg_clean_reason(p_reason);
  if m.status <> 'active' then raise exception 'MEMBERSHIP_NOT_ACTIVE'; end if;
  if m.org_role in ('company_admin','onboarding_officer') then
    raise exception 'INVALID_TARGET: this role does not work on sites';
  end if;
  if not public.mg_can_manage_company(s.organization_id)
     and m.org_role not in ('worker','safety_officer','supervisor') then
    raise exception 'FORBIDDEN: site managers are assigned by a company administrator';
  end if;

  insert into public.site_assignments (user_id, site_id, assigned_by, assign_reason)
  values (m.user_id, s.id, auth.uid(), v_reason)
  on conflict (user_id, site_id)
  do update set revoked_at = null, revoked_by = null, revoke_reason = null,
                assigned_by = auth.uid(), assign_reason = v_reason;

  select coalesce(nullif(name, ''), email) into v_actor_name from public.profiles where id = auth.uid();
  select coalesce(nullif(name, ''), email) into v_worker_name from public.profiles where id = m.user_id;
  perform public.mg_notify_site_change(s.organization_id, auth.uid(), m.user_id, gen_random_uuid(),
    'You were assigned to ' || s.name,
    v_worker_name || ' assigned to ' || s.name,
    coalesce(v_actor_name, 'A manager') || ' assigned ' || v_worker_name || ' to ' || s.name || '. Reason: ' || v_reason,
    null);
end;
$mg$;

create or replace function public.mg_unassign_member_site(
  p_member_id uuid, p_site_id uuid, p_reason text, p_allow_company_wide boolean default false)
returns void language plpgsql security definer set search_path = public as $mg$
declare
  m public.organization_members;
  s public.sites;
  v_reason text;
  v_is_admin boolean;
  v_remaining integer;
  v_actor_name text;
  v_worker_name text;
begin
  if auth.uid() is null then raise exception 'FORBIDDEN'; end if;
  select * into m from public.organization_members where id = p_member_id;
  select * into s from public.sites where id = p_site_id;
  if m.id is null or s.id is null
     or m.organization_id is distinct from s.organization_id
     or not public.mg_can_manage_site_people(p_site_id) then
    raise exception 'FORBIDDEN';
  end if;
  v_reason := public.mg_clean_reason(p_reason);
  v_is_admin := public.mg_can_manage_company(s.organization_id);
  if not v_is_admin and m.org_role not in ('worker','safety_officer','supervisor') then
    raise exception 'FORBIDDEN: site managers are assigned by a company administrator';
  end if;
  if coalesce(p_allow_company_wide, false) and not v_is_admin then
    raise exception 'FORBIDDEN: only a company administrator can remove a person from their last site';
  end if;
  if not exists (select 1 from public.site_assignments
                  where user_id = m.user_id and site_id = s.id and revoked_at is null) then
    return;   -- nothing to remove (idempotent)
  end if;

  -- these roles with NO active site assignment reach every site of the company (0027)
  if m.org_role in ('worker','safety_officer','supervisor') and not coalesce(p_allow_company_wide, false) then
    select count(*) into v_remaining
      from public.site_assignments sa join public.sites x on x.id = sa.site_id
     where sa.user_id = m.user_id and sa.revoked_at is null
       and x.organization_id = s.organization_id and sa.site_id <> s.id;
    if v_remaining = 0 then
      raise exception 'LAST_SITE: this is the person''s only site. Removing it would give them access to every site of the company. Assign another site first, or ask a company administrator.';
    end if;
  end if;

  update public.site_assignments
     set revoked_at = now(), revoked_by = auth.uid(), revoke_reason = v_reason
   where user_id = m.user_id and site_id = s.id and revoked_at is null;

  select coalesce(nullif(name, ''), email) into v_actor_name from public.profiles where id = auth.uid();
  select coalesce(nullif(name, ''), email) into v_worker_name from public.profiles where id = m.user_id;
  perform public.mg_notify_site_change(s.organization_id, auth.uid(), m.user_id, gen_random_uuid(),
    'You were removed from ' || s.name,
    v_worker_name || ' removed from ' || s.name,
    coalesce(v_actor_name, 'A manager') || ' removed ' || v_worker_name || ' from ' || s.name || '. Reason: ' || v_reason,
    null);
end;
$mg$;

create or replace function public.mg_move_member_site(
  p_member_id uuid, p_from_site uuid, p_to_site uuid, p_reason text)
returns void language plpgsql security definer set search_path = public as $mg$
declare
  m public.organization_members;
  a public.sites;
  b public.sites;
  v_reason text;
  v_actor_name text;
  v_worker_name text;
  v_event uuid := gen_random_uuid();
  v_body text;
begin
  if auth.uid() is null then raise exception 'FORBIDDEN'; end if;
  select * into m from public.organization_members where id = p_member_id;
  select * into a from public.sites where id = p_from_site;
  select * into b from public.sites where id = p_to_site;
  if m.id is null or a.id is null or b.id is null or a.id = b.id
     or a.organization_id is distinct from b.organization_id
     or m.organization_id is distinct from a.organization_id
     or not public.mg_can_manage_site_people(a.id)
     or not public.mg_can_manage_site_people(b.id) then
    raise exception 'FORBIDDEN';
  end if;
  v_reason := public.mg_clean_reason(p_reason);
  if m.status <> 'active' then raise exception 'MEMBERSHIP_NOT_ACTIVE'; end if;
  if m.org_role in ('company_admin','onboarding_officer') then
    raise exception 'INVALID_TARGET: this role does not work on sites';
  end if;
  if not public.mg_can_manage_company(a.organization_id)
     and m.org_role not in ('worker','safety_officer','supervisor') then
    raise exception 'FORBIDDEN: site managers are assigned by a company administrator';
  end if;
  if not exists (select 1 from public.site_assignments
                  where user_id = m.user_id and site_id = a.id and revoked_at is null) then
    raise exception 'CONFLICT: the person is not assigned to the site they are being moved from';
  end if;

  insert into public.site_assignments (user_id, site_id, assigned_by, assign_reason)
  values (m.user_id, b.id, auth.uid(), v_reason)
  on conflict (user_id, site_id)
  do update set revoked_at = null, revoked_by = null, revoke_reason = null,
                assigned_by = auth.uid(), assign_reason = v_reason;

  update public.site_assignments
     set revoked_at = now(), revoked_by = auth.uid(), revoke_reason = v_reason
   where user_id = m.user_id and site_id = a.id and revoked_at is null;

  select coalesce(nullif(name, ''), email) into v_actor_name from public.profiles where id = auth.uid();
  select coalesce(nullif(name, ''), email) into v_worker_name from public.profiles where id = m.user_id;
  v_body := coalesce(v_actor_name, 'A manager') || ' moved ' || v_worker_name || ' from ' || a.name
            || ' to ' || b.name || '. Reason: ' || v_reason;
  perform public.mg_notify_site_change(a.organization_id, auth.uid(), m.user_id, v_event,
    'You were moved to ' || b.name, v_worker_name || ' moved to ' || b.name, v_body, a.id);
  perform public.mg_notify_site_managers(b.id, auth.uid(), 'role:site:' || v_event::text,
    v_worker_name || ' moved to ' || b.name, v_body);
end;
$mg$;

create or replace function public.mg_guard_profile_update()
returns trigger
language plpgsql security invoker set search_path = public
as $mg$
begin
  if current_user <> 'authenticated' then
    return new; -- security-definer RPCs / direct database maintenance
  end if;

  if auth.uid() is null or auth.uid() <> new.id then
    if not public.mg_is_admin() then
      raise exception 'FORBIDDEN';
    end if;
    return new; -- admin provisioning another account
  end if;

  if new.role is distinct from old.role
     or new.scope is distinct from old.scope
     or new.county is distinct from old.county
     or new.operator_name is distinct from old.operator_name
     or new.organization_id is distinct from old.organization_id
     or new.scope_area_id is distinct from old.scope_area_id
     or new.restricted_at is distinct from old.restricted_at
     or new.email is distinct from old.email then
    raise exception 'FORBIDDEN_ROLE_CHANGE';
  end if;
  return new;
end;
$mg$;

create or replace function public.provision_user_by_email(
  p_email         text,
  p_role          text,
  p_scope         text,
  p_county        text default null,
  p_operator_name text default null
)
returns void
language plpgsql
security definer set search_path = public
as $mg$
declare
  v_uid uuid;
begin
  if not public.mg_is_admin() then
    raise exception 'FORBIDDEN: admin required';
  end if;

  select id into v_uid from public.profiles
    where lower(email) = lower(p_email) limit 1;

  if v_uid is null then
    raise exception 'USER_NOT_FOUND: no profile exists for that email yet (the person must sign up first)';
  end if;

  update public.profiles
    set role = p_role::user_role,
        scope = p_scope::user_scope,
        county = p_county,
        operator_name = p_operator_name,
        profile_complete = true
    where id = v_uid;
end;
$mg$;

grant insert, update on table public.site_assignments to authenticated;
drop policy if exists "site_assignments insert" on public.site_assignments;
create policy "site_assignments insert" on public.site_assignments
  for insert to authenticated
  with check (public.mg_has_permission('assignments.manage'));
drop policy if exists "site_assignments update" on public.site_assignments;
create policy "site_assignments update" on public.site_assignments
  for update to authenticated
  using (public.mg_has_permission('assignments.manage'))
  with check (public.mg_has_permission('assignments.manage'));
drop function if exists public.mg_can_edit_profile(uuid);
commit;

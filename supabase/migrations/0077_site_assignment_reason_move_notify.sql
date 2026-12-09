-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0077: site assignment changes need a reason, can be moved in one
--                                      step, protect a person's last site, and notify people.
--
-- WHAT
--   * mg_assign_member_site / mg_unassign_member_site now REQUIRE a written reason (5-500 chars).
--     The old two-argument versions are dropped so a reason cannot be skipped by calling them.
--   * mg_move_member_site(member, from_site, to_site, reason): revoke from A and assign to B in
--     one transaction. Company administrators can move anyone they manage; a site manager can only
--     move a worker, safety officer or supervisor between two sites they are BOTH assigned to.
--   * mg_member_site_impact(member, site): read-only facts the app shows in its warning dialog.
--   * LAST-SITE GUARD: a worker, safety officer or supervisor with NO active site assignment can
--     reach every site of the company (0027). So removing someone's only site is refused, unless a
--     company administrator explicitly passes p_allow_company_wide = true.
--   * Notifications: the person, the company administrators and the managers of the other site
--     involved get an in-app notification carrying the reason (the existing notifications table).
--     Push reuses the existing opt-in "role_change" category (kind org_role, key 'role:...').
--     Notification failures never block the change (mg_notify swallows errors).
--   * The reason is stored on site_assignments (assign_reason / revoke_reason) and the 0009 audit
--     trigger records every change with the actor.
--
-- 0076 follow-up: mg_is_site_lead() is only called from inside SECURITY DEFINER mg_jsa_submit, so
-- clients get no EXECUTE on it (keeps the pinned client allowlist unchanged).
--
-- Idempotent. ROLLBACK: restore the two-argument functions from 0054, drop the new functions,
-- and drop the two reason columns.
-- ===========================================================================

begin;

alter table public.site_assignments add column if not exists assign_reason text;
alter table public.site_assignments add column if not exists revoke_reason text;
alter table public.site_assignments drop constraint if exists site_assignments_reason_len;
alter table public.site_assignments add constraint site_assignments_reason_len check (
  (assign_reason is null or length(assign_reason) between 5 and 500)
  and (revoke_reason is null or length(revoke_reason) between 5 and 500));

revoke all on function public.mg_is_site_lead(uuid) from public, anon, authenticated;

drop function if exists public.mg_assign_member_site(uuid, uuid);
drop function if exists public.mg_unassign_member_site(uuid, uuid);

-- ---------------------------------------------------------------------------
-- helpers (not callable by clients)
-- ---------------------------------------------------------------------------
create or replace function public.mg_clean_reason(p_reason text)
returns text language plpgsql immutable set search_path = public as $mg$
declare v text := btrim(coalesce(p_reason, ''));
begin
  if length(v) < 5 or length(v) > 500 then
    raise exception 'INVALID: a reason of 5 to 500 characters is required';
  end if;
  return v;
end;
$mg$;

-- Notify the managers assigned to a site, skipping the actor and anyone in p_skip
create or replace function public.mg_notify_site_managers(
  p_site uuid, p_skip uuid, p_key text, p_title text, p_body text)
returns void language plpgsql security definer set search_path = public as $mg$
declare r record;
begin
  for r in select distinct m.user_id
             from public.sites s
             join public.organization_members m on m.organization_id = s.organization_id
             join public.site_assignments sa on sa.user_id = m.user_id and sa.site_id = s.id and sa.revoked_at is null
            where s.id = p_site and m.status = 'active' and m.org_role = 'site_manager'
              and m.user_id is distinct from p_skip loop
    perform public.mg_notify(r.user_id, p_key, 'org_role', 'info', p_title, p_body, '/operate/sites');
  end loop;
end;
$mg$;

create or replace function public.mg_notify_site_change(
  p_org uuid, p_actor uuid, p_worker uuid, p_event uuid,
  p_worker_title text, p_staff_title text, p_body text, p_other_site uuid)
returns void language plpgsql security definer set search_path = public as $mg$
declare
  v_key text := 'role:site:' || p_event::text;
  r record;
begin
  perform public.mg_notify(p_worker, v_key, 'org_role', 'info', p_worker_title, p_body, '/operate');
  for r in select m.user_id from public.organization_members m
            where m.organization_id = p_org and m.org_role = 'company_admin' and m.status = 'active'
              and m.user_id is distinct from p_actor and m.user_id is distinct from p_worker loop
    perform public.mg_notify(r.user_id, v_key, 'org_role', 'info', p_staff_title, p_body, '/operate/sites');
  end loop;
  if p_other_site is not null then
    perform public.mg_notify_site_managers(p_other_site, p_actor, v_key, p_staff_title, p_body);
  end if;
end;
$mg$;

revoke all on function public.mg_clean_reason(text) from public, anon, authenticated;
revoke all on function public.mg_notify_site_managers(uuid, uuid, text, text, text) from public, anon, authenticated;
revoke all on function public.mg_notify_site_change(uuid, uuid, uuid, uuid, text, text, text, uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- assign
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- unassign (with the last-site guard)
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- move: A -> B in one transaction
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- read-only facts for the warning dialog
-- ---------------------------------------------------------------------------
create or replace function public.mg_member_site_impact(p_member_id uuid, p_site_id uuid)
returns jsonb language plpgsql stable security definer set search_path = public as $mg$
declare
  m public.organization_members;
  s public.sites;
  v_other integer;
  v_drafts integer;
  v_pending integer;
begin
  if auth.uid() is null then raise exception 'FORBIDDEN'; end if;
  select * into m from public.organization_members where id = p_member_id;
  select * into s from public.sites where id = p_site_id;
  if m.id is null or s.id is null or m.organization_id is distinct from s.organization_id
     or not public.mg_can_manage_site_people(p_site_id) then
    raise exception 'FORBIDDEN';
  end if;
  select count(*) into v_other
    from public.site_assignments sa join public.sites x on x.id = sa.site_id
   where sa.user_id = m.user_id and sa.revoked_at is null
     and x.organization_id = s.organization_id and sa.site_id <> s.id;
  select count(*) filter (where status = 'draft'), count(*) filter (where status = 'submitted')
    into v_drafts, v_pending
    from public.job_safety_analyses where prepared_by = m.user_id and site_id = s.id;
  return jsonb_build_object(
    'role', m.org_role,
    'other_sites', v_other,
    'last_site', (v_other = 0 and m.org_role in ('worker','safety_officer','supervisor')),
    'draft_jsas', v_drafts,
    'pending_jsas', v_pending,
    'loses_auto_approval', (m.org_role in ('site_manager','safety_officer')));
end;
$mg$;

-- privileges ----------------------------------------------------------------------------------
revoke all on function public.mg_assign_member_site(uuid, uuid, text) from public, anon;
revoke all on function public.mg_unassign_member_site(uuid, uuid, text, boolean) from public, anon;
revoke all on function public.mg_move_member_site(uuid, uuid, uuid, text) from public, anon;
revoke all on function public.mg_member_site_impact(uuid, uuid) from public, anon;
grant execute on function public.mg_assign_member_site(uuid, uuid, text) to authenticated;
grant execute on function public.mg_unassign_member_site(uuid, uuid, text, boolean) to authenticated;
grant execute on function public.mg_move_member_site(uuid, uuid, uuid, text) to authenticated;
grant execute on function public.mg_member_site_impact(uuid, uuid) to authenticated;

commit;

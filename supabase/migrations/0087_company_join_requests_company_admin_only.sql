-- ============================================================================
-- MINEGUARD LIBERIA — migration 0087: company join requests are decided by the company's own administrator only
-- (a developer excepted). Follows 0085 / 0086 (PR #131).
--
-- VERIFIED BEFORE WRITING (throwaway-free: tests/join-request-scope-0087.test.ts, run RED against a placeholder first):
--   ALREADY TRUE, pinned by the new tests — approving a join request was company-administrator only (0044), and a
--     company administrator acts on their OWN company only: another company's administrator is refused on deciding a
--     request, suspending / removing a member, assigning a site and changing a role.
--   NOT TRUE, fixed here — a Ministry administrator could REJECT any company's join request (the gate was
--     mg_can_manage_company, which includes the Ministry's oversight permission). Approval and rejection are now both
--     the company's own administrator's.
--   NOT TRUE, fixed here — a developer was refused company-administrator workforce acts (role change, inviting a worker,
--     deciding a request) because those check mg_is_company_admin directly, not a permission. They now accept a developer.
--     Deliberately NOT changed: mg_is_company_admin itself, which also gates reviewing confidential worker-voice reports
--     (0053) — being a developer does not open those.
--
-- The Ministry still READS a company's pending requests (mg_company_workforce). The only UI that decides requests is the
-- company administrator's team screen (src/pages/operate/OperatorTeam.tsx): no screen change.
-- There is no separate "Ministry join request" queue in the code: Ministry staff are added by an administrator through
-- "Assign platform role" (provision_user_by_email), which is unchanged.
-- Idempotent. Rollback: supabase/maintenance/rollback_0087_company_join_requests.sql.
-- ============================================================================

begin;

create or replace function public.mg_is_company_admin_or_developer(p_org uuid)
returns boolean
language sql stable security definer set search_path = public
as $mg$ select public.mg_is_company_admin(p_org) or public.mg_is_developer() $mg$;
revoke all on function public.mg_is_company_admin_or_developer(uuid) from public, anon, authenticated;

create or replace function public.mg_decide_membership_request(
  p_member_id uuid, p_approve boolean, p_role text default 'worker')
returns void
language plpgsql security definer set search_path = public
as $mg$
declare
  m public.organization_members;
  v_profile public.profiles;
begin
  if auth.uid() is null then raise exception 'FORBIDDEN'; end if;
  select * into m from public.organization_members where id = p_member_id for update;
  if not found or not public.mg_is_company_admin_or_developer(m.organization_id) then
    raise exception 'FORBIDDEN: only the company''s own administrator decides join requests';
  end if;
  if m.status <> 'pending' then raise exception 'MEMBERSHIP_NOT_PENDING'; end if;

  if not p_approve then
    update public.organization_members set status = 'rejected' where id = m.id;
    return;
  end if;
  if not public.mg_is_company_admin_or_developer(m.organization_id) then
    raise exception 'FORBIDDEN: only a company administrator can assign a role';
  end if;

  if p_role not in ('site_manager','safety_officer','worker') then
    raise exception 'INVALID_ROLE: a company administrator is appointed by the Ministry';
  end if;
  select * into v_profile from public.profiles where id = m.user_id;
  if not found or v_profile.role in ('admin','supervisor','inspector','registrar') then
    raise exception 'INELIGIBLE_ACCOUNT';
  end if;
  if exists (select 1 from public.organization_members x
              where x.user_id = m.user_id and x.status = 'active') then
    raise exception 'ALREADY_MEMBER_OTHER_ORG';
  end if;

  update public.organization_members set status = 'active', org_role = p_role where id = m.id;
  -- the request is answered: a still-pending invitation to the same address is now redundant
  update public.organization_invitations
     set status = 'revoked', revoked_by = auth.uid(), revoked_at = now()
   where organization_id = m.organization_id and status = 'pending'
     and email = lower(coalesce(v_profile.email, ''));
  perform set_config('mg.org_assign', '1', true);
  update public.profiles
     set role = 'operator', scope = 'operator',
         organization_id = m.organization_id, profile_complete = true
   where id = m.user_id;
  perform set_config('mg.org_assign', '0', true);
end;
$mg$;

create or replace function public.mg_set_member_role(p_member_id uuid, p_role text)
returns void
language plpgsql security definer set search_path = public
as $mg$
declare m public.organization_members;
begin
  if auth.uid() is null then raise exception 'FORBIDDEN'; end if;
  select * into m from public.organization_members where id = p_member_id for update;
  if not found or not public.mg_is_company_admin_or_developer(m.organization_id) then
    raise exception 'FORBIDDEN: only a company administrator can change a role';
  end if;
  if m.status <> 'active' then raise exception 'MEMBERSHIP_NOT_ACTIVE'; end if;
  if m.user_id = auth.uid() then raise exception 'FORBIDDEN: you cannot change your own role'; end if;
  if m.org_role = 'company_admin' then
    raise exception 'FORBIDDEN: a company administrator is managed by the Ministry';
  end if;
  if p_role not in ('site_manager','safety_officer','supervisor','worker','onboarding_officer') then
    raise exception 'INVALID_ROLE: a company administrator is appointed by the Ministry';
  end if;
  update public.organization_members set org_role = p_role where id = m.id;
end;
$mg$;

create or replace function public.mg_create_org_invitation_core(
  p_org uuid, p_email text, p_role text, p_site uuid)
returns uuid
language plpgsql security definer set search_path = public
as $mg$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_org public.organizations;
  v_id uuid;
  v_existing public.profiles;
begin
  if auth.uid() is null
     or not (public.mg_can_onboard_company(p_org)
             or (p_role = 'company_admin' and public.mg_has_permission('organizations.write'))) then
    raise exception 'FORBIDDEN: company onboarding access required';
  end if;
  if p_role not in ('company_admin','site_manager','safety_officer','supervisor','worker','onboarding_officer') then
    raise exception 'INVALID_ROLE';
  end if;
  if p_role = 'company_admin' and not public.mg_has_permission('organizations.write') then
    raise exception 'FORBIDDEN: only the Ministry can appoint a company administrator';
  end if;
  -- Role assignment is a company-administrator act. Safety officers and site managers carry JSA
  -- approval authority, so they are never appointed by an onboarding officer or the Ministry.
  if p_role in ('site_manager','safety_officer','supervisor','onboarding_officer') and not public.mg_is_company_admin_or_developer(p_org) then
    raise exception 'FORBIDDEN: only a company administrator can appoint this role';
  end if;
  if p_role = 'worker' and not (public.mg_is_company_admin_or_developer(p_org) or public.mg_is_onboarding_officer(p_org)) then
    raise exception 'FORBIDDEN: only a company administrator or onboarding officer can add a worker';
  end if;
  if v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' or char_length(v_email) > 254 then
    raise exception 'INVALID_EMAIL';
  end if;
  select * into v_org from public.organizations where id = p_org;
  if not found then raise exception 'NOT_FOUND: company'; end if;
  if v_org.status <> 'approved' then
    raise exception 'ORG_NOT_APPROVED: the company is not approved';
  end if;
  if p_site is not null then
    if p_role not in ('worker','safety_officer','supervisor','site_manager') then
      raise exception 'INVALID_SITE: this role is not assigned to a site';
    end if;
    if not exists (select 1 from public.sites s where s.id = p_site and s.organization_id = p_org) then
      raise exception 'INVALID_SITE: unknown site for this company';
    end if;
  end if;

  select * into v_existing from public.profiles where lower(email) = v_email limit 1;
  if found then
    if v_existing.role in ('admin','supervisor','inspector','registrar') then
      raise exception 'INELIGIBLE_ACCOUNT: government accounts cannot join a company';
    end if;
    if exists (select 1 from public.organization_members m
                where m.user_id = v_existing.id and m.status = 'active'
                  and m.organization_id <> p_org) then
      raise exception 'ALREADY_MEMBER_OTHER_ORG: this account already belongs to another company';
    end if;
  end if;

  update public.organization_invitations
     set status = 'expired'
   where organization_id = p_org and email = v_email and org_role = p_role
     and status = 'pending' and expires_at <= now();

  insert into public.organization_invitations
    (organization_id, email, org_role, expires_at, created_by, site_id)
  values (p_org, v_email, p_role, now() + interval '7 days', auth.uid(), p_site)
  on conflict (organization_id, email, org_role) where status = 'pending' do nothing;

  select id into v_id from public.organization_invitations
   where organization_id = p_org and email = v_email and org_role = p_role and status = 'pending';
  return v_id;
end;
$mg$;

commit;

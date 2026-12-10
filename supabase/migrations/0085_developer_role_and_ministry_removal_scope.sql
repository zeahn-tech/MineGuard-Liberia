-- ============================================================================
-- MINEGUARD LIBERIA — migration 0085: platform DEVELOPER accounts, and a narrower Ministry removal power.
--
-- WHY. Until now the one `admin` role was both the Ministry administrator and the platform owner, so a
-- Ministry administrator could (a) suspend / remove / block ANY company's staff through workforce.oversee
-- (0055 mg_member_action_target, 0027 mg_revoke_member) and (b) search and permanently delete ANY account
-- through users.manage (0039 mg_admin_*). Decision (owner, Dec 2026):
--   * a Ministry administrator removes only MINISTRY workers and company ADMINISTRATORS;
--     a company's ordinary staff are removed only by that company's own administrator;
--   * the owner's developer accounts keep every power, including company-staff removal.
--
-- WHAT.
--   A. public.platform_developers — an allowlist keyed by user id (never by email text), no client access.
--      public.mg_is_developer() is true only for an active entry whose auth account has a CONFIRMED email,
--      is not an anonymous guest and is not deleted. Rows are written only by the owner-run scripts in
--      supabase/maintenance (grant_developer.sql / revoke_developer.sql); every change is audited.
--   B. mg_has_permission and mg_is_admin return true for a developer — "everything" for every permission-
--      and admin-gated policy and function. NOT changed: the inline role checks that guard opening a
--      CONFIDENTIAL worker-voice identity (0047 / 0051). Developers do not get that power by being developers.
--   C. Company-staff discipline (suspend / reinstate / remove / block, and the older mg_revoke_member):
--      an ordinary member is handled by a developer or that company's own active administrator only;
--      a company_admin is handled by the Ministry (organizations.write) or a developer, as before.
--   D. Account removal (mg_admin_user_directory / _blockers / _prepare): a Ministry administrator sees and may
--      remove Ministry accounts (admin, supervisor, inspector, registrar) only; never a developer account.
--      A developer sees and may remove any account.
--
-- NOT CHANGED: workforce.oversee still lets the Ministry READ and administer companies (invite, assign sites,
-- approve, view). Only removal of company staff moves to the company administrator.
-- Seeds nothing: no developer exists until supabase/maintenance/grant_developer.sql is run (owner decision).
-- Idempotent. Rollback: supabase/maintenance/rollback_0085_developer_role.sql.
-- ============================================================================

begin;

-- A. allowlist ----------------------------------------------------------------------------------------------
create table if not exists public.platform_developers (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null unique references public.profiles(id) on delete cascade,
  granted_at timestamptz not null default now(),
  note       text,
  revoked_at timestamptz
);
alter table public.platform_developers enable row level security;
-- no policy and no client privilege: only SECURITY DEFINER code and the owner read or write it
revoke all on table public.platform_developers from public, anon, authenticated;

drop trigger if exists platform_developers_audit on public.platform_developers;
create trigger platform_developers_audit after insert or update on public.platform_developers
  for each row execute function public.mg_audit_row();

create or replace function public.mg_is_developer()
returns boolean
language sql stable security definer set search_path = public
as $mg$
  select auth.uid() is not null
     and not public.mg_is_anonymous()
     and exists (
          select 1
            from public.platform_developers d
            join auth.users u on u.id = d.user_id
            join public.profiles p on p.id = d.user_id
           where d.user_id = auth.uid()
             and d.revoked_at is null
             and u.email_confirmed_at is not null
             and p.deleted_at is null)
$mg$;
revoke all on function public.mg_is_developer() from public, anon;
grant execute on function public.mg_is_developer() to authenticated;

-- B. developers pass every permission and admin check ------------------------------------------------------
create or replace function public.mg_has_permission(p_permission text)
returns boolean
language sql
stable
security definer set search_path = public
as $mg$
  select public.mg_is_developer()
      or coalesce(
           (select bool_or(per.permission = p_permission)
              from public.permissions per
             where per.role = (select p.role from public.mg_profile() p)),
           false)
$mg$;

create or replace function public.mg_is_admin()
returns boolean
language sql stable security definer set search_path = public
as $$ select public.mg_is_developer() or coalesce((select role = 'admin' from public.mg_profile()), false) $$;

-- C. company-staff discipline ------------------------------------------------------------------------------
create or replace function public.mg_is_own_company_admin(p_org uuid)
returns boolean
language sql stable security definer set search_path = public
as $mg$
  select auth.uid() is not null
     and exists (
          select 1
            from public.organization_members m
            join public.organizations o on o.id = m.organization_id
           where m.user_id = auth.uid()
             and m.organization_id = p_org
             and m.org_role = 'company_admin'
             and m.status = 'active'
             and o.status = 'approved')
$mg$;
revoke all on function public.mg_is_own_company_admin(uuid) from public, anon, authenticated;

create or replace function public.mg_member_action_target(p_member_id uuid, p_allowed text[])
returns public.organization_members
language plpgsql security definer set search_path = public
as $mg$
declare m public.organization_members;
begin
  if auth.uid() is null then raise exception 'FORBIDDEN'; end if;
  select * into m from public.organization_members where id = p_member_id for update;
  if not found or not public.mg_can_manage_company(m.organization_id) then
    raise exception 'FORBIDDEN';
  end if;
  if not (m.status = any (p_allowed)) then raise exception 'MEMBERSHIP_NOT_ACTIVE'; end if;
  if m.user_id = auth.uid() then raise exception 'FORBIDDEN: you cannot do that to yourself'; end if;
  if m.org_role = 'company_admin' then
    if not public.mg_has_permission('organizations.write') then
      raise exception 'FORBIDDEN: only the Ministry manages company administrators';
    end if;
  elsif not (public.mg_is_developer() or public.mg_is_own_company_admin(m.organization_id)) then
    raise exception 'FORBIDDEN: only the company''s own administrator manages its staff';
  end if;
  return m;
end;
$mg$;
revoke all on function public.mg_member_action_target(uuid, text[]) from public, anon, authenticated;

create or replace function public.mg_revoke_member(p_member_id uuid)
returns void
language plpgsql security definer set search_path = public
as $mg$
declare m public.organization_members;
begin
  if auth.uid() is null then raise exception 'FORBIDDEN'; end if;
  select * into m from public.organization_members where id = p_member_id for update;
  if not found or not public.mg_can_manage_company(m.organization_id) then
    raise exception 'FORBIDDEN';
  end if;
  if m.status <> 'active' then raise exception 'MEMBERSHIP_NOT_ACTIVE'; end if;
  if m.user_id = auth.uid() then raise exception 'FORBIDDEN: you cannot remove yourself'; end if;
  if m.org_role = 'company_admin' then
    if not public.mg_has_permission('organizations.write') then
      raise exception 'FORBIDDEN: only the Ministry manages company administrators';
    end if;
  elsif not (public.mg_is_developer() or public.mg_is_own_company_admin(m.organization_id)) then
    raise exception 'FORBIDDEN: only the company''s own administrator manages its staff';
  end if;

  update public.organization_members set status = 'revoked' where id = m.id;
  update public.site_assignments sa
     set revoked_at = now(), revoked_by = auth.uid()
    from public.sites s
   where sa.site_id = s.id and s.organization_id = m.organization_id
     and sa.user_id = m.user_id and sa.revoked_at is null;
  perform set_config('mg.org_assign', '1', true);
  update public.profiles
     set role = null, organization_id = null, operator_name = null
   where id = m.user_id and organization_id = m.organization_id and role = 'operator';
  perform set_config('mg.org_assign', '0', true);
end;
$mg$;

-- D. account removal ----------------------------------------------------------------------------------------
-- A developer may remove any account. Anyone else holding users.manage (the Ministry administrator) may remove
-- a Ministry account only (admin, supervisor, inspector, registrar), and never a developer's.
create or replace function public.mg_account_removal_allowed(p_target uuid)
returns boolean
language sql stable security definer set search_path = public
as $mg$
  select public.mg_is_developer()
      or (
        not exists (select 1 from public.platform_developers d where d.user_id = p_target and d.revoked_at is null)
        and exists (select 1 from public.profiles p
                     where p.id = p_target and p.role in ('admin', 'supervisor', 'inspector', 'registrar'))
      )
$mg$;
revoke all on function public.mg_account_removal_allowed(uuid) from public, anon, authenticated;

create or replace function public.mg_admin_user_directory(
  p_query text default null, p_limit integer default 25, p_offset integer default 0)
returns table (user_id uuid, email text, name text, role text, company text,
               org_role text, member_id uuid, created_at timestamptz, removed boolean)
language plpgsql stable security definer set search_path = public
as $mg$
declare
  v_q text := nullif(btrim(coalesce(p_query, '')), '');
  v_like text;
  v_dev boolean := public.mg_is_developer();
begin
  if auth.uid() is null or not public.mg_has_permission('users.manage') then
    raise exception 'FORBIDDEN: users.manage required';
  end if;
  if v_q is not null then
    v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  end if;
  return query
    select p.id, p.email, p.name, p.role::text, o.name, m.org_role, m.id, p.created_at, p.deleted_at is not null
      from public.profiles p
      left join public.organization_members m on m.user_id = p.id and m.status = 'active'
      left join public.organizations o on o.id = m.organization_id
     where (v_q is null or p.email ilike v_like escape '\' or p.name ilike v_like escape '\')
       and (v_dev
            or (p.role in ('admin', 'supervisor', 'inspector', 'registrar')
                and not exists (select 1 from public.platform_developers d
                                 where d.user_id = p.id and d.revoked_at is null)))
     order by p.created_at desc, p.id
     limit greatest(1, least(coalesce(p_limit, 25), 50))
    offset greatest(0, coalesce(p_offset, 0));
end;
$mg$;

create or replace function public.mg_admin_account_deletion_blockers(p_target uuid)
returns jsonb
language plpgsql stable security definer set search_path = public
as $mg$
begin
  if auth.uid() is null or not public.mg_has_permission('users.manage') then
    raise exception 'FORBIDDEN: users.manage required';
  end if;
  if p_target = auth.uid() then
    raise exception 'USE_SELF_SERVICE: delete your own account from My profile';
  end if;
  if not public.mg_account_removal_allowed(p_target) then
    raise exception 'FORBIDDEN: a Ministry administrator removes Ministry accounts only';
  end if;
  if not exists (select 1 from public.profiles where id = p_target and deleted_at is null) then
    raise exception 'NOT_FOUND';
  end if;
  return public.mg_account_deletion_blockers_core(p_target);
end;
$mg$;

create or replace function public.mg_admin_prepare_account_deletion(p_target uuid, p_confirm_email text)
returns jsonb
language plpgsql security definer set search_path = public
as $mg$
declare
  v_email text;
  v_actor_label text;
begin
  if auth.uid() is null or not public.mg_has_permission('users.manage') then
    raise exception 'FORBIDDEN: users.manage required';
  end if;
  if p_target = auth.uid() then
    raise exception 'USE_SELF_SERVICE: delete your own account from My profile';
  end if;
  if not public.mg_account_removal_allowed(p_target) then
    raise exception 'FORBIDDEN: a Ministry administrator removes Ministry accounts only';
  end if;
  select email into v_email from public.profiles where id = p_target and deleted_at is null;
  if not found then raise exception 'NOT_FOUND'; end if;
  if lower(btrim(coalesce(p_confirm_email, ''))) <> lower(coalesce(v_email, '')) then
    raise exception 'CONFIRM_MISMATCH: type the account''s exact email address';
  end if;

  select coalesce(email, 'administrator') into v_actor_label from public.profiles where id = auth.uid();
  insert into public.audit_log (actor_id, actor_label, action, entity_type, entity_id, summary, details)
  values (auth.uid(), v_actor_label, 'account.removed', 'profiles', p_target::text,
          'Account removed by an administrator', '{}'::jsonb);

  return public.mg_prepare_account_deletion_core(p_target, auth.uid());
end;
$mg$;

commit;

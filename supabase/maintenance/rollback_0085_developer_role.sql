-- ===========================================================================
-- ROLLBACK of migration 0085 (developer accounts + narrower Ministry removal power).
-- RESTORES the previous definitions of mg_has_permission (0010), mg_is_admin (0001), mg_member_action_target (0055),
-- mg_revoke_member (0027) and the three mg_admin_* account functions (0039), then DROPS the allowlist.
-- LOSES: the developer allowlist (re-run grant_developer.sql after re-applying). After this a Ministry administrator
-- can again remove any company's staff and any account. Not in supabase/migrations.
-- ===========================================================================
begin;
create or replace function public.mg_has_permission(p_permission text)
returns boolean
language sql
stable
security definer set search_path = public
as $mg$
  select coalesce(
    (select bool_or(per.permission = p_permission)
       from public.permissions per
      where per.role = (select p.role from public.mg_profile() p)),
    false)
$mg$;

create or replace function public.mg_is_admin()
returns boolean
language sql stable security definer set search_path = public
as $$ select coalesce((select role = 'admin' from public.mg_profile()), false) $$;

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
  if m.org_role = 'company_admin' and not public.mg_has_permission('organizations.write') then
    raise exception 'FORBIDDEN: only the Ministry manages company administrators';
  end if;
  return m;
end;
$mg$;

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
  if m.org_role = 'company_admin' and not public.mg_has_permission('organizations.write') then
    raise exception 'FORBIDDEN: only the Ministry manages company administrators';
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

create or replace function public.mg_admin_user_directory(
  p_query text default null, p_limit integer default 25, p_offset integer default 0)
returns table (user_id uuid, email text, name text, role text, company text,
               org_role text, member_id uuid, created_at timestamptz, removed boolean)
language plpgsql stable security definer set search_path = public
as $mg$
declare
  v_q text := nullif(btrim(coalesce(p_query, '')), '');
  v_like text;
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
     where v_q is null or p.email ilike v_like escape '\' or p.name ilike v_like escape '\'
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

drop function if exists public.mg_account_removal_allowed(uuid);
drop function if exists public.mg_is_own_company_admin(uuid);
drop function if exists public.mg_is_developer();
drop table if exists public.platform_developers;
commit;

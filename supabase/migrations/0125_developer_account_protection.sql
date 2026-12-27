-- ============================================================================
-- MINEGUARD LIBERIA — migration 0125: protect developer accounts
--
-- Every account listed in platform_developers (active OR revoked) cannot be deleted, anonymised, restricted or
-- demoted, and its grant cannot be revoked or removed, unless an owner-run script first sets
--   set local mg.developer_change_authorized = '1';
-- in the same transaction. Client sessions cannot set this. No grant or account is changed by this migration.
-- A developer also cannot remove, unverify or reassign their LAST verified second factor (a second one must be
-- verified first). The stored secret is not guarded: the Auth service may rewrite it, for example to re-encrypt it.
-- Idempotent. Rollback: supabase/maintenance/rollback_0125_developer_account_protection.sql
-- ============================================================================
begin;

create or replace function public.mg_guard_developer_account()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $mg$
begin
  if coalesce(current_setting('mg.developer_change_authorized', true), '') = '1' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  -- if 0085 has been rolled back there are no developers left to protect
  if to_regclass('public.platform_developers') is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_table_name = 'platform_developers' then
    if tg_op = 'DELETE' or (new.revoked_at is not null and old.revoked_at is null) or new.user_id <> old.user_id then
      raise exception 'PROTECTED: a developer grant is changed only by an authorized owner script';
    end if;
    return new;
  end if;
  -- profiles (a delete of the login cascades here, so it is refused too)
  if exists (select 1 from public.platform_developers d where d.user_id = old.id) then
    if tg_op = 'DELETE'
       or new.role is distinct from old.role
       or (new.deleted_at is not null and old.deleted_at is null)
       or (new.restricted_at is not null and old.restricted_at is null) then
      raise exception 'PROTECTED: a developer account cannot be deleted, restricted or demoted';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end
$mg$;
revoke all on function public.mg_guard_developer_account() from public, anon, authenticated;

create or replace function public.mg_guard_developer_factor()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $mg$
begin
  if coalesce(current_setting('mg.developer_change_authorized', true), '') <> '1'
     and to_regclass('public.platform_developers') is not null
     and old.status::text = 'verified'
     and (tg_op = 'DELETE' or new.status::text <> 'verified' or new.user_id <> old.user_id)
     and exists (select 1 from public.platform_developers d where d.user_id = old.user_id) then
    -- two removals at once must not both see "another factor remains"
    perform pg_advisory_xact_lock(hashtextextended('mg.developer_factor:' || old.user_id::text, 0));
    if not exists (select 1 from auth.mfa_factors f where f.user_id = old.user_id and f.id <> old.id and f.status::text = 'verified') then
      raise exception 'PROTECTED: a developer account keeps at least one verified second factor';
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end
$mg$;
revoke all on function public.mg_guard_developer_factor() from public, anon, authenticated;
-- auth.mfa_factors belongs to Supabase: postgres may ADD a trigger but not drop one, so create it only when missing
do $mg$
begin
  if not exists (select 1 from pg_trigger where tgname = 'mfa_factors_protect_developer' and tgrelid = 'auth.mfa_factors'::regclass) then
    create trigger mfa_factors_protect_developer before update or delete on auth.mfa_factors
      for each row execute function public.mg_guard_developer_factor();
  end if;
end
$mg$;

drop trigger if exists platform_developers_protect on public.platform_developers;
create trigger platform_developers_protect before update or delete on public.platform_developers
  for each row execute function public.mg_guard_developer_account();
drop trigger if exists profiles_protect_developer on public.profiles;
create trigger profiles_protect_developer before update or delete on public.profiles
  for each row execute function public.mg_guard_developer_account();

commit;

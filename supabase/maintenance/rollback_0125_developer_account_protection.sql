-- Removes the developer account protection added by 0125. Owner-run.
begin;
drop trigger if exists platform_developers_protect on public.platform_developers;
drop trigger if exists profiles_protect_developer on public.profiles;
drop function if exists public.mg_guard_developer_account();
commit;

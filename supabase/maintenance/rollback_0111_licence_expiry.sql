-- Rollback for migration 0111 (licence expiry). Run only if 0111 must be undone; the recorded dates are lost.
begin;
drop trigger if exists organizations_licence_expiry_guard on public.organizations;
drop function if exists public.mg_guard_licence_expiry();
drop function if exists public.mg_licence_expiry_sweep();
drop function if exists public.mg_licence_expiry_notify(uuid);
drop function if exists public.mg_licence_expiry_list();
drop function if exists public.mg_set_licence_expiry(uuid, date, text);
drop function if exists public.mg_licence_expiry_state(date);
drop function if exists public.mg_licence_warn_days();
delete from public.permissions where permission = 'licence_expiry.write';
alter table public.organizations drop column if exists licence_expires_on;
alter table public.organizations drop column if exists licence_expiry_changed_at;
alter table public.organizations drop column if exists licence_expiry_changed_by;
-- then restore mg_company_licence_status() from supabase/migrations/0067_grace_period_control.sql
commit;

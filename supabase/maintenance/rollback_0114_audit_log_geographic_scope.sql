-- ===========================================================================
-- ROLLBACK of migration 0114 (audit_log geographic scope). Not in supabase/migrations.
-- WARNING: restores the VULNERABLE 0010 policy (audit.read only, no geographic scope). Use only if 0114 breaks legitimate
-- access and a corrected migration is not ready; re-apply a fixed version promptly.
-- Then remove the history row:  delete from supabase_migrations.schema_migrations where version = '0114';
-- ===========================================================================
begin;
drop policy if exists "audit staff read" on public.audit_log;
create policy "audit staff read" on public.audit_log
  for select using (public.mg_has_permission('audit.read'));
drop function if exists public.mg_audit_entry_in_scope(text, text, jsonb);
drop function if exists public.mg_audit_geo_in_scope(text, text, jsonb);
drop function if exists public.mg_audit_row_site(text, text);
drop function if exists public.mg_audit_visible_sites();
drop function if exists public.mg_audit_is_nongeographic(text);
drop function if exists public.mg_audit_caller_mode();
commit;

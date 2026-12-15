-- ===========================================================================
-- ROLLBACK of migration 0106 (incident status controlled by the company). Not in supabase/migrations.
-- Restores the 0060 guard (Ministry staff set incident status; operators cannot) and drops the company RPC.
-- No data is touched: statuses set by companies while 0106 was live stay as they are.
-- After this, remove the history row:
--   delete from supabase_migrations.schema_migrations where version = '0106';
-- ===========================================================================
begin;

drop function if exists public.mg_set_incident_status(uuid, text);

create or replace function public.mg_guard_incident_update()
returns trigger
language plpgsql
security definer set search_path = public
as $mg$
begin
  if public.mg_is_staff() then return new; end if;
  -- Operators may file incidents at their own sites; nothing else changes.
  if (select role from public.mg_profile()) = 'operator'
     and public.mg_can_access_site(new.site_id)
     and new.status = old.status then
    return new;
  end if;
  raise exception 'FORBIDDEN: staff required for incident status changes';
end;
$mg$;

revoke all on function public.mg_guard_incident_update() from public, anon, authenticated;

commit;

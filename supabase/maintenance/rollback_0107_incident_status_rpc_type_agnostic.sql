-- ===========================================================================
-- ROLLBACK of migration 0107. Not in supabase/migrations.
-- Restores the 0106 body of mg_set_incident_status (which only works where the status enum is named incident_state).
-- Remove the history row afterwards:  delete from supabase_migrations.schema_migrations where version = '0107';
-- ===========================================================================
begin;

create or replace function public.mg_set_incident_status(p_incident uuid, p_status text)
returns text
language plpgsql
security definer set search_path = public
as $mg$
declare
  v_inc public.incidents;
  v_org uuid;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if p_status is null or p_status not in ('reported', 'investigating', 'closed') then
    raise exception 'INVALID: status must be reported, investigating or closed';
  end if;
  select * into v_inc from public.incidents where id = p_incident for update;
  if not found then raise exception 'NOT_FOUND: incident not found'; end if;
  select s.organization_id into v_org from public.sites s where s.id = v_inc.site_id;
  if v_org is null or not public.mg_is_company_admin(v_org) then
    raise exception 'FORBIDDEN: only the company administrator can change an incident status';
  end if;
  if v_inc.status::text = p_status then return p_status; end if;
  update public.incidents set status = p_status::incident_state where id = p_incident;
  return p_status;
end;
$mg$;

revoke all on function public.mg_set_incident_status(uuid, text) from public, anon;
grant execute on function public.mg_set_incident_status(uuid, text) to authenticated;

commit;

-- ============================================================================
-- MINEGUARD LIBERIA — migration 0107: make mg_set_incident_status independent of the status enum's name
--
-- WHY
--   0106's function cast the new status to `incident_state` (the name 0001 gives the enum). On production that enum is
--   named `incident_status`, so every call failed with `type "incident_state" does not exist` and no company
--   administrator could change a status. The function now writes the status as an untyped literal, which Postgres
--   coerces to whatever enum the column really uses, so it works on both lineages.
--
-- Same behaviour as 0106 otherwise (company administrator of the owning company only; validated status; no-op when
-- unchanged; audited by the row audit trigger). No data is touched. Idempotent. One transaction.
-- Rollback: supabase/maintenance/rollback_0107_incident_status_rpc_type_agnostic.sql
-- ============================================================================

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

  if v_inc.status::text = p_status then return p_status; end if;  -- nothing to change, nothing to audit

  -- A quoted literal is untyped, so it takes the column's own enum type whatever that type is called here.
  -- p_status is one of the three values checked above, so nothing user-supplied reaches the statement.
  execute format('update public.incidents set status = %L where id = %L', p_status, p_incident);
  return p_status;
end;
$mg$;

revoke all on function public.mg_set_incident_status(uuid, text) from public, anon;
grant execute on function public.mg_set_incident_status(uuid, text) to authenticated;

commit;

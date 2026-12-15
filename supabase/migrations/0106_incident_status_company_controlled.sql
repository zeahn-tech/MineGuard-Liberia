-- ============================================================================
-- MINEGUARD LIBERIA — migration 0106: a company's incident status is decided by that company
--
-- WHY
--   An incident report belongs to the company that filed it. The Ministry reads it and, where something needs
--   correcting, writes to the company through the channels that already exist (Ministry notices, corrective
--   actions). Until now the database let Ministry staff (admin / supervisor / inspector) set the status and let nobody
--   at the company do so. This migration reverses that.
--
-- WHAT CHANGES
--   A. mg_guard_incident_update()   an incident's status can be changed ONLY by an active administrator of the
--                                   (approved) company that owns the incident's site, and in that change nothing else
--                                   on the row may differ. Ministry roles can no longer change it. Every other
--                                   update keeps today's rule (Ministry staff, and operators who change nothing).
--   B. mg_set_incident_status()     the one write path for that change: company administrator only, validated status,
--                                   no-op when unchanged, audited by the existing row audit trigger.
--
-- NOT CHANGED
--   * Existing statuses stay exactly as they are (no data is touched).
--   * Row-level security is not widened: a company user still has no direct UPDATE on incidents; only the RPC reaches
--     the row, and the guard re-checks the caller.
--   * Reading incidents (list, record, counts, map) is unchanged.
--
-- Idempotent. One transaction. Rollback: supabase/maintenance/rollback_0106_incident_status_company_controlled.sql
-- ============================================================================

begin;

-- A. guard -------------------------------------------------------------------------------------
create or replace function public.mg_guard_incident_update()
returns trigger
language plpgsql
security definer set search_path = public
as $mg$
declare
  v_org uuid;
begin
  if new.status is distinct from old.status then
    select s.organization_id into v_org from public.sites s where s.id = old.site_id;
    if v_org is null or not public.mg_is_company_admin(v_org) then
      raise exception 'FORBIDDEN: only the company administrator can change an incident status';
    end if;
    -- A status change carries nothing else: every other column must be as it was
    -- (the touch trigger's own bookkeeping columns excepted).
    if (to_jsonb(new) - 'status' - 'updated_at' - 'updated_by' - 'row_version')
       is distinct from (to_jsonb(old) - 'status' - 'updated_at' - 'updated_by' - 'row_version') then
      raise exception 'FORBIDDEN: a status change cannot also edit the incident';
    end if;
    return new;
  end if;

  -- Status untouched: the rule that applied before this migration.
  if public.mg_is_staff() then return new; end if;
  -- Operators may file incidents at their own sites; nothing else changes.
  if (select role from public.mg_profile()) = 'operator'
     and public.mg_can_access_site(new.site_id) then
    return new;
  end if;
  raise exception 'FORBIDDEN: staff required to update an incident';
end;
$mg$;

revoke all on function public.mg_guard_incident_update() from public, anon, authenticated;

-- B. the write path ----------------------------------------------------------------------------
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

  update public.incidents set status = p_status::incident_state where id = p_incident;
  return p_status;
end;
$mg$;

revoke all on function public.mg_set_incident_status(uuid, text) from public, anon;
grant execute on function public.mg_set_incident_status(uuid, text) to authenticated;

commit;

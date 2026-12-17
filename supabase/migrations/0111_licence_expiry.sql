-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0111: licence EXPIRY date, Ministry entry, 30-day warning.
--
-- WHY
--   The database stored only the licence NUMBER (and a platform-wide grace deadline for companies without
--   one). Nothing recorded when a licence ends, so nobody could be warned. The owner asked for:
--     * the Ministry administrator, the registrar and the Ministry supervisor can record the date;
--     * a warning 30 days before the expiry day.
--
-- WHAT THIS ADDS
--   A. organizations.licence_expires_on (the LAST day the licence is valid, inclusive) with who/when columns.
--      A guard trigger refuses any write that does not come through mg_set_licence_expiry (service/owner
--      scripts, which have no signed-in user, are not blocked).
--   B. permission licence_expiry.write for exactly: admin, registrar, supervisor.
--   C. mg_set_licence_expiry(org, date, reason): permission check, the company must already have a licence
--      number, a plausible date window, a reason (5-300 chars) when an existing date is changed or cleared,
--      an audit_log row, and an immediate warning if the new date is already inside the window.
--   D. mg_licence_expiry_list(): the companies with their licence number and expiry, for the three roles
--      (they cannot read the organizations table directly, and this does not widen that).
--   E. the 30-day warning: mg_licence_expiry_sweep() notifies the company administrators and the Ministry
--      administrators / registrars once per company per expiry date and phase ('soon' from 30 days before the
--      last valid day, 'expired' the day after). Idempotent (mg_notify's unique key). Run it daily with the
--      optional pg_cron sample in supabase/cron/licence-expiry-sweep.sql; the screens compute the same state
--      live, so the warning is visible even if the schedule is never created.
--   F. mg_company_licence_status() also returns expires_on / expiry_state / expiry_days_left (existing keys
--      unchanged).
--
-- NOT CHANGED: the licence number rules, the grace period, who may change a licence number.
-- Idempotent. Not applied by the PR. ROLLBACK: supabase/maintenance/rollback_0111_licence_expiry.sql.
-- ===========================================================================
begin;

-- A. data ------------------------------------------------------------------------------------------------
alter table public.organizations add column if not exists licence_expires_on date;
alter table public.organizations add column if not exists licence_expiry_changed_at timestamptz;
alter table public.organizations add column if not exists licence_expiry_changed_by uuid;

create or replace function public.mg_guard_licence_expiry()
returns trigger language plpgsql security definer set search_path = public as $mg$
begin
  if auth.uid() is not null
     and coalesce(current_setting('mg.licence_expiry_set', true), '') <> '1'
     and (tg_op = 'INSERT' and new.licence_expires_on is not null
          or tg_op = 'UPDATE' and (new.licence_expires_on is distinct from old.licence_expires_on
                                   or new.licence_expiry_changed_at is distinct from old.licence_expiry_changed_at
                                   or new.licence_expiry_changed_by is distinct from old.licence_expiry_changed_by)) then
    raise exception 'FORBIDDEN: the licence expiry date is recorded through the Ministry licence expiry screen only';
  end if;
  return new;
end;
$mg$;
revoke all on function public.mg_guard_licence_expiry() from public, anon, authenticated;
drop trigger if exists organizations_licence_expiry_guard on public.organizations;
create trigger organizations_licence_expiry_guard
  before insert or update on public.organizations
  for each row execute function public.mg_guard_licence_expiry();

-- B. permission --------------------------------------------------------------------------------------------
insert into public.permissions (role, permission) values
  ('admin',      'licence_expiry.write'),
  ('registrar',  'licence_expiry.write'),
  ('supervisor', 'licence_expiry.write')
on conflict (role, permission) do nothing;

-- shared definitions ----------------------------------------------------------------------------------------
-- THE WARNING WINDOW, in days before the last valid day. Change it here only (and LICENCE_WARN_DAYS in src/lib/licence.ts).
create or replace function public.mg_licence_warn_days() returns integer language sql immutable as $mg$ select 30 $mg$;

create or replace function public.mg_licence_expiry_state(p_expires date)
returns text language sql stable as $mg$
  select case
    when p_expires is null then 'none'
    when p_expires < current_date then 'expired'
    when p_expires - current_date <= public.mg_licence_warn_days() then 'expiring_soon'
    else 'valid' end
$mg$;

-- E. warnings -----------------------------------------------------------------------------------------------
create or replace function public.mg_licence_expiry_notify(p_org uuid)
returns void language plpgsql security definer set search_path = public as $mg$
declare
  o record; v_state text; v_phase text; v_title text; v_body text; v_sev text; r record; v_exp text;
begin
  select id, name, status, licence_expires_on into o from public.organizations where id = p_org;
  if not found or o.licence_expires_on is null then return; end if;
  v_state := public.mg_licence_expiry_state(o.licence_expires_on);
  if v_state not in ('expiring_soon', 'expired') then return; end if;
  v_phase := case v_state when 'expired' then 'expired' else 'soon' end;
  v_exp := to_char(o.licence_expires_on, 'YYYY-MM-DD');
  v_sev := case v_state when 'expired' then 'urgent' else 'warning' end;
  v_title := case v_state when 'expired' then 'Licence expired' else 'Licence expires soon' end;

  -- the company's administrators
  v_body := case v_state
    when 'expired' then 'The licence on record for ' || o.name || ' expired on ' || v_exp || '. Contact the Ministry registrar to renew it and have the new date recorded.'
    else 'The licence on record for ' || o.name || ' is valid until ' || v_exp || '. Renew it with the Ministry before then and ask the registrar to record the new date.' end;
  for r in
    select m.user_id from public.organization_members m
      join public.profiles pr on pr.id = m.user_id and pr.deleted_at is null
     where m.organization_id = o.id and m.org_role = 'company_admin' and m.status = 'active'
  loop
    perform public.mg_notify(r.user_id, 'licence-exp:' || o.id::text || ':' || v_exp || ':' || v_phase, 'org_status', v_sev,
      v_title, v_body, '/operate/company');
  end loop;

  -- the Ministry people who keep the register
  v_body := case v_state
    when 'expired' then o.name || '''s licence expired on ' || v_exp || '. Follow up with the company and record the renewed date.'
    else o.name || '''s licence is valid until ' || v_exp || '. Remind the company to renew, then record the new date.' end;
  for r in
    select pr.id, pr.role from public.profiles pr
     where pr.role in ('admin', 'registrar') and pr.deleted_at is null
  loop
    perform public.mg_notify(r.id, 'licence-exp:' || o.id::text || ':' || v_exp || ':' || v_phase, 'org_status', v_sev,
      v_title || ': ' || o.name, v_body, case when r.role = 'registrar' then '/registry/licences' else '/portal/licences' end);
  end loop;
end;
$mg$;
revoke all on function public.mg_licence_expiry_notify(uuid) from public, anon, authenticated;

create or replace function public.mg_licence_expiry_sweep()
returns integer language plpgsql security definer set search_path = public as $mg$
declare r record; n integer := 0;
begin
  for r in
    select id from public.organizations
     where licence_expires_on is not null and status = 'approved'
       and licence_expires_on - current_date <= public.mg_licence_warn_days()
  loop
    perform public.mg_licence_expiry_notify(r.id);
    n := n + 1;
  end loop;
  return n;
end;
$mg$;
revoke all on function public.mg_licence_expiry_sweep() from public, anon, authenticated;

-- C. the one way to record the date ---------------------------------------------------------------------------
create or replace function public.mg_set_licence_expiry(p_org uuid, p_expires date, p_reason text default null)
returns void language plpgsql security definer set search_path = public as $mg$
declare
  v_actor uuid := auth.uid();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  o record; v_who text;
begin
  if v_actor is null or not public.mg_has_permission('licence_expiry.write') then
    raise exception 'FORBIDDEN: only the Ministry administrator, registrar or supervisor can record a licence expiry date';
  end if;
  select id, name, licence_number, licence_expires_on into o from public.organizations where id = p_org for update;
  if not found then raise exception 'NOT_FOUND: company'; end if;
  if o.licence_number is null then
    raise exception 'NO_LICENCE: record the licence number first; an expiry date belongs to a licence';
  end if;
  if p_expires is not null and (p_expires < current_date - 1825 or p_expires > current_date + 7300) then
    raise exception 'INVALID_DATE: the expiry date must be within the last 5 years and the next 20 years';
  end if;
  if o.licence_expires_on is not null and p_expires is distinct from o.licence_expires_on
     and (v_reason is null or char_length(v_reason) < 5 or char_length(v_reason) > 300) then
    raise exception 'REASON_REQUIRED: changing or clearing an existing expiry date needs a reason of 5 to 300 characters'
      using errcode = '22023';
  end if;
  if p_expires is not distinct from o.licence_expires_on then return; end if;

  perform set_config('mg.licence_expiry_set', '1', true);
  update public.organizations
     set licence_expires_on = p_expires, licence_expiry_changed_at = now(), licence_expiry_changed_by = v_actor
   where id = p_org;
  perform set_config('mg.licence_expiry_set', '', true);

  select coalesce(p.email, p.name, 'a Ministry user') into v_who from public.profiles p where p.id = v_actor;
  insert into public.audit_log (actor_id, actor_label, action, entity_type, entity_id, summary, details)
  values (v_actor, coalesce(v_who, 'a Ministry user'), 'organization.licence_expiry', 'organization', p_org::text,
          'Licence expiry for ' || o.name || ' changed from ' || coalesce(to_char(o.licence_expires_on, 'YYYY-MM-DD'), 'not recorded')
            || ' to ' || coalesce(to_char(p_expires, 'YYYY-MM-DD'), 'not recorded'),
          jsonb_build_object('before', o.licence_expires_on, 'after', p_expires, 'reason', v_reason));

  perform public.mg_licence_expiry_notify(p_org);   -- already inside the window? say so now, once
end;
$mg$;

-- D. the register view -----------------------------------------------------------------------------------------
create or replace function public.mg_licence_expiry_list()
returns jsonb language plpgsql stable security definer set search_path = public as $mg$
begin
  if auth.uid() is null or not public.mg_has_permission('licence_expiry.write') then
    raise exception 'FORBIDDEN: only the Ministry administrator, registrar or supervisor can see the licence expiry register';
  end if;
  return coalesce((
    select jsonb_agg(x order by x->>'sort_key', x->>'name') from (
      select jsonb_build_object(
        'organization_id', o.id,
        'name', o.name,
        'status', o.status,
        'licence_number', o.licence_number,
        'expires_on', to_char(o.licence_expires_on, 'YYYY-MM-DD'),
        'days_left', case when o.licence_expires_on is null then null else o.licence_expires_on - current_date end,
        'state', public.mg_licence_expiry_state(o.licence_expires_on),
        'changed_at', o.licence_expiry_changed_at,
        'sort_key', case public.mg_licence_expiry_state(o.licence_expires_on)
                      when 'expired' then '1' when 'expiring_soon' then '2' when 'valid' then '4' else '3' end
      ) as x
      from (select * from public.organizations where licence_number is not null order by name limit 2000) o
    ) s), '[]'::jsonb);
end;
$mg$;

-- F. the company administrator's own status (existing keys unchanged, expiry added) ------------------------------------
create or replace function public.mg_company_licence_status()
returns jsonb language plpgsql stable security definer set search_path = public as $mg$
declare
  v_org uuid; v_name text; v_licence text; v_expires date; v_until date; v_active boolean; v_state text;
begin
  if auth.uid() is null then
    raise exception 'FORBIDDEN: sign in as a company administrator to see the licence status';
  end if;
  select o.id, o.name, o.licence_number, o.licence_expires_on into v_org, v_name, v_licence, v_expires
    from public.organization_members m
    join public.organizations o on o.id = m.organization_id
   where m.user_id = auth.uid() and m.org_role = 'company_admin' and m.status = 'active' and o.status = 'approved'
   order by o.name, o.id
   limit 1;
  if v_org is null then
    raise exception 'FORBIDDEN: only an active company administrator can see the company licence status';
  end if;
  v_until := public.mg_licence_grace_until();
  v_active := coalesce(v_until >= current_date, false);
  v_state := case when v_licence is not null then 'licensed' when v_active then 'grace_active' else 'grace_ended' end;
  return jsonb_build_object(
    'organization_id', v_org,
    'organization_name', v_name,
    'has_licence', v_licence is not null,
    'licence_number', v_licence,
    'state', v_state,
    'until', case when v_licence is null and v_active then to_char(v_until, 'YYYY-MM-DD') else null end,
    'days_left', case when v_licence is null and v_active then v_until - current_date else null end,
    'expires_on', to_char(v_expires, 'YYYY-MM-DD'),
    'expiry_state', public.mg_licence_expiry_state(v_expires),
    'expiry_days_left', case when v_expires is null then null else v_expires - current_date end);
end;
$mg$;

-- grants: signed-in callers only; each function authorizes inside --------------------------------------------------
revoke all on function public.mg_set_licence_expiry(uuid, date, text) from public, anon, authenticated;
revoke all on function public.mg_licence_expiry_list() from public, anon, authenticated;
revoke all on function public.mg_licence_warn_days() from public, anon, authenticated;
revoke all on function public.mg_licence_expiry_state(date) from public, anon, authenticated;
revoke all on function public.mg_company_licence_status() from public, anon, authenticated;
grant execute on function public.mg_set_licence_expiry(uuid, date, text) to authenticated;
grant execute on function public.mg_licence_expiry_list() to authenticated;
grant execute on function public.mg_company_licence_status() to authenticated;

commit;

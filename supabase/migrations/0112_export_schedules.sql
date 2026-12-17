-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0112: scheduled CSV exports, delivered by email.
--
-- OWNER DECISION (Dec 2026): Ministry staff can schedule exports; the delivery channel is EMAIL.
--
-- WHAT THIS ADDS (and the safety choices that shape it)
--   * export_schedules: one row per schedule. RLS is ON with NO policies and clients have NO table grants: every client
--     operation goes through four SECURITY DEFINER functions below, so a person can only ever see and change their own.
--   * Two reports, both built on the server from existing, already-authorised sources:
--       company_oversight  — the national oversight summary (name, status, sites, open and overdue actions, incidents
--                            in 30 days, last inspection). ADMINISTRATORS ONLY: the underlying function respects row-level
--                            scope, and a server-side run cannot reproduce a county-scoped view, so it is not offered to
--                            scoped roles. (The risk-score and worker-report columns of the on-screen export are computed
--                            in the app and are not part of the emailed file.)
--       licence_expiry     — the register of licence numbers and expiry dates: administrators, registrars and supervisors
--                            (permission licence_expiry.write, 0111).
--   * THE FILE GOES ONLY TO THE SCHEDULE OWNER'S OWN SIGN-IN EMAIL. There is no recipient field, so a schedule cannot be used
--     to send company data to an arbitrary address.
--   * Runs at 06:00 UTC (Liberia time) weekly (a chosen weekday) or monthly (a chosen day 1-28). At most 5 schedules each.
--   * Every run re-checks that the owner is still active and still allowed that report; if not, the schedule is switched off
--     with a visible reason instead of sending.
--   * Delivery is done by the export-email Edge Function (a scheduler calls it with a shared secret). It claims due schedules
--     with mg_export_claim_due (SKIP LOCKED, next run advanced up front, so a failure never loops), builds each file with
--     mg_export_build, sends it, and records the outcome with mg_export_report_result. Those three are service_role only.
--   * Nothing is sent until the owner deploys the function, sets the email secrets and creates the cron job (docs/32).
--
-- Idempotent. Not applied by the PR. ROLLBACK: supabase/maintenance/rollback_0112_export_schedules.sql.
-- ===========================================================================
begin;

create table if not exists public.export_schedules (
  id          uuid primary key default gen_random_uuid(),
  owner_id    uuid not null references public.profiles(id) on delete cascade,
  report      text not null check (report in ('company_oversight', 'licence_expiry')),
  frequency   text not null check (frequency in ('weekly', 'monthly')),
  weekday     smallint check (weekday between 1 and 7),      -- ISO: 1 = Monday ... 7 = Sunday
  month_day   smallint check (month_day between 1 and 28),
  enabled     boolean not null default true,
  next_run_at timestamptz not null,
  last_run_at timestamptz,
  last_status text check (last_status in ('sending', 'sent', 'failed', 'blocked')),
  last_error  text,
  created_at  timestamptz not null default now(),
  constraint export_schedules_shape check (
    (frequency = 'weekly' and weekday is not null and month_day is null)
    or (frequency = 'monthly' and month_day is not null and weekday is null))
);
create unique index if not exists export_schedules_one_per_slot
  on public.export_schedules (owner_id, report, frequency, coalesce(weekday, 0), coalesce(month_day, 0));
create index if not exists export_schedules_due on public.export_schedules (next_run_at) where enabled;

alter table public.export_schedules enable row level security;
revoke all on table public.export_schedules from public, anon, authenticated;

-- the next 06:00 UTC occurrence strictly after p_from -----------------------------------------------------------
create or replace function public.mg_export_next_run(p_frequency text, p_weekday integer, p_month_day integer, p_from timestamptz)
returns timestamptz language plpgsql immutable set search_path = public as $mg$
declare day0 date := (p_from at time zone 'utc')::date; c timestamptz; i integer;
begin
  if p_frequency = 'weekly' then
    for i in 0..7 loop
      c := ((day0 + i)::timestamp + interval '6 hours') at time zone 'utc';
      if c > p_from and extract(isodow from (day0 + i)) = p_weekday then return c; end if;
    end loop;
  else
    for i in 0..2 loop
      c := ((date_trunc('month', day0::timestamp) + make_interval(months => i) + make_interval(days => p_month_day - 1)) + interval '6 hours') at time zone 'utc';
      if c > p_from then return c; end if;
    end loop;
  end if;
  raise exception 'INVALID: could not work out the next run';
end;
$mg$;
revoke all on function public.mg_export_next_run(text, integer, integer, timestamptz) from public, anon, authenticated;

-- who may schedule which report (by profile, so it also works for the server-side run) ----------------------------------
create or replace function public.mg_export_report_allowed(p_user uuid, p_report text)
returns boolean language sql stable security definer set search_path = public as $mg$
  select exists (
    select 1 from public.profiles p
     where p.id = p_user and p.deleted_at is null
       and ( (p_report = 'company_oversight' and p.role = 'admin')
          or (p_report = 'licence_expiry' and exists (
                select 1 from public.permissions x where x.role = p.role and x.permission = 'licence_expiry.write'))))
$mg$;
revoke all on function public.mg_export_report_allowed(uuid, text) from public, anon, authenticated;

-- client functions -----------------------------------------------------------------------------------------------------
create or replace function public.mg_export_schedules_mine()
returns jsonb language plpgsql stable security definer set search_path = public as $mg$
begin
  if auth.uid() is null then raise exception 'FORBIDDEN: sign in'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', s.id, 'report', s.report, 'frequency', s.frequency, 'weekday', s.weekday, 'month_day', s.month_day,
      'enabled', s.enabled, 'next_run_at', s.next_run_at, 'last_run_at', s.last_run_at,
      'last_status', s.last_status, 'last_error', s.last_error) order by s.created_at)
      from public.export_schedules s where s.owner_id = auth.uid()), '[]'::jsonb);
end;
$mg$;

create or replace function public.mg_export_schedule_save(p_report text, p_frequency text, p_weekday integer, p_month_day integer)
returns uuid language plpgsql security definer set search_path = public as $mg$
declare v_id uuid; v_actor uuid := auth.uid(); v_who text;
begin
  if v_actor is null then raise exception 'FORBIDDEN: sign in'; end if;
  if not public.mg_export_report_allowed(v_actor, p_report) then
    raise exception 'FORBIDDEN: your role cannot schedule this report';
  end if;
  if p_frequency not in ('weekly', 'monthly') then raise exception 'INVALID: choose weekly or monthly'; end if;
  if p_frequency = 'weekly' and (p_weekday is null or p_weekday not between 1 and 7) then raise exception 'INVALID: choose a weekday'; end if;
  if p_frequency = 'monthly' and (p_month_day is null or p_month_day not between 1 and 28) then raise exception 'INVALID: choose a day of the month between 1 and 28'; end if;
  if (select count(*) from public.export_schedules where owner_id = v_actor) >= 5 then
    raise exception 'LIMIT: you can keep at most 5 scheduled exports; delete one first';
  end if;
  begin
    insert into public.export_schedules (owner_id, report, frequency, weekday, month_day, next_run_at)
    values (v_actor, p_report, p_frequency,
            case when p_frequency = 'weekly' then p_weekday end, case when p_frequency = 'monthly' then p_month_day end,
            public.mg_export_next_run(p_frequency, p_weekday, p_month_day, now()))
    returning id into v_id;
  exception when unique_violation then
    raise exception 'DUPLICATE: you already have that schedule';
  end;
  select coalesce(p.email, p.name, 'a Ministry user') into v_who from public.profiles p where p.id = v_actor;
  insert into public.audit_log (actor_id, actor_label, action, entity_type, entity_id, summary, details)
  values (v_actor, v_who, 'export_schedule.create', 'export_schedule', v_id::text,
          'Scheduled export created: ' || p_report || ' (' || p_frequency || ')',
          jsonb_build_object('report', p_report, 'frequency', p_frequency, 'weekday', p_weekday, 'month_day', p_month_day));
  return v_id;
end;
$mg$;

create or replace function public.mg_export_schedule_set_enabled(p_id uuid, p_enabled boolean)
returns void language plpgsql security definer set search_path = public as $mg$
declare s public.export_schedules;
begin
  if auth.uid() is null then raise exception 'FORBIDDEN: sign in'; end if;
  select * into s from public.export_schedules where id = p_id and owner_id = auth.uid() for update;
  if not found then raise exception 'NOT_FOUND: schedule'; end if;
  if p_enabled and not public.mg_export_report_allowed(auth.uid(), s.report) then
    raise exception 'FORBIDDEN: your role cannot schedule this report';
  end if;
  update public.export_schedules
     set enabled = p_enabled,
         next_run_at = case when p_enabled then public.mg_export_next_run(s.frequency, s.weekday, s.month_day, now()) else s.next_run_at end,
         last_status = case when p_enabled and s.last_status = 'blocked' then null else s.last_status end,
         last_error = case when p_enabled then null else s.last_error end
   where id = p_id;
end;
$mg$;

create or replace function public.mg_export_schedule_delete(p_id uuid)
returns void language plpgsql security definer set search_path = public as $mg$
declare v_who text;
begin
  if auth.uid() is null then raise exception 'FORBIDDEN: sign in'; end if;
  delete from public.export_schedules where id = p_id and owner_id = auth.uid();
  if not found then raise exception 'NOT_FOUND: schedule'; end if;
  select coalesce(p.email, p.name, 'a Ministry user') into v_who from public.profiles p where p.id = auth.uid();
  insert into public.audit_log (actor_id, actor_label, action, entity_type, entity_id, summary, details)
  values (auth.uid(), v_who, 'export_schedule.delete', 'export_schedule', p_id::text, 'Scheduled export deleted', '{}'::jsonb);
end;
$mg$;

-- server-side functions: service_role ONLY (called by the export-email Edge Function) -------------------------------------
create or replace function public.mg_export_claim_due(p_limit integer default 20)
returns jsonb language plpgsql security definer set search_path = public as $mg$
declare r record; out jsonb := '[]'::jsonb; v_email text;
begin
  for r in
    select * from public.export_schedules
     where enabled and next_run_at <= now()
     order by next_run_at
     limit greatest(1, least(coalesce(p_limit, 20), 50))
     for update skip locked
  loop
    -- advance FIRST: whatever happens next, this slot never runs twice and a failure never loops every tick
    update public.export_schedules
       set next_run_at = public.mg_export_next_run(r.frequency, r.weekday, r.month_day, greatest(now(), r.next_run_at)),
           last_run_at = now(), last_status = 'sending', last_error = null
     where id = r.id;
    select u.email into v_email from auth.users u where u.id = r.owner_id;
    out := out || jsonb_build_array(jsonb_build_object('schedule_id', r.id, 'owner_id', r.owner_id, 'email', v_email, 'report', r.report));
  end loop;
  return out;
end;
$mg$;

create or replace function public.mg_export_build(p_schedule_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $mg$
declare s public.export_schedules; v_cols jsonb; v_rows jsonb; v_name text;
begin
  select * into s from public.export_schedules where id = p_schedule_id;
  if not found then return jsonb_build_object('blocked', true, 'reason', 'The schedule no longer exists.'); end if;
  if not public.mg_export_report_allowed(s.owner_id, s.report) then
    update public.export_schedules set enabled = false, last_status = 'blocked',
           last_error = 'The owner is no longer allowed to receive this report.' where id = s.id;
    return jsonb_build_object('blocked', true, 'reason', 'The owner is no longer allowed to receive this report.');
  end if;
  -- run the SAME authorised functions the screens use, as the schedule's owner
  perform set_config('request.jwt.claims', jsonb_build_object('sub', s.owner_id, 'role', 'authenticated')::text, true);

  if s.report = 'company_oversight' then
    v_name := 'company-oversight';
    v_cols := '["Company","Status","Sites","Open actions","Overdue actions","Incidents (30 days)","Last inspection"]'::jsonb;
    select coalesce(jsonb_agg(jsonb_build_array(x.name, x.status, x.sites, x.open_actions, x.overdue_actions, x.incidents_30d,
                                                 coalesce(to_char(x.last_inspection at time zone 'utc', 'YYYY-MM-DD'), ''))), '[]'::jsonb)
      into v_rows from public.mg_company_oversight() x;
  else
    v_name := 'licence-expiry';
    v_cols := '["Company","Status","Licence number","Last valid day","State","Days left"]'::jsonb;
    select coalesce(jsonb_agg(jsonb_build_array(e->>'name', e->>'status', e->>'licence_number', coalesce(e->>'expires_on', ''),
                                                 e->>'state', coalesce(e->>'days_left', ''))), '[]'::jsonb)
      into v_rows from jsonb_array_elements(public.mg_licence_expiry_list()) e;
  end if;
  perform set_config('request.jwt.claims', '', true);
  return jsonb_build_object('blocked', false, 'filename', v_name || '-' || to_char(now() at time zone 'utc', 'YYYY-MM-DD') || '.csv',
                            'columns', v_cols, 'rows', v_rows);
end;
$mg$;

create or replace function public.mg_export_report_result(p_schedule_id uuid, p_ok boolean, p_error text default null)
returns void language sql security definer set search_path = public as $mg$
  update public.export_schedules
     set last_status = case when p_ok then 'sent' else 'failed' end,
         last_error = case when p_ok then null else left(coalesce(p_error, 'The email could not be sent.'), 300) end
   where id = p_schedule_id and last_status = 'sending'
$mg$;

-- grants -------------------------------------------------------------------------------------------------------------------
do $$
declare f text;
begin
  foreach f in array array[
    'mg_export_schedules_mine()', 'mg_export_schedule_save(text, text, integer, integer)',
    'mg_export_schedule_set_enabled(uuid, boolean)', 'mg_export_schedule_delete(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
  foreach f in array array[
    'mg_export_claim_due(integer)', 'mg_export_build(uuid)', 'mg_export_report_result(uuid, boolean, text)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

commit;

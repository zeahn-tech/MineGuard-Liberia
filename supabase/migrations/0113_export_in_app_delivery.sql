-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0113 — scheduled exports delivered IN THE APP (notification bell + push), as an alternative to email.
--
-- WHY: migration 0112 delivers scheduled CSV exports only by email, which needs a verified sending domain and a mail provider.
-- This adds a second delivery channel that needs neither: the schedule owner gets a notification in the app (and, if they have
-- allowed it, a push message), and downloads the file from inside the signed-in app. Email delivery is unchanged and stays available.
--
-- WHAT THIS ADDS (and the safety choices that shape it)
--   * export_schedules.delivery: 'email' (the default; every existing schedule keeps it) or 'in_app'. Existing rows are untouched.
--   * NOTHING IS STORED OR SENT OUTSIDE THE APP. The notification says only that an export is ready. The CSV is built at the
--     moment the owner opens it (mg_export_download), from the latest data, with the same authorised report functions the email
--     uses, run as the owner. Push is CONTENT-FREE like every general push: the device shows fixed wording and the sign-in-gated
--     /portal entry; no report name, company, figure or file ever travels through the push service.
--   * mg_export_download(schedule): the OWNER only, for their own in-app schedules only, re-checks at every call that the account is
--     active and still allowed that report, is written to the audit log (who downloaded what, when), and is limited to 6 per minute.
--   * mg_export_notify_sweep(): the in-app counterpart of the email sweep. It claims due in-app schedules (SKIP LOCKED, next run
--     advanced up front, so a failure never loops and a slot never runs twice), re-checks the owner (a person who is no longer allowed
--     the report has the schedule switched off with a visible reason), and creates one notification per schedule per run day
--     (idempotent: key 'export:<schedule>:<YYYY-MM-DD>'). It calls a database function directly: no HTTP, no secret, no provider.
--   * mg_export_claim_due() (used by the email function) now claims ONLY 'email' schedules, so the two channels never collide.
--   * PUSH: one more general push category, 'export_ready' (the fourteenth), through the same pipeline, rate limit, expiry and
--     delivery-time eligibility check as the others, plus one audience rule: the schedule must still be an enabled in-app schedule
--     of that person, who must still be allowed the report. DEFAULT ON for a person who chooses in-app delivery (their own later
--     choice is never overwritten); a device still has to be subscribed.
--   * mg_export_schedule_save gains a fifth argument, p_delivery, DEFAULT 'email', so a caller that sends four arguments behaves
--     exactly as before.
--
-- Additive: migration 0112 is not modified (the functions it defined are replaced here, as the repository's rules require).
-- Idempotent. Not scheduled by the PR: see supabase/cron/export-notify-sweep.sql.
-- Rollback: supabase/maintenance/rollback_0113_export_in_app_delivery.sql
-- ===========================================================================
begin;

-- notification kind and push category -------------------------------------------------------------------------------------
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('ca_deadline','ca_decision','report_status',
                  'org_invitation','org_request','org_decision','org_role','org_status',
                  'org_site_request','worker_voice','inspection_assignment','inspection_decision','ministry_notice','help_ticket','export_ready'));
-- link_to already allows /portal/... and /registry/... (0108), which is where the export page lives for each role.

alter table public.push_preferences drop constraint if exists push_preferences_category_check;
alter table public.push_preferences add constraint push_preferences_category_check
  check (category = any (array['company_invitation','company_join_request','join_decision','membership_decision','role_change','company_status','site_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision','ministry_notice','help_ticket','export_ready']));

alter table public.general_push_outbox drop constraint if exists general_push_outbox_category_check;
alter table public.general_push_outbox add constraint general_push_outbox_category_check
  check (category = any (array['company_invitation','company_join_request','join_decision','membership_decision','role_change','company_status','site_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision','ministry_notice','help_ticket','export_ready']));

create or replace function public.mg_push_categories()
returns text[] language sql immutable set search_path = public as $mg$
  select array['company_invitation','company_join_request','join_decision','membership_decision','role_change',
               'company_status','site_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision','ministry_notice','help_ticket','export_ready']
$mg$;

create or replace function public.mg_push_category_for(p_kind text, p_key text)
returns text language sql immutable set search_path = public as $mg$
  select case
    when p_kind = 'org_invitation' then 'company_invitation'
    when p_kind = 'org_request'    then 'company_join_request'
    when p_kind = 'org_decision'   then 'join_decision'
    when p_kind = 'org_role' and p_key ~ '^role:'          then 'role_change'
    when p_kind = 'org_role' and p_key ~ '^(sus|rein|rm):' then 'membership_decision'
    when p_kind = 'org_status' and p_key ~ '^orgst:'       then 'company_status'
    when p_kind = 'org_status' and p_key ~ '^sitest:'      then 'site_status'
    when p_kind = 'ca_deadline' then 'ca_deadline'
    when p_kind = 'ca_decision' then 'ca_decision'
    when p_kind = 'inspection_assignment' and p_key ~ '^asg:' then 'inspection_assignment'
    when p_kind = 'inspection_decision' and p_key ~ '^insp:'  then 'inspection_decision'
    when p_kind = 'ministry_notice' and p_key ~ '^mnotice:' then 'ministry_notice'
    when p_kind = 'help_ticket' and p_key ~ '^ticket:' then 'help_ticket'
    when p_kind = 'export_ready' and p_key ~ '^export:' then 'export_ready'
    else null end
$mg$;

drop trigger if exists mg_notifications_enqueue_push on public.notifications;
create trigger mg_notifications_enqueue_push
  after insert on public.notifications
  for each row
  when (new.kind = any (array['org_invitation','org_request','org_decision','org_role','org_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision','ministry_notice','help_ticket','export_ready']))
  execute function public.mg_notifications_enqueue_push();

-- the settings RPC accepted 1..13 categories; it now accepts 1..14
create or replace function public.mg_push_prefs_set(p_prefs jsonb)
returns void language plpgsql security definer set search_path = public as $mg$
declare k text; v jsonb;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if public.mg_is_anonymous() then raise exception 'FORBIDDEN: guest sessions have no notification settings'; end if;
  if exists (select 1 from public.profiles where id = auth.uid() and (restricted_at is not null or deleted_at is not null)) then
    raise exception 'FORBIDDEN: this account is restricted';
  end if;
  if p_prefs is null or jsonb_typeof(p_prefs) <> 'object' or (select count(*) from jsonb_object_keys(p_prefs)) not between 1 and 14 then
    raise exception 'INVALID: send an object of category: true/false (1 to 14 categories)';
  end if;
  for k, v in select * from jsonb_each(p_prefs) loop
    if not (k = any (public.mg_push_categories())) then raise exception 'INVALID: unknown notification category'; end if;
    if jsonb_typeof(v) <> 'boolean' then raise exception 'INVALID: each category must be true or false'; end if;
  end loop;
  for k, v in select * from jsonb_each(p_prefs) loop
    insert into public.push_preferences (user_id, category, enabled) values (auth.uid(), k, (v)::boolean)
    on conflict (user_id, category) do update set enabled = excluded.enabled, updated_at = now();
  end loop;
end;
$mg$;


-- audience re-check at delivery time (0108 body + one rule) ----------------------------------------------------------------
create or replace function public.mg_push_audience_ok(p_user uuid, p_notification uuid)
returns boolean language plpgsql stable security definer set search_path = public as $mg$
declare n record; v_uuid constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
begin
  select kind, source_key, user_id into n from public.notifications where id = p_notification;
  if not found or n.user_id is distinct from p_user then return false; end if;
  return case
    when n.kind = 'org_request' then n.source_key ~ ('^req:' || v_uuid || '$') and exists (
      select 1 from public.organization_members m
       where m.id = substr(n.source_key, 5)::uuid and m.status = 'pending'
         and exists (select 1 from public.organization_members a where a.organization_id = m.organization_id and a.user_id = p_user
                        and a.org_role = 'company_admin' and a.status = 'active'))
    when n.kind = 'org_invitation' and n.source_key ~ '^inv:' then
      n.source_key ~ ('^inv:' || v_uuid || '$') and exists (
        select 1 from public.organization_invitations i where i.id = substr(n.source_key, 5)::uuid and i.status = 'pending' and i.expires_at > now())
    when n.kind = 'org_role' and n.source_key ~ '^role:' then
      n.source_key ~ ('^role:' || v_uuid || ':') and exists (
        select 1 from public.organization_members m where m.id = split_part(n.source_key, ':', 2)::uuid and m.user_id = p_user and m.status = 'active')
    when n.kind = 'org_status' and n.source_key ~ '^orgst:' then
      n.source_key ~ ('^orgst:' || v_uuid || ':') and exists (
        select 1 from public.organization_members a where a.organization_id = split_part(n.source_key, ':', 2)::uuid and a.user_id = p_user
                and a.org_role = 'company_admin' and a.status = 'active')
    when n.kind = 'org_status' and n.source_key ~ '^sitest:' then
      n.source_key ~ ('^sitest:' || v_uuid || ':') and exists (
        select 1 from public.sites s join public.organization_members a on a.organization_id = s.organization_id
         where s.id = split_part(n.source_key, ':', 2)::uuid and a.user_id = p_user and a.org_role = 'company_admin' and a.status = 'active')
    when n.kind = 'inspection_assignment' then
      n.source_key ~ ('^asg:' || v_uuid || '$') and exists (
        select 1 from public.inspection_assignments a
         where a.id = substr(n.source_key, 5)::uuid and a.assignee_id = p_user and a.status = 'open')
    when n.kind = 'inspection_decision' then
      n.source_key ~ ('^insp:' || v_uuid || ':(approved|rejected)$') and exists (
        select 1 from public.inspections i
         where i.id = split_part(n.source_key, ':', 2)::uuid and i.inspector_id = p_user
           and i.status::text = split_part(n.source_key, ':', 3))
    when n.kind = 'ministry_notice' then
      n.source_key ~ ('^mnotice:' || v_uuid || '$')
      and exists (select 1 from public.ministry_notices mn where mn.id = substr(n.source_key, 9)::uuid)
      and exists (
        select 1 from public.organization_members a
          join public.organizations o on o.id = a.organization_id and o.status = 'approved'
         where a.user_id = p_user and a.org_role = 'company_admin' and a.status = 'active')
    when n.kind = 'help_ticket' then
      n.source_key ~ ('^ticket:' || v_uuid || '$')
      and exists (select 1 from public.help_requests h where h.id = substr(n.source_key, 8)::uuid and h.status = 'new')
      and exists (
        select 1 from public.platform_developers d
          join auth.users u on u.id = d.user_id
          join public.profiles pr on pr.id = d.user_id
         where d.user_id = p_user and d.revoked_at is null and u.email_confirmed_at is not null and pr.deleted_at is null)
    when n.kind = 'export_ready' then
      n.source_key ~ ('^export:' || v_uuid || ':[0-9]{4}-[0-9]{2}-[0-9]{2}$') and exists (
        select 1 from public.export_schedules s
         where s.id = split_part(n.source_key, ':', 2)::uuid and s.owner_id = p_user and s.enabled and s.delivery = 'in_app'
           and public.mg_export_report_allowed(p_user, s.report))
    else true end;
end;
$mg$;
revoke all on function public.mg_push_audience_ok(uuid, uuid) from public, anon, authenticated, service_role;


-- the delivery channel ---------------------------------------------------------------------------------------------------------
alter table public.export_schedules add column if not exists delivery text not null default 'email';
alter table public.export_schedules drop constraint if exists export_schedules_delivery_check;
alter table public.export_schedules add constraint export_schedules_delivery_check check (delivery in ('email', 'in_app'));

-- client functions (0112 bodies + the delivery channel) ------------------------------------------------------------------------
create or replace function public.mg_export_schedules_mine()
returns jsonb language plpgsql stable security definer set search_path = public as $mg$
begin
  if auth.uid() is null then raise exception 'FORBIDDEN: sign in'; end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', s.id, 'report', s.report, 'frequency', s.frequency, 'weekday', s.weekday, 'month_day', s.month_day,
      'enabled', s.enabled, 'next_run_at', s.next_run_at, 'last_run_at', s.last_run_at,
      'last_status', s.last_status, 'last_error', s.last_error, 'delivery', s.delivery) order by s.created_at)
      from public.export_schedules s where s.owner_id = auth.uid()), '[]'::jsonb);
end;
$mg$;


drop function if exists public.mg_export_schedule_save(text, text, integer, integer);
create or replace function public.mg_export_schedule_save(p_report text, p_frequency text, p_weekday integer, p_month_day integer, p_delivery text default 'email')
returns uuid language plpgsql security definer set search_path = public as $mg$
declare v_id uuid; v_actor uuid := auth.uid(); v_who text;
begin
  if v_actor is null then raise exception 'FORBIDDEN: sign in'; end if;
  if not public.mg_export_report_allowed(v_actor, p_report) then
    raise exception 'FORBIDDEN: your role cannot schedule this report';
  end if;
  if p_delivery is null or p_delivery not in ('email', 'in_app') then raise exception 'INVALID: choose email or in-app delivery'; end if;
  if p_frequency not in ('weekly', 'monthly') then raise exception 'INVALID: choose weekly or monthly'; end if;
  if p_frequency = 'weekly' and (p_weekday is null or p_weekday not between 1 and 7) then raise exception 'INVALID: choose a weekday'; end if;
  if p_frequency = 'monthly' and (p_month_day is null or p_month_day not between 1 and 28) then raise exception 'INVALID: choose a day of the month between 1 and 28'; end if;
  if (select count(*) from public.export_schedules where owner_id = v_actor) >= 5 then
    raise exception 'LIMIT: you can keep at most 5 scheduled exports; delete one first';
  end if;
  begin
    insert into public.export_schedules (owner_id, report, frequency, weekday, month_day, delivery, next_run_at)
    values (v_actor, p_report, p_frequency,
            case when p_frequency = 'weekly' then p_weekday end, case when p_frequency = 'monthly' then p_month_day end, p_delivery,
            public.mg_export_next_run(p_frequency, p_weekday, p_month_day, now()))
    returning id into v_id;
  exception when unique_violation then
    raise exception 'DUPLICATE: you already have that schedule';
  end;
  select coalesce(p.email, p.name, 'a Ministry user') into v_who from public.profiles p where p.id = v_actor;
  insert into public.audit_log (actor_id, actor_label, action, entity_type, entity_id, summary, details)
  values (v_actor, v_who, 'export_schedule.create', 'export_schedule', v_id::text,
          'Scheduled export created: ' || p_report || ' (' || p_frequency || ')',
          jsonb_build_object('report', p_report, 'frequency', p_frequency, 'weekday', p_weekday, 'month_day', p_month_day, 'delivery', p_delivery));
  if p_delivery = 'in_app' then
    -- default ON for the person who chose in-app delivery; their own later choice is never overwritten. A device still has to be subscribed.
    insert into public.push_preferences (user_id, category, enabled) values (v_actor, 'export_ready', true)
    on conflict (user_id, category) do nothing;
  end if;
  return v_id;
end;
$mg$;

revoke all on function public.mg_export_schedule_save(text, text, integer, integer, text) from public, anon;
grant execute on function public.mg_export_schedule_save(text, text, integer, integer, text) to authenticated;

-- the email function claims email schedules only (0112 body + one rule) ------------------------------------------------------
create or replace function public.mg_export_claim_due(p_limit integer default 20)
returns jsonb language plpgsql security definer set search_path = public as $mg$
declare r record; out jsonb := '[]'::jsonb; v_email text;
begin
  for r in
    select * from public.export_schedules
     where enabled and delivery = 'email' and next_run_at <= now()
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


-- in-app delivery: the sweep ---------------------------------------------------------------------------------------------------
create or replace function public.mg_export_notify_sweep(p_limit integer default 50)
returns jsonb language plpgsql security definer set search_path = public as $mg$
declare
  r record; v_run timestamptz; v_key text; v_role text; v_label text;
  v_notified integer := 0; v_blocked integer := 0; v_failed integer := 0;
begin
  for r in
    select * from public.export_schedules
     where enabled and delivery = 'in_app' and next_run_at <= now()
     order by next_run_at
     limit greatest(1, least(coalesce(p_limit, 50), 200))
     for update skip locked
  loop
    v_run := r.next_run_at;
    -- advance FIRST: whatever happens next, this slot never runs twice and a failure never loops every tick
    update public.export_schedules
       set next_run_at = public.mg_export_next_run(r.frequency, r.weekday, r.month_day, greatest(now(), r.next_run_at)),
           last_run_at = now(), last_status = 'sending', last_error = null
     where id = r.id;

    if not public.mg_export_report_allowed(r.owner_id, r.report) then
      update public.export_schedules set enabled = false, last_status = 'blocked',
             last_error = 'The owner is no longer allowed to receive this report.' where id = r.id;
      v_blocked := v_blocked + 1;
      continue;
    end if;

    select p.role::text into v_role from public.profiles p where p.id = r.owner_id;
    v_label := case r.report when 'company_oversight' then 'Company oversight' else 'Licence expiry register' end;
    v_key := 'export:' || r.id::text || ':' || to_char(v_run at time zone 'utc', 'YYYY-MM-DD');
    perform public.mg_notify(r.owner_id, v_key, 'export_ready', 'info',
      'Your scheduled export is ready',
      v_label || ' is ready to download. Open Scheduled exports and choose Download. The file is built from the latest data when you open it; nothing was emailed.',
      case when v_role = 'registrar' then '/registry/exports' else '/portal/exports' end);

    -- mg_notify never raises (it must not block real actions), so confirm the notification exists before calling this a success
    if exists (select 1 from public.notifications n where n.user_id = r.owner_id and n.source_key = v_key) then
      update public.export_schedules set last_status = 'sent' where id = r.id;
      v_notified := v_notified + 1;
    else
      update public.export_schedules set last_status = 'failed', last_error = 'The notification could not be created.' where id = r.id;
      v_failed := v_failed + 1;
    end if;
  end loop;
  return jsonb_build_object('notified', v_notified, 'blocked', v_blocked, 'failed', v_failed);
end;
$mg$;
revoke all on function public.mg_export_notify_sweep(integer) from public, anon, authenticated;
grant execute on function public.mg_export_notify_sweep(integer) to service_role;

-- in-app delivery: the download -----------------------------------------------------------------------------------------------
create or replace function public.mg_export_download(p_schedule_id uuid)
returns jsonb language plpgsql security definer set search_path = public as $mg$
declare v_actor uuid := auth.uid(); s public.export_schedules; v_out jsonb; v_who text;
begin
  if v_actor is null then raise exception 'FORBIDDEN: sign in'; end if;
  select * into s from public.export_schedules where id = p_schedule_id and owner_id = v_actor and delivery = 'in_app';
  if not found then raise exception 'NOT_FOUND: schedule'; end if;
  if not public.mg_export_report_allowed(v_actor, s.report) then
    raise exception 'FORBIDDEN: your role can no longer receive this report';
  end if;
  if (select count(*) from public.audit_log
       where actor_id = v_actor and action = 'export_schedule.download' and created_at > now() - interval '1 minute') >= 6 then
    raise exception 'LIMIT: please wait a minute before downloading again';
  end if;

  v_out := public.mg_export_build(p_schedule_id);      -- the same authorised report functions the email uses, run as the owner
  -- mg_export_build clears the request claims when it finishes: put the caller's back so nothing after this line loses auth.uid()
  perform set_config('request.jwt.claims', jsonb_build_object('sub', v_actor, 'role', 'authenticated')::text, true);
  if coalesce((v_out->>'blocked')::boolean, false) then
    raise exception 'FORBIDDEN: your role can no longer receive this report';
  end if;

  select coalesce(p.email, p.name, 'a Ministry user') into v_who from public.profiles p where p.id = v_actor;
  insert into public.audit_log (actor_id, actor_label, action, entity_type, entity_id, summary, details)
  values (v_actor, v_who, 'export_schedule.download', 'export_schedule', p_schedule_id::text,
          'Scheduled export downloaded: ' || s.report,
          jsonb_build_object('report', s.report, 'rows', jsonb_array_length(coalesce(v_out->'rows', '[]'::jsonb))));
  return v_out;
end;
$mg$;
revoke all on function public.mg_export_download(uuid) from public, anon;
grant execute on function public.mg_export_download(uuid) to authenticated;

commit;

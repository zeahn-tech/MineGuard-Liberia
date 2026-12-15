-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0108 — tell the developers when someone sends a problem report ("ticket"),
-- in the app AND by push.
--
-- Builds on 0104/0105 (Report a problem) and the general push system (0063/0072/0074/0082/0097/0098): the same pipeline,
-- one more notification kind ('help_ticket') and one more push category, 'help_ticket' (the thirteenth).
--
--  * IN-APP: every new row in help_requests (from the old and the new form alike) notifies each ACTIVE developer
--    (platform_developers, 0085) in the notification bell: "New problem report", the summary and the category, linking
--    to the developer inbox (/developer/help). Key 'ticket:<id>', so one report never notifies a developer twice.
--  * PUSH: content-free like every general push (the device shows fixed wording). It goes through the existing
--    per-user/per-category rate limit, expiry and delivery-time eligibility check, plus one audience rule: the person
--    must still be an active developer with a confirmed email, and the report must still be 'new' (a report someone
--    already picked up is not pushed late).
--  * DEFAULT ON for developers (like 0097): they are the only audience and a missed report helps nobody. Each developer
--    can switch it off in notification settings (their choice is never overwritten). A device still has to be subscribed.
--  * Sending a report never fails because a notification failed: the trigger swallows and logs errors.
--
-- Idempotent. Existing preferences, notifications and queued messages are untouched.
-- Rollback: supabase/maintenance/rollback_0108_help_ticket_notifications.sql
-- ===========================================================================

begin;

-- kinds ------------------------------------------------------------------------------------------------------------------
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('ca_deadline','ca_decision','report_status',
                  'org_invitation','org_request','org_decision','org_role','org_status',
                  'org_site_request','worker_voice','inspection_assignment','inspection_decision','ministry_notice','help_ticket'));

-- the developer inbox is an in-app route outside the four prefixes 0034 allowed, so allow '/developer' too (same-origin paths only)
alter table public.notifications drop constraint if exists notifications_link_to_check;
alter table public.notifications add constraint notifications_link_to_check
  check (link_to ~ '^/(portal|operate|registry|invitation|join|developer)(/[A-Za-z0-9._~:@!$&()*+,;=%-]*)*$');

-- the thirteenth category --------------------------------------------------------------------------------------------------
alter table public.push_preferences drop constraint if exists push_preferences_category_check;
alter table public.push_preferences add constraint push_preferences_category_check
  check (category = any (array['company_invitation','company_join_request','join_decision','membership_decision','role_change','company_status','site_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision','ministry_notice','help_ticket']));

alter table public.general_push_outbox drop constraint if exists general_push_outbox_category_check;
alter table public.general_push_outbox add constraint general_push_outbox_category_check
  check (category = any (array['company_invitation','company_join_request','join_decision','membership_decision','role_change','company_status','site_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision','ministry_notice','help_ticket']));

create or replace function public.mg_push_categories()
returns text[] language sql immutable set search_path = public as $mg$
  select array['company_invitation','company_join_request','join_decision','membership_decision','role_change',
               'company_status','site_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision','ministry_notice','help_ticket']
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
    else null end
$mg$;

drop trigger if exists mg_notifications_enqueue_push on public.notifications;
create trigger mg_notifications_enqueue_push
  after insert on public.notifications
  for each row
  when (new.kind = any (array['org_invitation','org_request','org_decision','org_role','org_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision','ministry_notice','help_ticket']))
  execute function public.mg_notifications_enqueue_push();

-- the settings RPC accepted 1..12 categories; it now accepts 1..13
create or replace function public.mg_push_prefs_set(p_prefs jsonb)
returns void language plpgsql security definer set search_path = public as $mg$
declare k text; v jsonb;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if public.mg_is_anonymous() then raise exception 'FORBIDDEN: guest sessions have no notification settings'; end if;
  if exists (select 1 from public.profiles where id = auth.uid() and (restricted_at is not null or deleted_at is not null)) then
    raise exception 'FORBIDDEN: this account is restricted';
  end if;
  if p_prefs is null or jsonb_typeof(p_prefs) <> 'object' or (select count(*) from jsonb_object_keys(p_prefs)) not between 1 and 13 then
    raise exception 'INVALID: send an object of category: true/false (1 to 13 categories)';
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

-- audience re-check at delivery time (0098 body + one rule) ----------------------------------------------------------------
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
    else true end;
end;
$mg$;
revoke all on function public.mg_push_audience_ok(uuid, uuid) from public, anon, authenticated, service_role;

-- the event: a problem report was sent ------------------------------------------------------------------------------------------
create or replace function public.mg_notify_on_help_ticket()
returns trigger language plpgsql security definer set search_path = public as $mg$
declare
  r       record;
  v_label text;
  v_body  text;
begin
  begin
    v_label := case new.category
      when 'account_login'       then 'Account or sign-in'
      when 'map_sites'           then 'Map or mining sites'
      when 'inspections'         then 'Inspections'
      when 'incidents_emergency' then 'Incidents or emergency'
      when 'community_reports'   then 'Community reports'
      when 'notifications'       then 'Notifications'
      when 'slow_or_crashing'    then 'Slow, freezing or crashing'
      when 'display_layout'      then 'Display or layout'
      when 'other'               then 'Something else'
      else null end;
    v_body := coalesce(nullif(btrim(new.summary), ''), left(btrim(new.description), 120))
              || case when v_label is null then '' else ' (' || v_label || ')' end;
    for r in
      select d.user_id
        from public.platform_developers d
        join auth.users u on u.id = d.user_id
        join public.profiles p on p.id = d.user_id
       where d.revoked_at is null and u.email_confirmed_at is not null and p.deleted_at is null
    loop
      perform public.mg_notify(r.user_id, 'ticket:' || new.id, 'help_ticket', 'info',
                               'New problem report', v_body, '/developer/help');
    end loop;
  exception when others then
    raise warning 'help ticket notification failed: %', sqlerrm;   -- never block the real action
  end;
  return null;
end;
$mg$;
revoke all on function public.mg_notify_on_help_ticket() from public, anon, authenticated;

drop trigger if exists help_requests_notify on public.help_requests;
create trigger help_requests_notify
  after insert on public.help_requests
  for each row execute function public.mg_notify_on_help_ticket();

-- default ON for developers (a person's own choice is never overwritten) ---------------------------------------------------------
insert into public.push_preferences (user_id, category, enabled)
select d.user_id, 'help_ticket', true
  from public.platform_developers d
 where d.revoked_at is null
on conflict (user_id, category) do nothing;

create or replace function public.mg_seed_help_ticket_push()
returns trigger language plpgsql security definer set search_path = public as $mg$
begin
  insert into public.push_preferences (user_id, category, enabled)
  values (new.user_id, 'help_ticket', true)
  on conflict (user_id, category) do nothing;
  return null;
exception when others then
  raise warning 'could not seed the help-ticket push preference: %', sqlerrm;
  return null;
end;
$mg$;
revoke all on function public.mg_seed_help_ticket_push() from public, anon, authenticated;

drop trigger if exists platform_developers_seed_help_push on public.platform_developers;
create trigger platform_developers_seed_help_push
  after insert or update of revoked_at on public.platform_developers
  for each row
  when (new.revoked_at is null)
  execute function public.mg_seed_help_ticket_push();

commit;

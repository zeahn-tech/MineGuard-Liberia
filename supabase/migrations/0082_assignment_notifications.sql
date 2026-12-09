-- ============================================================================
-- MINEGUARD LIBERIA — migration 0082: notify people of new inspection assignments
--
-- Builds on 0079 (assignments) and 0081 and the general push system (0063/0072/0074):
--
--  * IN-APP: assigning an inspection writes a notification for the assignee
--    (kind 'inspection_assignment', key 'asg:<assignment id>') linking to the
--    Inspections page. Assigning to yourself notifies nobody. When the
--    assignment is completed or cancelled the notification is resolved, so a
--    stale one never lingers (and a queued push for it is dropped).
--
--  * PUSH: a tenth opt-in category, 'inspection_assignment' (default OFF like
--    the other nine). It rides the existing pipeline unchanged — content-free
--    payload, per-user/per-category rate limit, 6-hour expiry, eligibility
--    re-checked at delivery — plus one audience rule: the assignment must still
--    be open and still the recipient's when the message is sent.
--
-- Idempotent (drop-if-exists / create-or-replace). Existing preferences and
-- queued messages are untouched.
-- ============================================================================

begin;

-- kinds ------------------------------------------------------------------------------------------------------------------
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('ca_deadline','ca_decision','report_status',
                  'org_invitation','org_request','org_decision','org_role','org_status',
                  'org_site_request','worker_voice','inspection_assignment'));

-- the tenth category -----------------------------------------------------------------------------------------------------
alter table public.push_preferences drop constraint if exists push_preferences_category_check;
alter table public.push_preferences add constraint push_preferences_category_check
  check (category = any (array['company_invitation','company_join_request','join_decision','membership_decision','role_change','company_status','site_status','ca_deadline','ca_decision','inspection_assignment']));

alter table public.general_push_outbox drop constraint if exists general_push_outbox_category_check;
alter table public.general_push_outbox add constraint general_push_outbox_category_check
  check (category = any (array['company_invitation','company_join_request','join_decision','membership_decision','role_change','company_status','site_status','ca_deadline','ca_decision','inspection_assignment']));

create or replace function public.mg_push_categories()
returns text[] language sql immutable set search_path = public as $mg$
  select array['company_invitation','company_join_request','join_decision','membership_decision','role_change',
               'company_status','site_status','ca_deadline','ca_decision','inspection_assignment']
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
    else null end
$mg$;

drop trigger if exists mg_notifications_enqueue_push on public.notifications;
create trigger mg_notifications_enqueue_push
  after insert on public.notifications
  for each row
  when (new.kind = any (array['org_invitation','org_request','org_decision','org_role','org_status','ca_deadline','ca_decision','inspection_assignment']))
  execute function public.mg_notifications_enqueue_push();

-- the settings RPC accepted 1..9 categories; it now accepts 1..10
create or replace function public.mg_push_prefs_set(p_prefs jsonb)
returns void language plpgsql security definer set search_path = public as $mg$
declare k text; v jsonb;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if public.mg_is_anonymous() then raise exception 'FORBIDDEN: guest sessions have no notification settings'; end if;
  if exists (select 1 from public.profiles where id = auth.uid() and (restricted_at is not null or deleted_at is not null)) then
    raise exception 'FORBIDDEN: this account is restricted';
  end if;
  if p_prefs is null or jsonb_typeof(p_prefs) <> 'object' or (select count(*) from jsonb_object_keys(p_prefs)) not between 1 and 10 then
    raise exception 'INVALID: send an object of category: true/false (1 to 10 categories)';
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

-- audience re-check at delivery time (0074 body + one rule) ---------------------------------------------------------------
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
    else true end;
end;
$mg$;
revoke all on function public.mg_push_audience_ok(uuid, uuid) from public, anon, authenticated, service_role;

-- the event: write / resolve the in-app notification ---------------------------------------------------------------------
create or replace function public.mg_notify_on_assignment()
returns trigger language plpgsql security definer set search_path = public as $mg$
declare v_site text; v_template text;
begin
  begin
    if tg_op = 'INSERT' then
      if new.assignee_id is distinct from new.assigned_by then
        select s.code || ' — ' || s.name into v_site from public.sites s where s.id = new.site_id;
        select t.name into v_template from public.inspection_templates t where t.id = new.template_id;
        perform public.mg_notify(
          new.assignee_id, 'asg:' || new.id, 'inspection_assignment', 'info',
          'New inspection assigned',
          coalesce(v_template, 'Inspection') || ' at ' || coalesce(v_site, 'a site')
            || '. Due ' || to_char(new.due_at at time zone 'UTC', 'YYYY-MM-DD') || '.',
          '/portal/inspections');
      end if;
    elsif tg_op = 'UPDATE' and old.status = 'open' and new.status <> 'open' then
      update public.notifications
         set resolved_at = now()
       where user_id = old.assignee_id and source_key = 'asg:' || old.id and resolved_at is null;
    end if;
  exception when others then
    raise warning 'assignment notification failed: %', sqlerrm;   -- never block the real action
  end;
  return new;
end;
$mg$;
revoke all on function public.mg_notify_on_assignment() from public, anon, authenticated;

drop trigger if exists inspection_assignments_notify on public.inspection_assignments;
create trigger inspection_assignments_notify
  after insert or update on public.inspection_assignments
  for each row execute function public.mg_notify_on_assignment();

commit;

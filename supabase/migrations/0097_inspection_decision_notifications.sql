-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0097 — tell the inspector when their inspection
-- is approved or rejected, in the app AND by push.
--
-- Builds on 0082 (assignment notifications) and the general push system
-- (0063/0072/0074): the same pipeline, one more notification kind and one more
-- push category, 'inspection_decision' (the eleventh).
--
--  * IN-APP: when a reviewer approves or rejects an inspection, its inspector gets
--    a notification (key 'insp:<id>:<decision>') linking to the inspection. A
--    rejection carries the reviewer's reason and says a revision is waiting under
--    "Assigned to you" (0095). Reviewing your own inspection notifies nobody.
--  * PUSH: content-free like every general push (the device shows fixed wording),
--    through the existing per-user/per-category rate limit, expiry and
--    delivery-time eligibility check, plus one audience rule: the inspection must
--    still be the recipient's and still in the decided state.
--  * DEFAULT ON for staff: unlike the other categories this one is enabled for
--    existing administrators, supervisors and inspectors, and for any account that
--    becomes staff later, because a missed rejection stalls the correction. Each
--    person can switch it off in notification settings (their choice is never
--    overwritten). A device still has to be subscribed to receive anything.
--
-- Idempotent. Existing preferences and queued messages are untouched.
-- ROLLBACK: drop trigger inspections_notify_decision on public.inspections;
-- drop trigger profiles_seed_decision_push on public.profiles; (a stored
-- preference row for the category is harmless.)
-- ===========================================================================

begin;

-- kinds ------------------------------------------------------------------------------------------------------------------
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('ca_deadline','ca_decision','report_status',
                  'org_invitation','org_request','org_decision','org_role','org_status',
                  'org_site_request','worker_voice','inspection_assignment','inspection_decision'));

-- the eleventh category --------------------------------------------------------------------------------------------------
alter table public.push_preferences drop constraint if exists push_preferences_category_check;
alter table public.push_preferences add constraint push_preferences_category_check
  check (category = any (array['company_invitation','company_join_request','join_decision','membership_decision','role_change','company_status','site_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision']));

alter table public.general_push_outbox drop constraint if exists general_push_outbox_category_check;
alter table public.general_push_outbox add constraint general_push_outbox_category_check
  check (category = any (array['company_invitation','company_join_request','join_decision','membership_decision','role_change','company_status','site_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision']));

create or replace function public.mg_push_categories()
returns text[] language sql immutable set search_path = public as $mg$
  select array['company_invitation','company_join_request','join_decision','membership_decision','role_change',
               'company_status','site_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision']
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
    else null end
$mg$;

drop trigger if exists mg_notifications_enqueue_push on public.notifications;
create trigger mg_notifications_enqueue_push
  after insert on public.notifications
  for each row
  when (new.kind = any (array['org_invitation','org_request','org_decision','org_role','org_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision']))
  execute function public.mg_notifications_enqueue_push();

-- the settings RPC accepted 1..10 categories; it now accepts 1..11
create or replace function public.mg_push_prefs_set(p_prefs jsonb)
returns void language plpgsql security definer set search_path = public as $mg$
declare k text; v jsonb;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if public.mg_is_anonymous() then raise exception 'FORBIDDEN: guest sessions have no notification settings'; end if;
  if exists (select 1 from public.profiles where id = auth.uid() and (restricted_at is not null or deleted_at is not null)) then
    raise exception 'FORBIDDEN: this account is restricted';
  end if;
  if p_prefs is null or jsonb_typeof(p_prefs) <> 'object' or (select count(*) from jsonb_object_keys(p_prefs)) not between 1 and 11 then
    raise exception 'INVALID: send an object of category: true/false (1 to 11 categories)';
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

-- audience re-check at delivery time (0082 body + one rule) -----------------------------------------------------------------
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
    else true end;
end;
$mg$;
revoke all on function public.mg_push_audience_ok(uuid, uuid) from public, anon, authenticated, service_role;

-- the event: tell the inspector ----------------------------------------------------------------------------------------------
create or replace function public.mg_notify_on_inspection_decision()
returns trigger language plpgsql security definer set search_path = public as $mg$
declare v_site text;
begin
  begin
    if new.inspector_id is distinct from coalesce(new.reviewer_id, auth.uid()) then
      select s.code || ' — ' || s.name into v_site from public.sites s where s.id = new.site_id;
      if new.status = 'approved' then
        perform public.mg_notify(
          new.inspector_id, 'insp:' || new.id || ':approved', 'inspection_decision', 'info',
          'Inspection approved',
          'Your inspection at ' || coalesce(v_site, 'a site') || ' was approved.',
          '/portal/inspections/' || new.id);
      else
        perform public.mg_notify(
          new.inspector_id, 'insp:' || new.id || ':rejected', 'inspection_decision', 'warning',
          'Inspection rejected — revision needed',
          'Your inspection at ' || coalesce(v_site, 'a site') || ' was rejected. Reason: '
            || left(btrim(coalesce(new.review_note, '')), 300)
            || ' A revision is waiting under "Assigned to you".',
          '/portal/inspections/' || new.id);
      end if;
    end if;
  exception when others then
    raise warning 'inspection decision notification failed: %', sqlerrm;   -- never block the real action
  end;
  return null;
end;
$mg$;
revoke all on function public.mg_notify_on_inspection_decision() from public, anon, authenticated;

drop trigger if exists inspections_notify_decision on public.inspections;
create trigger inspections_notify_decision
  after update on public.inspections
  for each row
  when (old.status = 'under_review' and new.status in ('approved', 'rejected'))
  execute function public.mg_notify_on_inspection_decision();

-- default ON for staff (a person's own choice is never overwritten) ------------------------------------------------------------
insert into public.push_preferences (user_id, category, enabled)
select p.id, 'inspection_decision', true
  from public.profiles p
 where p.role in ('admin', 'supervisor', 'inspector') and p.deleted_at is null
on conflict (user_id, category) do nothing;

create or replace function public.mg_seed_decision_push()
returns trigger language plpgsql security definer set search_path = public as $mg$
begin
  insert into public.push_preferences (user_id, category, enabled)
  values (new.id, 'inspection_decision', true)
  on conflict (user_id, category) do nothing;
  return null;
exception when others then
  raise warning 'could not seed the inspection-decision push preference: %', sqlerrm;
  return null;
end;
$mg$;
revoke all on function public.mg_seed_decision_push() from public, anon, authenticated;

drop trigger if exists profiles_seed_decision_push on public.profiles;
create trigger profiles_seed_decision_push
  after insert or update of role on public.profiles
  for each row
  when (new.role in ('admin', 'supervisor', 'inspector'))
  execute function public.mg_seed_decision_push();

commit;

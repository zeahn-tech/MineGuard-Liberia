-- ============================================================================
-- MINEGUARD LIBERIA — migration 0120: push notifications for JSA events (a fifteenth push category, "jsa_review")
--
-- The three JSA notification events added in 0119 (submitted for review -> eligible company reviewers; approved -> the preparer;
-- returned for changes -> the preparer) now also reach people's devices through the EXISTING general push pipeline, as a new
-- category the person can switch off in their notification settings like any other. Nothing else about the pipeline changes:
-- the same enqueue trigger, outbox, dispatcher, retry and expiry behaviour; this migration is 0113's pattern for one more category.
--
-- PRIVACY: a push carries only the generic "You have a new MineGuard notification. Sign in to view it." text and a tag, never the
-- notification's title or body (public/sw.js), so no JSA content, site name or reviewer comment can appear on a lock screen.
-- ACCURACY AT DELIVERY: mg_push_audience_ok() re-checks, when the push is about to be sent, that the person is STILL the right
-- audience: a reviewer is only pushed while the JSA is still awaiting review and they are still an eligible reviewer; a preparer is
-- only pushed for an approval or return that is still the JSA's current state.
--
-- Built on 0118 (notification role targeting): the role check and deny-by-default are kept. jsa_review is available to active company
-- administrators, site managers, safety officers and supervisors of approved companies.
-- Additive: one category in each list/constraint, one rule in the audience check, one helper (not callable by clients).
-- Rollback: supabase/maintenance/rollback_0120_jsa_push_notifications.sql
-- ============================================================================
begin;

-- who may review a JSA at a site, for one named person: the same rule as mg_can_review_jsa() (0109), minus the preparer ------------
create or replace function public.mg_jsa_reviewer_ok(p_user uuid, p_site uuid, p_prepared_by uuid)
returns boolean language sql stable security definer set search_path = public as $mg$
  select p_user is not null and p_user is distinct from p_prepared_by and exists (
    select 1
      from public.sites s
      join public.organization_members m on m.organization_id = s.organization_id
      join public.organizations o on o.id = m.organization_id and o.status = 'approved'
      join public.profiles p on p.id = m.user_id and p.deleted_at is null and p.restricted_at is null
     where s.id = p_site and m.user_id = p_user and m.status = 'active'
       and (m.org_role = 'company_admin'
            or (m.org_role in ('site_manager', 'safety_officer', 'supervisor')
                and exists (select 1 from public.site_assignments sa where sa.user_id = p_user and sa.site_id = p_site and sa.revoked_at is null))))
$mg$;
revoke all on function public.mg_jsa_reviewer_ok(uuid, uuid, uuid) from public, anon, authenticated, service_role;

alter table public.push_preferences drop constraint if exists push_preferences_category_check;
alter table public.push_preferences add constraint push_preferences_category_check
  check (category = any (array['company_invitation','company_join_request','join_decision','membership_decision','role_change','company_status','site_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision','ministry_notice','help_ticket','export_ready','jsa_review']));

alter table public.general_push_outbox drop constraint if exists general_push_outbox_category_check;
alter table public.general_push_outbox add constraint general_push_outbox_category_check
  check (category = any (array['company_invitation','company_join_request','join_decision','membership_decision','role_change','company_status','site_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision','ministry_notice','help_ticket','export_ready','jsa_review']));

create or replace function public.mg_push_categories()
returns text[] language sql immutable set search_path = public as $mg$
  select array['company_invitation','company_join_request','join_decision','membership_decision','role_change',
               'company_status','site_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision','ministry_notice','help_ticket','export_ready','jsa_review']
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
    when p_kind = 'jsa_review' and p_key ~ '^jsa:(submitted|approved|returned):' then 'jsa_review'
    else null end
$mg$;


drop trigger if exists mg_notifications_enqueue_push on public.notifications;
create trigger mg_notifications_enqueue_push
  after insert on public.notifications
  for each row
  when (new.kind = any (array['org_invitation','org_request','org_decision','org_role','org_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision','ministry_notice','help_ticket','export_ready','jsa_review']))
  execute function public.mg_notifications_enqueue_push();

-- 0118 bodies with one category added -------------------------------------------------------------
create or replace function public.mg_push_category_eligible(p_user uuid, p_category text)
returns boolean language sql stable security definer set search_path = public as $mg$
  select p_user is not null
    and exists (select 1 from public.profiles pr where pr.id = p_user and pr.deleted_at is null and pr.restricted_at is null)
    and case p_category
      -- any signed-in account can be invited, can have a join request decided, and can be assigned or have an inspection decided
      when 'company_invitation'     then true
      when 'join_decision'          then true
      when 'inspection_assignment'  then true
      when 'inspection_decision'    then true
      -- people who hold (or held) a company membership
      when 'membership_decision'    then exists (select 1 from public.organization_members m where m.user_id = p_user)
      when 'role_change'            then exists (select 1 from public.organization_members m where m.user_id = p_user)
      -- company administrators only
      when 'company_join_request'   then exists (select 1 from public.organization_members m
                                                  where m.user_id = p_user and m.org_role = 'company_admin' and m.status = 'active')
      when 'company_status'         then exists (select 1 from public.organization_members m
                                                  where m.user_id = p_user and m.org_role = 'company_admin' and m.status = 'active')
      when 'site_status'            then exists (select 1 from public.organization_members m
                                                  where m.user_id = p_user and m.org_role = 'company_admin' and m.status = 'active')
      when 'ministry_notice'        then exists (select 1 from public.organization_members m
                                                  where m.user_id = p_user and m.org_role = 'company_admin' and m.status = 'active')
      -- corrective actions: the roles that can act on them (0046) and Ministry staff in scope
      when 'ca_deadline'            then public.mg_ca_notice_eligible(p_user)
      when 'ca_decision'            then public.mg_ca_notice_eligible(p_user)
      -- developers only
      when 'help_ticket'            then exists (
        select 1 from public.platform_developers d join auth.users u on u.id = d.user_id
         where d.user_id = p_user and d.revoked_at is null and u.email_confirmed_at is not null)
      -- people allowed to schedule an export
      when 'export_ready'           then public.mg_export_report_allowed(p_user, 'company_oversight')
                                      or public.mg_export_report_allowed(p_user, 'licence_expiry')
      -- JSA reviews: administrators, site managers, safety officers and supervisors of an approved company
      when 'jsa_review'             then exists (select 1 from public.organization_members m
                                                  join public.organizations o on o.id = m.organization_id and o.status = 'approved'
                                                  where m.user_id = p_user and m.status = 'active'
                                                    and m.org_role in ('company_admin', 'site_manager', 'safety_officer', 'supervisor'))
      else false end
$mg$;

create or replace function public.mg_push_prefs_set(p_prefs jsonb)
returns void language plpgsql security definer set search_path = public as $mg$
declare k text; v jsonb;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if public.mg_is_anonymous() then raise exception 'FORBIDDEN: guest sessions have no notification settings'; end if;
  if exists (select 1 from public.profiles where id = auth.uid() and (restricted_at is not null or deleted_at is not null)) then
    raise exception 'FORBIDDEN: this account is restricted';
  end if;
  if p_prefs is null or jsonb_typeof(p_prefs) <> 'object' or (select count(*) from jsonb_object_keys(p_prefs)) not between 1 and 15 then
    raise exception 'INVALID: send an object of category: true/false (1 to 15 categories)';
  end if;
  for k, v in select * from jsonb_each(p_prefs) loop
    if not (k = any (public.mg_push_categories())) then raise exception 'INVALID: unknown notification category'; end if;
    if jsonb_typeof(v) <> 'boolean' then raise exception 'INVALID: each category must be true or false'; end if;
    if (v)::boolean and not public.mg_push_category_eligible(auth.uid(), k) then
      raise exception 'FORBIDDEN: this notification type is not available for your role';
    end if;
  end loop;
  for k, v in select * from jsonb_each(p_prefs) loop
    insert into public.push_preferences (user_id, category, enabled) values (auth.uid(), k, (v)::boolean)
    on conflict (user_id, category) do update set enabled = excluded.enabled, updated_at = now();
  end loop;
end;
$mg$;

create or replace function public.mg_push_audience_ok(p_user uuid, p_notification uuid)
returns boolean language plpgsql stable security definer set search_path = public as $mg$
declare n record; v_cat text; v_uuid constant text := '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
begin
  select kind, source_key, user_id into n from public.notifications where id = p_notification;
  if not found or n.user_id is distinct from p_user then return false; end if;
  v_cat := public.mg_push_category_for(n.kind, n.source_key);
  if v_cat is null or not public.mg_push_category_eligible(p_user, v_cat) then return false; end if;
  return case
    when n.kind = 'org_request' then n.source_key ~ ('^req:' || v_uuid || '$') and exists (
      select 1 from public.organization_members m
       where m.id = substr(n.source_key, 5)::uuid and m.status = 'pending'
         and exists (select 1 from public.organization_members a where a.organization_id = m.organization_id and a.user_id = p_user
                        and a.org_role = 'company_admin' and a.status = 'active'))
    when n.kind = 'org_invitation' and n.source_key ~ '^inv:' then
      n.source_key ~ ('^inv:' || v_uuid || '$') and exists (
        select 1 from public.organization_invitations i where i.id = substr(n.source_key, 5)::uuid and i.status = 'pending' and i.expires_at > now())
    -- the person who sent an invitation is told it was accepted
    when n.kind = 'org_invitation' and n.source_key ~ '^invacc:' then
      n.source_key ~ ('^invacc:' || v_uuid || '$') and exists (
        select 1 from public.organization_invitations i where i.id = substr(n.source_key, 8)::uuid and i.status = 'accepted' and i.created_by = p_user)
    -- the person whose join request was decided
    when n.kind = 'org_decision' then
      n.source_key ~ ('^dec:' || v_uuid || '$') and exists (
        select 1 from public.organization_members m where m.id = substr(n.source_key, 5)::uuid and m.user_id = p_user)
    -- a worker moved between sites, and the administrators and site managers told about it (key role:site:<event>)
    when n.kind = 'org_role' and n.source_key ~ '^role:site:' then
      n.source_key ~ ('^role:site:' || v_uuid || '$') and exists (
        select 1 from public.organization_members m where m.user_id = p_user and m.status = 'active')
    when n.kind = 'org_role' and n.source_key ~ '^role:' then
      n.source_key ~ ('^role:' || v_uuid || ':') and exists (
        select 1 from public.organization_members m where m.id = split_part(n.source_key, ':', 2)::uuid and m.user_id = p_user and m.status = 'active')
    -- suspended / reinstated / removed: the person it happened to
    when n.kind = 'org_role' and n.source_key ~ '^(sus|rein|rm):' then
      n.source_key ~ ('^((sus|rein):' || v_uuid || ':[0-9]+|rm:' || v_uuid || ')$') and exists (
        select 1 from public.organization_members m where m.id = split_part(n.source_key, ':', 2)::uuid and m.user_id = p_user)
    when n.kind = 'org_status' and n.source_key ~ '^orgst:' then
      n.source_key ~ ('^orgst:' || v_uuid || ':') and exists (
        select 1 from public.organization_members a where a.organization_id = split_part(n.source_key, ':', 2)::uuid and a.user_id = p_user
                and a.org_role = 'company_admin' and a.status = 'active')
    when n.kind = 'org_status' and n.source_key ~ '^sitest:' then
      n.source_key ~ ('^sitest:' || v_uuid || ':') and exists (
        select 1 from public.sites s join public.organization_members a on a.organization_id = s.organization_id
         where s.id = split_part(n.source_key, ':', 2)::uuid and a.user_id = p_user and a.org_role = 'company_admin' and a.status = 'active')
    -- corrective actions: eligibility (checked above) is the rule; the row itself is the person's own derived item
    when n.kind in ('ca_deadline', 'ca_decision') then true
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
    when n.kind = 'jsa_review' then
      n.source_key ~ ('^jsa:(submitted|approved|returned):' || v_uuid || ':[0-9]+$') and exists (
        select 1 from public.job_safety_analyses j
         where j.id = split_part(n.source_key, ':', 3)::uuid
           and case split_part(n.source_key, ':', 2)
                 when 'submitted' then j.status = 'submitted' and public.mg_jsa_reviewer_ok(p_user, j.site_id, j.prepared_by)
                 when 'approved'  then j.status = 'approved' and not j.auto_approved and j.prepared_by = p_user
                 when 'returned'  then j.status = 'rejected' and j.prepared_by = p_user
                 else false end)
    else false end;
end;
$mg$;

notify pgrst, 'reload schema';
commit;

-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0118 — notification categories are role-targeted by the DATABASE.
--
-- WHY (read-only audit of notifications and push categories, 2026-12-21)
--   1. Corrective-action deadline notifications were built in the browser from every corrective action the person could READ.
--      Company workers and company supervisors can read them, but migration 0046 says only a company administrator, site manager
--      or safety officer may work them, so people who cannot act on an overdue action were told about it (bell and, if opted in, push).
--   2. mg_push_audience_ok ended in "else true": ca_deadline, ca_decision, join_decision, membership_decision and any future category
--      were delivered to whoever the row was addressed to, with no re-check of who that is.
--   3. The settings functions accepted every category from every signed-in account; only the screen hid two of them.
--   4. Any signed-in account could insert its own notification rows of any kind (grant + policy "notifications insert own").
--   5. Site-assignment push messages (key 'role:site:<id>') could never pass the delivery check; the "invitation accepted" message was
--      filed under a category described as "someone invited you".
--
-- WHAT THIS CHANGES (additive; no row is deleted or rewritten)
--   * mg_push_category_eligible(user, category): ONE rule per category saying who may have it. Used by the settings functions, the
--     queue and the delivery-time check, so the three can no longer disagree. Corrective-action categories: ACTIVE company administrator,
--     site manager or safety officer of an approved company (plus the legacy single-account operator with no membership row, exactly as
--     mg_can_work_corrective_actions), and Ministry staff roles admin / supervisor / inspector (unchanged).
--   * mg_push_categories_mine(): the categories the signed-in person may see, so the settings screen asks the database instead of
--     guessing from role names.
--   * mg_push_prefs_get returns false for a category the person may not have; mg_push_prefs_set refuses to TURN ON such a category
--     (turning one off is always allowed, so nobody is stuck with a stored choice).
--   * mg_push_enqueue and mg_push_audience_ok check eligibility first. mg_push_audience_ok is now DENY BY DEFAULT: every kind that
--     can be pushed has an explicit rule, including the four that had none, the site-assignment key and the accepted-invitation key.
--   * mg_notifications_sync (the browser's derived notifications) becomes SECURITY DEFINER with an allow-list: corrective-action items
--     only for people eligible for them, report-status items only for Ministry staff, every other kind is dropped and counted as
--     'rejected'. Corrective-action deadline rows a person is no longer eligible for are resolved on their next sync.
--   * Client INSERT on public.notifications is revoked and the "notifications insert own" policy dropped: the only client writer was
--     mg_notifications_sync, which now runs as the owner. Database functions (mg_notify and friends) are unaffected.
--
-- Not changed: Worker/Ministry Voice notices (their own privacy design), licence and grace-period notices (in-app only, already
-- addressed to company administrators and Ministry register staff), who a Ministry notice is sent to.
-- Idempotent. Rollback: supabase/maintenance/rollback_0118_notification_role_targeting.sql
-- ===========================================================================
begin;

-- 1. who may have each category -----------------------------------------------------------------------------------------------
create or replace function public.mg_ca_notice_eligible(p_user uuid)
returns boolean language sql stable security definer set search_path = public as $mg$
  select p_user is not null and (
    exists (select 1 from public.organization_members m join public.organizations o on o.id = m.organization_id
             where m.user_id = p_user and m.status = 'active' and o.status = 'approved'
               and m.org_role in ('company_admin', 'site_manager', 'safety_officer'))
    or (not exists (select 1 from public.organization_members m where m.user_id = p_user)
        and exists (select 1 from public.profiles pr where pr.id = p_user and pr.role::text = 'operator' and pr.deleted_at is null))
    or exists (select 1 from public.profiles pr where pr.id = p_user and pr.role::text in ('admin', 'supervisor', 'inspector') and pr.deleted_at is null))
$mg$;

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
      else false end
$mg$;

-- 2. what the signed-in person may see in settings ---------------------------------------------------------------------------
create or replace function public.mg_push_categories_mine()
returns jsonb language plpgsql stable security definer set search_path = public as $mg$
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if public.mg_is_anonymous() then raise exception 'FORBIDDEN: guest sessions have no notification settings'; end if;
  return coalesce((select jsonb_agg(c.category order by c.ord)
                     from unnest(public.mg_push_categories()) with ordinality as c(category, ord)
                    where public.mg_push_category_eligible(auth.uid(), c.category)), '[]'::jsonb);
end;
$mg$;

-- 3. settings: a category the person may not have is always off, and cannot be turned on ------------------------------------------
create or replace function public.mg_push_prefs_get()
returns jsonb language plpgsql stable security definer set search_path = public as $mg$
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if public.mg_is_anonymous() then raise exception 'FORBIDDEN: guest sessions have no notification settings'; end if;
  return (select jsonb_object_agg(c.category, coalesce(pp.enabled, false) and public.mg_push_category_eligible(auth.uid(), c.category))
            from unnest(public.mg_push_categories()) as c(category)
            left join public.push_preferences pp on pp.user_id = auth.uid() and pp.category = c.category);
end;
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
  if p_prefs is null or jsonb_typeof(p_prefs) <> 'object' or (select count(*) from jsonb_object_keys(p_prefs)) not between 1 and 14 then
    raise exception 'INVALID: send an object of category: true/false (1 to 14 categories)';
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

-- 4. queue: never queue a message for a person who may not have the category ---------------------------------------------------
create or replace function public.mg_push_enqueue(p_notification uuid)
returns uuid language plpgsql security definer set search_path = public as $mg$
declare n record; v_cat text; v_id uuid;
begin
  select id, user_id, kind, source_key into n from public.notifications where id = p_notification;
  if not found then return null; end if;
  v_cat := public.mg_push_category_for(n.kind, n.source_key);
  if v_cat is null then return null; end if;
  if not exists (select 1 from public.profiles p where p.id = n.user_id and p.deleted_at is null and p.restricted_at is null) then return null; end if;
  if not public.mg_push_category_eligible(n.user_id, v_cat) then return null; end if;
  if not exists (select 1 from public.push_preferences pp where pp.user_id = n.user_id and pp.category = v_cat and pp.enabled) then return null; end if;
  insert into public.general_push_outbox (user_id, notification_id, category)
  values (n.user_id, n.id, v_cat)
  on conflict (notification_id) do nothing
  returning id into v_id;
  return v_id;
end;
$mg$;

-- 5. delivery-time check: eligibility first, then one explicit rule per kind, DENY BY DEFAULT ------------------------------------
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
    else false end;
end;
$mg$;

-- 6. the browser's derived notifications: allow-listed and role-checked by the database ------------------------------------------
create or replace function public.mg_notifications_sync(p_items jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public
as $mg$
declare
  uid       uuid := auth.uid();
  n_in      integer;
  n_new     integer := 0;
  n_resolve integer := 0;
  n_reject  integer := 0;
  v_ca      boolean;
  v_staff   boolean;
begin
  if uid is null then
    raise exception 'UNAUTHENTICATED: sign in to sync notifications';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'INVALID_INPUT: p_items must be a JSON array';
  end if;
  n_in := jsonb_array_length(p_items);
  if n_in > 500 then
    raise exception 'INVALID_INPUT: at most 500 notifications per sync';
  end if;

  v_ca    := public.mg_ca_notice_eligible(uid);
  v_staff := exists (select 1 from public.profiles pr where pr.id = uid and pr.role::text in ('admin', 'supervisor', 'inspector') and pr.deleted_at is null);

  select count(*) into n_reject
    from jsonb_to_recordset(p_items) as i(kind text)
   where not ((i.kind in ('ca_deadline', 'ca_decision') and v_ca) or (i.kind = 'report_status' and v_staff));

  with ins as (
    insert into public.notifications
      (user_id, source_key, kind, severity, title, body, link_to, event_at)
    select uid, i.source_key, i.kind, i.severity, i.title,
           coalesce(i.body, ''), i.link_to, i.event_at
      from jsonb_to_recordset(p_items) as i(
             source_key text, kind text, severity text, title text,
             body text, link_to text, event_at timestamptz)
     where (i.kind in ('ca_deadline', 'ca_decision') and v_ca) or (i.kind = 'report_status' and v_staff)
    on conflict (user_id, source_key) do nothing
    returning 1
  )
  select count(*) into n_new from ins;

  -- Deadline notifications are STATE ("this is due soon"), not events: once the condition is no longer derived (or the person is no
  -- longer eligible for it) they are resolved, not left stale.
  with upd as (
    update public.notifications n
       set resolved_at = now()
     where n.user_id = uid
       and n.kind = 'ca_deadline'
       and n.resolved_at is null
       and (not v_ca or not exists (
             select 1
               from jsonb_to_recordset(p_items) as i(source_key text)
              where i.source_key = n.source_key))
    returning 1
  )
  select count(*) into n_resolve from upd;

  return jsonb_build_object('received', n_in, 'inserted', n_new, 'resolved', n_resolve, 'rejected', n_reject);
end
$mg$;

-- 7. no client writes to public.notifications any more ---------------------------------------------------------------------------
drop policy if exists "notifications insert own" on public.notifications;
revoke insert on public.notifications from authenticated;

-- privileges ------------------------------------------------------------------------------------------------------------------------
revoke all on function public.mg_push_category_eligible(uuid, text), public.mg_ca_notice_eligible(uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.mg_push_categories_mine() from public, anon, authenticated, service_role;
grant execute on function public.mg_push_categories_mine() to authenticated;
revoke all on function public.mg_push_prefs_get(), public.mg_push_prefs_set(jsonb) from public, anon, authenticated, service_role;
grant execute on function public.mg_push_prefs_get(), public.mg_push_prefs_set(jsonb) to authenticated;
revoke all on function public.mg_push_enqueue(uuid) from public, anon, authenticated, service_role;
grant execute on function public.mg_push_enqueue(uuid) to service_role;
revoke all on function public.mg_push_audience_ok(uuid, uuid) from public, anon, authenticated, service_role;
revoke execute on function public.mg_notifications_sync(jsonb) from public, anon;
grant execute on function public.mg_notifications_sync(jsonb) to authenticated;

commit;

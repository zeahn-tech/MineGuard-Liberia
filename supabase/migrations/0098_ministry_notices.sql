-- ============================================================================
-- MINEGUARD LIBERIA — migration 0098: Ministry notices (one notice to every company administrator)
--
-- WHAT. A Ministry administrator can write ONE notice and send it, in a single step, to the
-- administrators of every approved company (or only those with a site in chosen counties).
--
--   * ministry_notices           the permanent record of each notice: text, urgency, audience,
--                                who sent it and when, how many companies / administrators got it.
--                                Immutable. Closed to clients (RLS on, no policy, no grant);
--                                reachable only through the three functions below. Audited.
--   * mg_notice_preview(counties)  how many companies / administrators a notice would reach (the
--                                send screen shows this before anything is sent).
--   * mg_notice_send(...)        sends the notice. ALL-OR-NOTHING: either every recipient gets the
--                                in-app notification or nothing is created. Safe to retry: the
--                                same request id never sends twice. Rate-limited per sender.
--   * mg_notice_history(limit)   the Ministry's sent notices with delivery and read counts
--                                (counts only — never who read it).
--
-- WHO. Permission 'notices.broadcast' (granted to the Ministry 'admin' role; the platform
-- developer passes every permission check, as for all other permissions). Company
-- administrators can only RECEIVE: they read their own copy of a notice in their own inbox.
--
-- RECIPIENTS. Active company administrators of APPROVED companies, whose account is neither
-- deleted nor restricted. With a county list: only companies that have at least one site in one
-- of those counties. Nobody else ever receives a notice, and a person who is removed or demoted
-- before a queued push is delivered no longer receives it (audience re-check, as in 0074).
--
-- PUSH. A twelfth opt-in category, 'ministry_notice' (default OFF, like the others except 0097's inspection_decision). It rides
-- the existing pipeline unchanged: content-free payload (the phone says only "You have a new
-- MineGuard notification"), per-user/per-category rate limit, 6-hour expiry, eligibility
-- re-checked at delivery.
--
-- Idempotent (drop-if-exists / create-or-replace / on conflict). Existing preferences, queued
-- messages and notifications are untouched.
-- ROLLBACK: supabase/maintenance/rollback_0098_ministry_notices.sql
-- ============================================================================

begin;

-- A. permission ---------------------------------------------------------------------------------------------------------
insert into public.permissions (role, permission) values
  ('admin', 'notices.broadcast')
on conflict do nothing;

-- B. the permanent record -----------------------------------------------------------------------------------------------
create table if not exists public.ministry_notices (
  id                uuid primary key default gen_random_uuid(),
  request_id        uuid not null unique,                         -- makes a retry harmless
  title             text not null check (char_length(title) between 3 and 150),
  body              text not null check (char_length(body) between 10 and 1000),
  severity          text not null default 'info' check (severity in ('info', 'warning', 'urgent')),
  audience_counties text[] check (audience_counties is null or cardinality(audience_counties) between 1 and 15),
  company_count     integer not null check (company_count >= 1),
  recipient_count   integer not null check (recipient_count >= 1),
  sent_by           uuid not null references public.profiles(id),
  sent_at           timestamptz not null default now()
);
create index if not exists ministry_notices_sent_at_idx on public.ministry_notices (sent_at desc);
create index if not exists ministry_notices_sender_idx  on public.ministry_notices (sent_by, sent_at desc);

alter table public.ministry_notices enable row level security;
revoke all on table public.ministry_notices from public, anon, authenticated;

-- a sent notice is a record: it can never be edited or deleted (by anyone, definer functions included)
create or replace function public.mg_ministry_notices_immutable()
returns trigger language plpgsql set search_path = public as $mg$
begin
  raise exception 'IMMUTABLE: a sent notice cannot be changed or deleted';
end;
$mg$;
revoke all on function public.mg_ministry_notices_immutable() from public, anon, authenticated;
drop trigger if exists ministry_notices_immutable on public.ministry_notices;
create trigger ministry_notices_immutable
  before update or delete on public.ministry_notices
  for each row execute function public.mg_ministry_notices_immutable();

drop trigger if exists ministry_notices_audit on public.ministry_notices;
create trigger ministry_notices_audit
  after insert on public.ministry_notices
  for each row execute function public.mg_audit_row();

-- C. notification kind + the twelfth push category ---------------------------------------------------------------------
alter table public.notifications drop constraint if exists notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check
  check (kind in ('ca_deadline','ca_decision','report_status',
                  'org_invitation','org_request','org_decision','org_role','org_status',
                  'org_site_request','worker_voice','inspection_assignment','inspection_decision','ministry_notice'));

alter table public.push_preferences drop constraint if exists push_preferences_category_check;
alter table public.push_preferences add constraint push_preferences_category_check
  check (category = any (array['company_invitation','company_join_request','join_decision','membership_decision','role_change','company_status','site_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision','ministry_notice']));

alter table public.general_push_outbox drop constraint if exists general_push_outbox_category_check;
alter table public.general_push_outbox add constraint general_push_outbox_category_check
  check (category = any (array['company_invitation','company_join_request','join_decision','membership_decision','role_change','company_status','site_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision','ministry_notice']));

create or replace function public.mg_push_categories()
returns text[] language sql immutable set search_path = public as $mg$
  select array['company_invitation','company_join_request','join_decision','membership_decision','role_change',
               'company_status','site_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision','ministry_notice']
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
    else null end
$mg$;

drop trigger if exists mg_notifications_enqueue_push on public.notifications;
create trigger mg_notifications_enqueue_push
  after insert on public.notifications
  for each row
  when (new.kind = any (array['org_invitation','org_request','org_decision','org_role','org_status','ca_deadline','ca_decision','inspection_assignment','inspection_decision','ministry_notice']))
  execute function public.mg_notifications_enqueue_push();

-- the settings RPC accepted 1..11 categories; it now accepts 1..12
create or replace function public.mg_push_prefs_set(p_prefs jsonb)
returns void language plpgsql security definer set search_path = public as $mg$
declare k text; v jsonb;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if public.mg_is_anonymous() then raise exception 'FORBIDDEN: guest sessions have no notification settings'; end if;
  if exists (select 1 from public.profiles where id = auth.uid() and (restricted_at is not null or deleted_at is not null)) then
    raise exception 'FORBIDDEN: this account is restricted';
  end if;
  if p_prefs is null or jsonb_typeof(p_prefs) <> 'object' or (select count(*) from jsonb_object_keys(p_prefs)) not between 1 and 12 then
    raise exception 'INVALID: send an object of category: true/false (1 to 12 categories)';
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

-- audience re-check at delivery time (0097 body + one rule): the person must still be an active
-- administrator of an approved company, and the notice must exist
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
    else true end;
end;
$mg$;
revoke all on function public.mg_push_audience_ok(uuid, uuid) from public, anon, authenticated, service_role;

-- D. internal helpers (not callable by clients) -------------------------------------------------------------------------
-- validates + normalises a county list; null / empty means "every county"
create or replace function public.mg_notice_counties(p_counties text[])
returns text[] language plpgsql stable security definer set search_path = public as $mg$
declare v_clean text[]; v_bad text;
begin
  if p_counties is null or cardinality(p_counties) = 0 then return null; end if;
  select coalesce(array_agg(distinct btrim(c) order by btrim(c)), '{}') into v_clean from unnest(p_counties) as c;
  if cardinality(v_clean) = 0 then return null; end if;
  select c into v_bad from unnest(v_clean) as c
   where not exists (select 1 from public.county_codes cc where cc.county = c) limit 1;
  if v_bad is not null then raise exception 'INVALID_INPUT: unknown county'; end if;
  return v_clean;
end;
$mg$;
revoke all on function public.mg_notice_counties(text[]) from public, anon, authenticated;

-- the people a notice reaches RIGHT NOW (one row per administrator)
create or replace function public.mg_notice_recipients(p_counties text[])
returns table (user_id uuid, organization_id uuid)
language sql stable security definer set search_path = public as $mg$
  select m.user_id, m.organization_id
    from public.organization_members m
    join public.organizations o on o.id = m.organization_id and o.status = 'approved'
    join public.profiles p on p.id = m.user_id and p.deleted_at is null and p.restricted_at is null
   where m.org_role = 'company_admin'
     and m.status = 'active'
     and (p_counties is null
          or exists (select 1 from public.sites s
                      where s.organization_id = m.organization_id and s.county = any (p_counties)))
$mg$;
revoke all on function public.mg_notice_recipients(text[]) from public, anon, authenticated;

-- the caller must be allowed to send notices (developer passes) and have a live, unrestricted account
create or replace function public.mg_notice_require_sender()
returns void language plpgsql stable security definer set search_path = public as $mg$
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  if public.mg_is_anonymous() then raise exception 'FORBIDDEN: guest sessions cannot send notices'; end if;
  if exists (select 1 from public.profiles where id = auth.uid() and (restricted_at is not null or deleted_at is not null)) then
    raise exception 'FORBIDDEN: this account is restricted';
  end if;
  if not public.mg_has_permission('notices.broadcast') then
    raise exception 'FORBIDDEN: only a Ministry administrator can send notices to companies';
  end if;
end;
$mg$;
revoke all on function public.mg_notice_require_sender() from public, anon, authenticated;

-- E. preview -------------------------------------------------------------------------------------------------------------
create or replace function public.mg_notice_preview(p_counties text[] default null)
returns jsonb language plpgsql stable security definer set search_path = public as $mg$
declare v_c text[]; v_companies integer; v_people integer;
begin
  perform public.mg_notice_require_sender();
  v_c := public.mg_notice_counties(p_counties);
  select count(distinct r.organization_id), count(*) into v_companies, v_people from public.mg_notice_recipients(v_c) r;
  return jsonb_build_object('companies', v_companies, 'recipients', v_people, 'counties', to_jsonb(v_c));
end;
$mg$;

-- F. send ----------------------------------------------------------------------------------------------------------------
create or replace function public.mg_notice_send(
  p_request_id uuid, p_title text, p_body text, p_severity text default 'info', p_counties text[] default null)
returns jsonb language plpgsql security definer set search_path = public as $mg$
declare
  v_title text := btrim(coalesce(p_title, ''));
  v_body  text := btrim(coalesce(p_body, ''));
  v_c text[]; v_id uuid; v_companies integer; v_people integer; v_inserted integer; v_existing public.ministry_notices;
  c_hourly_limit constant integer := 10;
begin
  perform public.mg_notice_require_sender();
  if p_request_id is null then raise exception 'INVALID_INPUT: a request id is required'; end if;

  -- one send at a time per sender: a double click or a parallel retry waits here, then finds the first notice below
  perform pg_advisory_xact_lock(hashtextextended('mg_notice_send:' || auth.uid()::text, 0));

  -- a retry of a notice that was already sent returns that notice and sends nothing
  select * into v_existing from public.ministry_notices where request_id = p_request_id;
  if found then
    if v_existing.sent_by is distinct from auth.uid() then raise exception 'INVALID_INPUT: this request id was already used'; end if;
    return jsonb_build_object('id', v_existing.id, 'companies', v_existing.company_count,
                              'recipients', v_existing.recipient_count, 'duplicate', true);
  end if;

  if char_length(v_title) not between 3 and 150 then raise exception 'INVALID_INPUT: the title must be 3 to 150 characters'; end if;
  if char_length(v_body)  not between 10 and 1000 then raise exception 'INVALID_INPUT: the message must be 10 to 1000 characters'; end if;
  if p_severity is null or p_severity not in ('info', 'warning', 'urgent') then raise exception 'INVALID_INPUT: unknown urgency'; end if;
  v_c := public.mg_notice_counties(p_counties);

  -- one sender cannot flood the companies: at most 10 notices an hour (counted under the lock above)
  if (select count(*) from public.ministry_notices where sent_by = auth.uid() and sent_at > now() - interval '1 hour') >= c_hourly_limit then
    raise exception 'RATE_LIMITED: at most % notices can be sent per hour', c_hourly_limit;
  end if;

  select count(distinct r.organization_id), count(*) into v_companies, v_people from public.mg_notice_recipients(v_c) r;
  if v_people = 0 then raise exception 'NO_RECIPIENTS: no company administrator matches this audience'; end if;

  insert into public.ministry_notices (request_id, title, body, severity, audience_counties, company_count, recipient_count, sent_by)
  values (p_request_id, v_title, v_body, p_severity, v_c, v_companies, v_people, auth.uid())
  returning id into v_id;

  -- all-or-nothing: a single statement; any failure rolls the whole send back
  perform set_config('mg.notify', '1', true);
  insert into public.notifications (user_id, source_key, kind, severity, title, body, link_to, event_at)
  select r.user_id, 'mnotice:' || v_id, 'ministry_notice', p_severity, v_title, v_body, '/operate/notices', now()
    from public.mg_notice_recipients(v_c) r;
  get diagnostics v_inserted = row_count;
  perform set_config('mg.notify', '0', true);

  if v_inserted <> v_people then
    raise exception 'DELIVERY_MISMATCH: expected % recipients but delivered %; nothing was sent', v_people, v_inserted;
  end if;
  return jsonb_build_object('id', v_id, 'companies', v_companies, 'recipients', v_people, 'duplicate', false);
end;
$mg$;

-- G. history (counts only) ----------------------------------------------------------------------------------------------
create or replace function public.mg_notice_history(p_limit integer default 50)
returns table (
  id uuid, title text, body text, severity text, audience_counties text[],
  company_count integer, recipient_count integer, read_count bigint, sent_at timestamptz, sent_by_name text)
language plpgsql stable security definer set search_path = public as $mg$
begin
  perform public.mg_notice_require_sender();
  return query
    select n.id, n.title, n.body, n.severity, n.audience_counties, n.company_count, n.recipient_count,
           (select count(*) from public.notifications x where x.source_key = 'mnotice:' || n.id and x.read_at is not null),
           n.sent_at,
           coalesce(nullif(btrim(p.name), ''), 'Ministry')
      from public.ministry_notices n
      left join public.profiles p on p.id = n.sent_by
     order by n.sent_at desc
     limit greatest(1, least(coalesce(p_limit, 50), 200));
end;
$mg$;

revoke all on function public.mg_notice_preview(text[]) from public, anon;
revoke all on function public.mg_notice_send(uuid, text, text, text, text[]) from public, anon;
revoke all on function public.mg_notice_history(integer) from public, anon;
grant execute on function public.mg_notice_preview(text[]) to authenticated;
grant execute on function public.mg_notice_send(uuid, text, text, text, text[]) to authenticated;
grant execute on function public.mg_notice_history(integer) to authenticated;

commit;

-- ============================================================================
-- MINEGUARD LIBERIA — migration 0105: "Report a problem" becomes a ticket form
--
-- WHAT THIS ADDS (purely additive; migration 0104 and its RPC are left untouched)
--   A. help_requests gains: summary, category, contact_name, contact_email. All nullable, so reports sent before this
--      migration (and by an older app build still calling mg_submit_help_request) keep working.
--   B. mg_submit_help_ticket()  the write path of the new form: name, email, a short summary, the detailed behaviour
--                               (stored in the existing description column), a category and an optional screenshot.
--                               Same rules as 0104: signed-in, non-anonymous, active account; own-folder screenshot;
--                               5 reports per hour (shares the 0104 rate-limit bucket).
--   C. mg_developer_help_tickets() the developer inbox including the new fields (the 0104 inbox function is kept as is,
--                               so 0104 stays replayable); still developers only.
--
-- Idempotent. One transaction. Rollback: supabase/maintenance/rollback_0105_help_request_ticket_fields.sql
-- ============================================================================

begin;

-- A. columns -----------------------------------------------------------------------------------
alter table public.help_requests add column if not exists summary       text;
alter table public.help_requests add column if not exists category      text;
alter table public.help_requests add column if not exists contact_name  text;
alter table public.help_requests add column if not exists contact_email text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'help_requests_summary_len' and conrelid = 'public.help_requests'::regclass) then
    alter table public.help_requests add constraint help_requests_summary_len
      check (summary is null or char_length(summary) between 5 and 120);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'help_requests_category_ok' and conrelid = 'public.help_requests'::regclass) then
    alter table public.help_requests add constraint help_requests_category_ok
      check (category is null or category in (
        'account_login', 'map_sites', 'inspections', 'incidents_emergency', 'community_reports',
        'notifications', 'slow_or_crashing', 'display_layout', 'other'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'help_requests_contact_name_len' and conrelid = 'public.help_requests'::regclass) then
    alter table public.help_requests add constraint help_requests_contact_name_len
      check (contact_name is null or char_length(contact_name) between 1 and 120);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'help_requests_contact_email_len' and conrelid = 'public.help_requests'::regclass) then
    alter table public.help_requests add constraint help_requests_contact_email_len
      check (contact_email is null or char_length(contact_email) between 3 and 254);
  end if;
end $$;

-- B. submit ------------------------------------------------------------------------------------
create or replace function public.mg_submit_help_ticket(
  p_name            text,
  p_email           text,
  p_summary         text,
  p_description     text,
  p_category        text,
  p_page_path       text default null,
  p_user_agent      text default null,
  p_screenshot_path text default null
)
returns jsonb
language plpgsql
security definer set search_path = public
as $mg$
declare
  v_uid     uuid := auth.uid();
  v_name    text := btrim(coalesce(p_name, ''));
  v_email   text := btrim(coalesce(p_email, ''));
  v_summary text := btrim(coalesce(p_summary, ''));
  v_desc    text := btrim(coalesce(p_description, ''));
  v_cat     text := btrim(coalesce(p_category, ''));
  v_page    text := nullif(btrim(coalesce(p_page_path, '')), '');
  v_ua      text := nullif(btrim(coalesce(p_user_agent, '')), '');
  v_shot    text := nullif(btrim(coalesce(p_screenshot_path, '')), '');
  v_role    text;
  v_count   integer;
  v_id      uuid;
begin
  if v_uid is null or public.mg_is_anonymous() then
    raise exception 'UNAUTHENTICATED: sign in to report a problem';
  end if;
  select p.role::text into v_role from public.profiles p where p.id = v_uid and p.deleted_at is null;
  if not found then
    raise exception 'UNREGISTERED_USER';
  end if;
  if char_length(v_name) not between 1 and 120 then
    raise exception 'INVALID_INPUT: enter your name';
  end if;
  if char_length(v_email) not between 3 and 254 or v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'INVALID_INPUT: enter a valid email address';
  end if;
  if char_length(v_summary) not between 5 and 120 then
    raise exception 'INVALID_INPUT: summarise the problem in 5 to 120 characters';
  end if;
  if char_length(v_desc) not between 10 and 2000 then
    raise exception 'INVALID_INPUT: describe the problem in 10 to 2000 characters';
  end if;
  if v_cat not in ('account_login', 'map_sites', 'inspections', 'incidents_emergency', 'community_reports',
                   'notifications', 'slow_or_crashing', 'display_layout', 'other') then
    raise exception 'INVALID_INPUT: choose a category';
  end if;
  if v_page is not null then v_page := left(v_page, 300); end if;
  if v_ua is not null then v_ua := left(v_ua, 300); end if;

  if v_shot is not null then
    if v_shot !~ ('^' || v_uid::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp)$') then
      raise exception 'INVALID_INPUT: the attachment reference is not valid';
    end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'help-screenshots' and o.name = v_shot) then
      raise exception 'INVALID_INPUT: the attachment was not uploaded; try again';
    end if;
    if exists (select 1 from public.help_requests h where h.screenshot_path = v_shot) then
      raise exception 'INVALID_INPUT: this attachment is already attached to a report';
    end if;
  end if;

  insert into public.rate_limits (bucket, count, window_start)
  values ('help-request-user:' || v_uid::text, 1, now())
  on conflict (bucket) do update
    set count = case when public.rate_limits.window_start < now() - interval '1 hour'
                     then 1 else public.rate_limits.count + 1 end,
        window_start = case when public.rate_limits.window_start < now() - interval '1 hour'
                            then now() else public.rate_limits.window_start end
  returning count into v_count;
  if v_count > 5 then
    raise exception 'RATE_LIMITED: you have sent several problem reports in the last hour; try again later';
  end if;

  insert into public.help_requests
    (reporter_id, reporter_role, summary, description, category, contact_name, contact_email, page_path, user_agent, screenshot_path)
  values
    (v_uid, v_role, v_summary, v_desc, v_cat, v_name, v_email, v_page, v_ua, v_shot)
  returning id into v_id;
  return jsonb_build_object('id', v_id);
end;
$mg$;
revoke all on function public.mg_submit_help_ticket(text, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.mg_submit_help_ticket(text, text, text, text, text, text, text, text) to authenticated;

-- C. developer inbox with the ticket fields -----------------------------------------------------
create or replace function public.mg_developer_help_tickets(p_status text default null)
returns table (
  id              uuid,
  reporter_name   text,
  reporter_role   text,
  summary         text,
  category        text,
  contact_name    text,
  contact_email   text,
  description     text,
  page_path       text,
  user_agent      text,
  screenshot_path text,
  status          text,
  developer_note  text,
  created_at      timestamptz,
  updated_at      timestamptz
)
language plpgsql stable
security definer set search_path = public
as $mg$
begin
  if not public.mg_is_developer() then
    raise exception 'FORBIDDEN: developers only';
  end if;
  return query
    select h.id, pr.name::text, h.reporter_role, h.summary, h.category, h.contact_name, h.contact_email,
           h.description, h.page_path, h.user_agent, h.screenshot_path,
           h.status, h.developer_note, h.created_at, h.updated_at
      from public.help_requests h
      left join public.profiles pr on pr.id = h.reporter_id
     where p_status is null or h.status = p_status
     order by h.created_at desc
     limit 200;
end;
$mg$;
revoke all on function public.mg_developer_help_tickets(text) from public, anon;
grant execute on function public.mg_developer_help_tickets(text) to authenticated;

commit;

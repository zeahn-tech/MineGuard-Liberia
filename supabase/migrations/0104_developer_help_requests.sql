-- ============================================================================
-- MINEGUARD LIBERIA — migration 0104: "Report a problem" help requests (developer-only inbox)
--
-- WHAT THIS ADDS (purely additive: no existing table, function, policy or trigger is changed)
--   A. help_requests            one row per problem report: description, the screen the person was on, an optional
--                               screenshot. No client privileges at all; RPCs only.
--   B. help-screenshots bucket  PRIVATE, 5 MB, PNG / JPEG / WebP only. Any signed-in, non-anonymous account may upload
--                               into its OWN folder (<uid>/<uuid>.<ext>); only developers (mg_is_developer(), 0085) can
--                               read. The reporter, the company, the Ministry and the public cannot read these files.
--   C. mg_submit_help_request() the only write path for people. Any signed-in, non-anonymous, active account (public,
--                               company member or Ministry staff). Rate limited.
--   D. mg_developer_help_requests() / mg_developer_set_help_request()
--                               developer-only inbox and triage (status + private note).
--
-- ACCESS: "developer only" is enforced by the database (mg_is_developer()), not by hiding a menu item.
-- ACCOUNT DELETION: help_requests.reporter_id references profiles ON DELETE SET NULL and the table is not audited
--   (no mg_audit_row trigger), so the existing deletion routine neither sees nor needs to change for it. The report
--   stays for the developer, detached from the person. Their screenshot file is not removed automatically.
-- PRIVACY: a screenshot can show anything on the screen. The app says so before upload. Developers should delete
--   screenshots once resolved (status 'resolved' / 'wont_fix' is the signal for a later retention job).
--
-- Idempotent. One transaction. Rollback: supabase/maintenance/rollback_0104_developer_help_requests.sql
-- ============================================================================

begin;

-- A. table -------------------------------------------------------------------------------------
create table if not exists public.help_requests (
  id              uuid primary key default gen_random_uuid(),
  reporter_id     uuid references public.profiles(id) on delete set null,
  reporter_role   text,
  description     text not null check (char_length(description) between 10 and 2000),
  page_path       text check (page_path is null or char_length(page_path) <= 300),
  user_agent      text check (user_agent is null or char_length(user_agent) <= 300),
  screenshot_path text check (screenshot_path is null or char_length(screenshot_path) <= 200),
  status          text not null default 'new' check (status in ('new', 'in_progress', 'resolved', 'wont_fix')),
  developer_note  text check (developer_note is null or char_length(developer_note) <= 2000),
  created_at      timestamptz not null default now(),
  updated_at      timestamptz,
  updated_by      uuid,
  row_version     integer not null default 1
);
create index if not exists help_requests_queue_idx on public.help_requests (status, created_at desc);

alter table public.help_requests enable row level security;
revoke all on table public.help_requests from public, anon, authenticated;   -- RPCs only
-- no policy: only SECURITY DEFINER code (and the owner) reads or writes it

drop trigger if exists help_requests_touch on public.help_requests;
create trigger help_requests_touch before insert or update on public.help_requests
  for each row execute function public.mg_touch_row();
-- Deliberately NOT audited (no mg_audit_row trigger): see ACCOUNT DELETION above.

-- A2. policy helper. plpgsql on purpose: a storage policy that named mg_is_developer() directly would pin that function
--     (migration 0085 could no longer be rolled back). The wrapper keeps the rule in one place, and if the underlying
--     function is ever removed the call raises, so access fails closed.
create or replace function public.mg_help_is_developer()
returns boolean
language plpgsql stable
security definer set search_path = public
as $mg$
begin
  return coalesce(public.mg_is_developer(), false);
end;
$mg$;
revoke all on function public.mg_help_is_developer() from public, anon;
grant execute on function public.mg_help_is_developer() to authenticated;

-- B. private bucket + storage policies ---------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit)
values ('help-screenshots', 'help-screenshots', false, 5242880)
on conflict (id) do update
  set public = excluded.public, file_size_limit = excluded.file_size_limit;

do $$
begin
  if exists (select 1 from information_schema.columns
              where table_schema = 'storage' and table_name = 'buckets'
                and column_name = 'allowed_mime_types') then
    update storage.buckets
       set allowed_mime_types = array['image/png', 'image/jpeg', 'image/webp']
     where id = 'help-screenshots';
  end if;
end $$;

drop policy if exists "help screenshots insert own" on storage.objects;
drop policy if exists "help screenshots developer read" on storage.objects;
drop policy if exists "help screenshots developer delete" on storage.objects;

-- write: only into the caller's own folder, with the exact file name shape the RPC accepts; never update or overwrite
create policy "help screenshots insert own" on storage.objects for insert to authenticated
  with check (
    bucket_id = 'help-screenshots'
    and not public.mg_is_anonymous()
    and name ~ ('^' || auth.uid()::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp)$')
  );
-- read and delete: developers only
create policy "help screenshots developer read" on storage.objects for select to authenticated
  using (bucket_id = 'help-screenshots' and public.mg_help_is_developer());
create policy "help screenshots developer delete" on storage.objects for delete to authenticated
  using (bucket_id = 'help-screenshots' and public.mg_help_is_developer());

-- C. submit --------------------------------------------------------------------------------------
create or replace function public.mg_submit_help_request(
  p_description     text,
  p_page_path       text default null,
  p_user_agent      text default null,
  p_screenshot_path text default null
)
returns jsonb
language plpgsql
security definer set search_path = public
as $mg$
declare
  v_uid   uuid := auth.uid();
  v_desc  text := btrim(coalesce(p_description, ''));
  v_page  text := nullif(btrim(coalesce(p_page_path, '')), '');
  v_ua    text := nullif(btrim(coalesce(p_user_agent, '')), '');
  v_shot  text := nullif(btrim(coalesce(p_screenshot_path, '')), '');
  v_role  text;
  v_count integer;
  v_id    uuid;
begin
  if v_uid is null or public.mg_is_anonymous() then
    raise exception 'UNAUTHENTICATED: sign in to report a problem';
  end if;
  select p.role::text into v_role from public.profiles p where p.id = v_uid and p.deleted_at is null;
  if not found then
    raise exception 'UNREGISTERED_USER';
  end if;
  if char_length(v_desc) not between 10 and 2000 then
    raise exception 'INVALID_INPUT: describe the problem in 10 to 2000 characters';
  end if;
  if v_page is not null then v_page := left(v_page, 300); end if;
  if v_ua is not null then v_ua := left(v_ua, 300); end if;

  if v_shot is not null then
    -- must be the caller's own folder and an object that really exists in the private bucket
    if v_shot !~ ('^' || v_uid::text || '/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp)$') then
      raise exception 'INVALID_INPUT: the screenshot reference is not valid';
    end if;
    if not exists (select 1 from storage.objects o where o.bucket_id = 'help-screenshots' and o.name = v_shot) then
      raise exception 'INVALID_INPUT: the screenshot was not uploaded; try again';
    end if;
    if exists (select 1 from public.help_requests h where h.screenshot_path = v_shot) then
      raise exception 'INVALID_INPUT: this screenshot is already attached to a report';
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

  insert into public.help_requests (reporter_id, reporter_role, description, page_path, user_agent, screenshot_path)
  values (v_uid, v_role, v_desc, v_page, v_ua, v_shot)
  returning id into v_id;
  return jsonb_build_object('id', v_id);
end;
$mg$;
revoke all on function public.mg_submit_help_request(text, text, text, text) from public, anon;
grant execute on function public.mg_submit_help_request(text, text, text, text) to authenticated;

-- D. developer inbox -----------------------------------------------------------------------------
create or replace function public.mg_developer_help_requests(p_status text default null)
returns table (
  id              uuid,
  reporter_name   text,
  reporter_role   text,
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
    select h.id, pr.name::text, h.reporter_role, h.description, h.page_path, h.user_agent, h.screenshot_path,
           h.status, h.developer_note, h.created_at, h.updated_at
      from public.help_requests h
      left join public.profiles pr on pr.id = h.reporter_id
     where p_status is null or h.status = p_status
     order by h.created_at desc
     limit 200;
end;
$mg$;
revoke all on function public.mg_developer_help_requests(text) from public, anon;
grant execute on function public.mg_developer_help_requests(text) to authenticated;

create or replace function public.mg_developer_set_help_request(p_id uuid, p_status text, p_note text default null)
returns void
language plpgsql
security definer set search_path = public
as $mg$
declare
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
begin
  if not public.mg_is_developer() then
    raise exception 'FORBIDDEN: developers only';
  end if;
  if p_status not in ('new', 'in_progress', 'resolved', 'wont_fix') then
    raise exception 'INVALID_INPUT: unknown status';
  end if;
  if v_note is not null and char_length(v_note) > 2000 then
    raise exception 'INVALID_INPUT: note is at most 2000 characters';
  end if;
  update public.help_requests set status = p_status, developer_note = v_note where id = p_id;
  if not found then
    raise exception 'NOT_FOUND: no such problem report';
  end if;
end;
$mg$;
revoke all on function public.mg_developer_set_help_request(uuid, text, text) from public, anon;
grant execute on function public.mg_developer_set_help_request(uuid, text, text) to authenticated;

commit;

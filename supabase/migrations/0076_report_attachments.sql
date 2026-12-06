-- ============================================================================
-- MINEGUARD LIBERIA — migration 0076: reporter evidence for community reports
--
-- WHY
--   A community report could carry no evidence from the person who made it: only signed-in Ministry staff could attach
--   files (as "staff verification evidence"). This adds an OPTIONAL way for the reporter to send supporting photos, short
--   video, audio or a PDF with the report. Reporter files are kept apart from staff verification evidence on purpose:
--   they are UNVERIFIED claims, and a reviewer must always be able to tell the two apart.
--
-- WHAT THIS ADDS (purely additive: no existing table, function, policy, trigger or bucket is changed)
--   A. report_attachments       one row per reporter file. The bytes live in a NEW private bucket `report-uploads`.
--                               No original file name is stored (a name such as "John_0777.jpg" can identify someone):
--                               the server records a generic label (photo-1.jpg). No uploader identity is stored at all.
--   B. report_attachment_url_audit  one row per time staff open a file (definer-only, like evidence_url_audit).
--   C. mg_claim_report_attachment_slot()  called ONLY by the upload Edge Function (service role). The tracking code
--                               (a server-minted secret, same trust model as rate_report_by_code) is the credential. It
--                               enforces: per-network rate limit, report must still be awaiting triage, 72-hour window
--                               from submission, at most 5 files and 30 MB in total per report. It answers "not found"
--                               and "expired" identically so codes cannot be probed.
--   D. A hard row cap trigger   (5 per report) so two simultaneous uploads cannot slip past the claim check.
--   E. mg_report_attachment_url()  staff-only: returns the storage path for signing and logs the open (TTL 30-300 s).
--   F. Storage: reads of the new bucket only for Ministry staff and only for a file that has a row. There is NO insert,
--      update or delete policy for any client role: bytes can only be written by the Edge Function.
--
-- WHAT THIS DELIBERATELY DOES NOT DO
--   * It does not touch `evidence`, its policies, the `evidence` bucket, or any staff attach path.
--   * It does not call any file "safe". The upload function runs built-in CONTENT checks (hidden scripts/programs, active PDF
--     content, broken media structure; NOT an antivirus) and, when the Ministry configures one, an external antivirus engine.
--     scan_status/scan_engine record exactly what was checked. Files are always download-only, never rendered inline.
--   * Operators and the public can never read these files (staff only).
--
-- Idempotent. One transaction. Rollback: supabase/maintenance/rollback_0076_report_attachments.sql
-- ============================================================================

begin;

-- A. bucket + table -----------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit)
values ('report-uploads', 'report-uploads', false, 10485760)   -- 10 MB per reporter file
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit;

create table if not exists public.report_attachments (
  id                uuid primary key default gen_random_uuid(),
  report_id         uuid not null references public.community_reports(id) on delete cascade,
  storage_path      text not null unique,
  kind              evidence_kind not null,
  file_label        text not null check (char_length(file_label) between 1 and 60),
  mime_type         text not null check (char_length(mime_type) between 3 and 100),
  size_bytes        bigint not null check (size_bytes > 0 and size_bytes <= 10485760),
  sha256            text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  -- true when the server removed embedded metadata (EXIF/GPS/device) from a photo
  metadata_stripped boolean not null default false,
  -- 'clean' = passed every check the named engine ran (see scan_engine); 'unscanned' = the checks could not fully inspect it.
  -- 'quarantined' is reserved for an engine that flags a file later (files that fail a check at upload are never stored).
  scan_status       text not null default 'unscanned' check (scan_status in ('unscanned', 'clean', 'quarantined')),
  -- which checks produced scan_status: 'none', 'builtin-v1' (content checks, NOT an antivirus) or 'builtin-v1+external'
  scan_engine       text not null default 'none' check (char_length(scan_engine) between 1 and 40),
  created_at        timestamptz not null default now()
);
create index if not exists report_attachments_report_idx on public.report_attachments (report_id, created_at);

alter table public.report_attachments enable row level security;
revoke all on table public.report_attachments from public, anon, authenticated;
grant select on table public.report_attachments to authenticated;
-- The upload Edge Function (service role) is the only writer. Stated explicitly so it does not depend on platform defaults.
grant select, insert on table public.report_attachments to service_role;

drop policy if exists "report attachments staff read" on public.report_attachments;
create policy "report attachments staff read" on public.report_attachments
  for select to authenticated using (public.mg_is_staff());

-- B. audit of opens (definer-only: RLS on, no policy, no client grant) ---------------------------
create table if not exists public.report_attachment_url_audit (
  id            uuid primary key default gen_random_uuid(),
  actor_id      uuid not null references auth.users(id) on delete cascade,
  attachment_id uuid not null references public.report_attachments(id) on delete cascade,
  ttl_seconds   integer not null,
  created_at    timestamptz not null default now()
);
alter table public.report_attachment_url_audit enable row level security;
revoke all on table public.report_attachment_url_audit from public, anon, authenticated;

-- D. hard cap: 5 files per report, even under concurrent uploads ---------------------------------
create or replace function public.mg_report_attachments_cap()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtextextended(new.report_id::text, 76));
  if (select count(*) from public.report_attachments where report_id = new.report_id) >= 5 then
    raise exception 'LIMIT_REACHED: a report can carry at most 5 files';
  end if;
  return new;
end;
$$;
revoke all on function public.mg_report_attachments_cap() from public, anon, authenticated;

drop trigger if exists report_attachments_cap on public.report_attachments;
create trigger report_attachments_cap
  before insert on public.report_attachments
  for each row execute function public.mg_report_attachments_cap();

-- C. claim a slot (service role only) -------------------------------------------------------------
create or replace function public.mg_claim_report_attachment_slot(
  p_code       text,
  p_size_bytes bigint,
  p_source_key text            -- hash of the caller's network address, computed by the Edge Function
)
returns jsonb
language plpgsql
security definer set search_path = public, extensions
as $$
declare
  v_code   text := upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'));
  v_key    text;
  v_count  integer;
  v_all    integer;
  v_report record;
  v_files  integer;
  v_bytes  bigint;
begin
  if p_size_bytes is null or p_size_bytes <= 0 or p_size_bytes > 10485760 then
    raise exception 'INVALID_INPUT: a file must be between 1 byte and 10 MB';
  end if;

  v_key := 'repfile:' || coalesce(nullif(btrim(p_source_key), ''), 'global');
  insert into public.rate_limits (bucket, count, window_start)
  values (v_key, 1, now())
  on conflict (bucket) do update
    set count = case when public.rate_limits.window_start < now() - interval '60 seconds'
                     then 1 else public.rate_limits.count + 1 end,
        window_start = case when public.rate_limits.window_start < now() - interval '60 seconds'
                            then now() else public.rate_limits.window_start end
  returning count into v_count;
  if v_count > 20 then
    raise exception 'RATE_LIMITED: too many uploads from your network right now; try again in a minute';
  end if;

  insert into public.rate_limits (bucket, count, window_start)
  values ('global:repfile_all', 1, now())
  on conflict (bucket) do update
    set count = case when public.rate_limits.window_start < now() - interval '60 seconds'
                     then 1 else public.rate_limits.count + 1 end,
        window_start = case when public.rate_limits.window_start < now() - interval '60 seconds'
                            then now() else public.rate_limits.window_start end
  returning count into v_all;
  if v_all > 200 then
    raise exception 'RATE_LIMITED: the upload service is busy; try again in a minute';
  end if;

  if char_length(v_code) < 6 or char_length(v_code) > 40 then
    raise exception 'NOT_ACCEPTING: this report cannot take more files';
  end if;

  select id, status, created_at into v_report
    from public.community_reports where tracking_code = v_code;
  -- not found, already in review/decided, or older than 72 hours: one identical answer
  if not found or v_report.status <> 'submitted' or v_report.created_at < now() - interval '72 hours' then
    raise exception 'NOT_ACCEPTING: this report cannot take more files';
  end if;

  select count(*), coalesce(sum(size_bytes), 0) into v_files, v_bytes
    from public.report_attachments where report_id = v_report.id;
  if v_files >= 5 then
    raise exception 'LIMIT_REACHED: a report can carry at most 5 files';
  end if;
  if v_bytes + p_size_bytes > 31457280 then
    raise exception 'LIMIT_REACHED: a report can carry at most 30 MB of files in total';
  end if;

  return jsonb_build_object('reportId', v_report.id, 'next', v_files + 1);
end;
$$;
revoke all on function public.mg_claim_report_attachment_slot(text, bigint, text) from public, anon, authenticated;
grant execute on function public.mg_claim_report_attachment_slot(text, bigint, text) to service_role;

-- E. staff open (self-authorizing) ----------------------------------------------------------------
create or replace function public.mg_report_attachment_url(p_attachment_id uuid, p_ttl_seconds integer default 120)
returns text
language plpgsql
security definer set search_path = public
as $$
declare
  v_ttl  integer := least(300, greatest(30, coalesce(p_ttl_seconds, 120)));
  v_path text;
begin
  if auth.uid() is null or not public.mg_is_staff() then
    raise exception 'FORBIDDEN: Ministry staff only';
  end if;
  select storage_path into v_path from public.report_attachments where id = p_attachment_id;
  if v_path is null then
    return null;
  end if;
  insert into public.report_attachment_url_audit (actor_id, attachment_id, ttl_seconds)
  values (auth.uid(), p_attachment_id, v_ttl);
  return v_path;
end;
$$;
revoke all on function public.mg_report_attachment_url(uuid, integer) from public, anon;
grant execute on function public.mg_report_attachment_url(uuid, integer) to authenticated;

-- F. storage: staff may read a file that has a row; nobody else, and no client may write -------------
drop policy if exists "report uploads staff read" on storage.objects;
create policy "report uploads staff read"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'report-uploads'
    and public.mg_is_staff()
    and exists (select 1 from public.report_attachments a where a.storage_path = name)
  );

commit;

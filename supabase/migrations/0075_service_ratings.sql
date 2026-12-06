-- ============================================================================
-- MINEGUARD LIBERIA — migration 0075: service ratings and "was this helpful?" votes
--
-- WHAT THIS ADDS (purely additive: no existing table, function, policy or trigger is changed)
--   A. service_ratings        one 1-5 rating (optional 500-character comment) per person per thing rated.
--                             What can be rated, and by whom:
--                               feedback_response  the Ministry's answer to the person's own feedback/inquiry
--                                                  (verified public account that sent it)
--                               report_outcome     how the person's own report was handled once triage ended
--                                                  (verified public account that owns the report, OR an anonymous
--                                                  reporter who holds the tracking code, see C)
--                               app                the platform itself (any signed-in, non-anonymous, active account:
--                                                  public, company member or Ministry staff; one rating per account)
--                             Ratings measure SERVICE QUALITY ONLY. They are never about a company's conduct and are
--                             never joined to sites, risk scores, community-report triage or enforcement (ADR-06,
--                             master directive principle 5).
--   B. mg_submit_rating()     the only write path for signed-in people. A person can change their own rating.
--   C. rate_report_by_code()  anonymous reporters: the tracking code (a server-minted secret) is the credential. One
--                             rating per report, only for reports that have no account owner, only after triage ended.
--   D. mg_my_ratings()        a person's own ratings (so the screen can show "you rated this 4 of 5").
--   E. content_helpful_daily  counters only (page, day, helpful, not helpful). No person, device or address is stored.
--      record_page_helpful()  anonymous-callable, allow-listed pages only, network rate limited.
--   F. mg_ratings_summary()   Ministry reviewers (administrators and supervisors): averages, distribution, change since
--                             the previous period, recent comments, helpful counts. Privacy rules enforced here:
--                               * a rating kind with fewer than 5 ratings in the period shows its COUNT only (no average,
--                                 no distribution, no previous-period figure, no comments);
--                               * comments never carry a rater identity;
--                               * helpful votes are labelled indicative by the app (anonymous counters can be inflated).
--
-- ACCOUNT DELETION: service_ratings.rater_id references profiles ON DELETE CASCADE and the table is not audited, so the
-- existing deletion routine (mg_prepare_account_deletion_core) neither sees nor needs to change for it, and a deleted
-- person's ratings go with them.
--
-- Idempotent. One transaction. Rollback: supabase/maintenance/rollback_0075_service_ratings.sql
-- ============================================================================

begin;

-- A. ratings --------------------------------------------------------------------------------
create table if not exists public.service_ratings (
  id          uuid primary key default gen_random_uuid(),
  rater_id    uuid references public.profiles(id) on delete cascade,
  kind        text not null check (kind in ('feedback_response', 'report_outcome', 'app')),
  target_id   uuid,
  target_key  uuid generated always as (coalesce(target_id, '00000000-0000-0000-0000-000000000000'::uuid)) stored,
  score       smallint not null check (score between 1 and 5),
  comment     text check (comment is null or char_length(comment) between 1 and 500),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz,
  updated_by  uuid,
  row_version integer not null default 1,
  constraint service_ratings_target_shape check ((kind = 'app') = (target_id is null)),
  constraint service_ratings_anonymous_shape check (rater_id is not null or kind = 'report_outcome'),
  constraint service_ratings_one_per_person unique (rater_id, kind, target_key)
);
-- an anonymous reporter's rating is keyed by the report (rater_id is null)
create unique index if not exists service_ratings_one_anonymous_per_report
  on public.service_ratings (target_id) where rater_id is null;
create index if not exists service_ratings_kind_time_idx
  on public.service_ratings (kind, updated_at desc);

alter table public.service_ratings enable row level security;
revoke all on public.service_ratings from public, anon, authenticated;   -- no direct access; RPCs only

drop trigger if exists service_ratings_touch on public.service_ratings;
create trigger service_ratings_touch before insert or update on public.service_ratings
  for each row execute function public.mg_touch_row();
-- Deliberately NOT audited (no mg_audit_row trigger): a rating is low-stakes feedback, not a consequential record,
-- and an audit row would pin the rater's profile (audit_log.actor_id) and change how account deletion treats someone
-- whose only activity is a rating. The touch trigger above still stamps updated_at / updated_by / row_version.

-- E. helpful counters (no personal data) --------------------------------------------------------
create table if not exists public.content_helpful_daily (
  page        text not null check (page in ('help', 'safety', 'glossary', 'notices', 'about')),
  day         date not null default current_date,
  helpful     integer not null default 0 check (helpful >= 0),
  not_helpful integer not null default 0 check (not_helpful >= 0),
  primary key (page, day)
);
alter table public.content_helpful_daily enable row level security;
revoke all on public.content_helpful_daily from public, anon, authenticated;

-- B. signed-in rating ------------------------------------------------------------------------------
create or replace function public.mg_submit_rating(
  p_kind text, p_target_id uuid, p_score integer, p_comment text default null)
returns jsonb
language plpgsql
security definer set search_path = public
as $mg$
declare
  v_uid     uuid := auth.uid();
  v_kind    text := lower(btrim(coalesce(p_kind, '')));
  v_comment text := nullif(btrim(coalesce(p_comment, '')), '');
  v_count   integer;
  v_all     integer;
  v_id      uuid;
  v_new     boolean;
begin
  if v_uid is null then
    raise exception 'UNAUTHENTICATED: sign in to leave a rating';
  end if;
  if public.mg_is_anonymous() then
    raise exception 'FORBIDDEN: ratings need a signed-in account';
  end if;
  if v_kind not in ('feedback_response', 'report_outcome', 'app') then
    raise exception 'INVALID_INPUT: unknown thing to rate';
  end if;
  if p_score is null or p_score not between 1 and 5 then
    raise exception 'INVALID_INPUT: choose a rating from 1 to 5';
  end if;
  if v_comment is not null and char_length(v_comment) > 500 then
    raise exception 'INVALID_INPUT: the comment can be at most 500 characters';
  end if;
  if v_comment is not null
     and (select count(*) from regexp_matches(lower(v_comment), 'https?://', 'g')) > 2 then
    raise exception 'INVALID_INPUT: please include at most two web links';
  end if;
  if not exists (select 1 from public.profiles p
                  where p.id = v_uid and p.deleted_at is null and p.restricted_at is null) then
    raise exception 'FORBIDDEN: this account cannot leave ratings';
  end if;

  if v_kind = 'app' then
    if p_target_id is not null then
      raise exception 'INVALID_INPUT: the platform rating has no target';
    end if;
  else
    if p_target_id is null then
      raise exception 'INVALID_INPUT: say which item you are rating';
    end if;
    if not public.mg_is_verified_public_user() then
      raise exception 'FORBIDDEN: rating a response needs the verified public account that received it';
    end if;
    if v_kind = 'feedback_response' then
      if not exists (select 1 from public.public_feedback f
                      where f.id = p_target_id and f.submitter_id = v_uid
                        and f.response is not null and f.status in ('answered', 'closed')) then
        raise exception 'NOT_FOUND: there is no answered message of yours to rate';
      end if;
    else
      if not exists (select 1 from public.community_reports r
                      where r.id = p_target_id and r.submitter_id = v_uid
                        and r.status in ('verified', 'dismissed', 'referred')) then
        raise exception 'NOT_FOUND: there is no finished report of yours to rate';
      end if;
    end if;
  end if;

  insert into public.rate_limits (bucket, count, window_start)
  values ('rating-user:' || v_uid::text, 1, now())
  on conflict (bucket) do update
    set count = case when public.rate_limits.window_start < now() - interval '1 hour'
                     then 1 else public.rate_limits.count + 1 end,
        window_start = case when public.rate_limits.window_start < now() - interval '1 hour'
                            then now() else public.rate_limits.window_start end
  returning count into v_count;
  if v_count > 20 then
    raise exception 'RATE_LIMITED: you have sent several ratings in the last hour; try again later';
  end if;

  insert into public.rate_limits (bucket, count, window_start)
  values ('global:ratings_all', 1, now())
  on conflict (bucket) do update
    set count = case when public.rate_limits.window_start < now() - interval '60 seconds'
                     then 1 else public.rate_limits.count + 1 end,
        window_start = case when public.rate_limits.window_start < now() - interval '60 seconds'
                            then now() else public.rate_limits.window_start end
  returning count into v_all;
  if v_all > 240 then
    raise exception 'RATE_LIMITED: the rating service is busy; try again in a minute';
  end if;

  insert into public.service_ratings (rater_id, kind, target_id, score, comment)
  values (v_uid, v_kind, p_target_id, p_score::smallint, v_comment)
  on conflict (rater_id, kind, target_key)
  do update set score = excluded.score, comment = excluded.comment
  returning id, (xmax = 0) into v_id, v_new;

  return jsonb_build_object('id', v_id, 'created', v_new);
end;
$mg$;

-- C. anonymous reporter rating, keyed by the tracking code ---------------------------------------------
create or replace function public.rate_report_by_code(
  p_code text, p_score integer, p_comment text default null)
returns jsonb
language plpgsql
security definer set search_path = public, extensions
as $mg$
declare
  v_code    text := upper(regexp_replace(coalesce(p_code, ''), '\s', '', 'g'));
  v_comment text := nullif(btrim(coalesce(p_comment, '')), '');
  v_src     text;
  v_key     text;
  v_count   integer;
  v_all     integer;
  v_report  uuid;
  v_id      uuid;
begin
  if p_score is null or p_score not between 1 and 5 then
    raise exception 'INVALID_INPUT: choose a rating from 1 to 5';
  end if;
  if v_comment is not null and char_length(v_comment) > 500 then
    raise exception 'INVALID_INPUT: the comment can be at most 500 characters';
  end if;
  if v_comment is not null
     and (select count(*) from regexp_matches(lower(v_comment), 'https?://', 'g')) > 2 then
    raise exception 'INVALID_INPUT: please include at most two web links';
  end if;

  v_src := public.mg_client_ip();
  v_key := 'ratecode:' || case when v_src is null or v_src = ''
                               then 'global'
                               else encode(digest('mgliberia-v1:' || v_src, 'sha256'), 'hex') end;
  insert into public.rate_limits (bucket, count, window_start)
  values (v_key, 1, now())
  on conflict (bucket) do update
    set count = case when public.rate_limits.window_start < now() - interval '60 seconds'
                     then 1 else public.rate_limits.count + 1 end,
        window_start = case when public.rate_limits.window_start < now() - interval '60 seconds'
                            then now() else public.rate_limits.window_start end
  returning count into v_count;
  if v_count > 10 then
    raise exception 'RATE_LIMITED: too many attempts from your network right now; try again in a minute';
  end if;

  insert into public.rate_limits (bucket, count, window_start)
  values ('global:ratings_all', 1, now())
  on conflict (bucket) do update
    set count = case when public.rate_limits.window_start < now() - interval '60 seconds'
                     then 1 else public.rate_limits.count + 1 end,
        window_start = case when public.rate_limits.window_start < now() - interval '60 seconds'
                            then now() else public.rate_limits.window_start end
  returning count into v_all;
  if v_all > 240 then
    raise exception 'RATE_LIMITED: the rating service is busy; try again in a minute';
  end if;

  -- one answer for every way this can fail, so the function reveals nothing about a code
  select r.id into v_report
    from public.community_reports r
   where char_length(v_code) between 6 and 40
     and r.tracking_code = v_code
     and r.submitter_id is null
     and r.status in ('verified', 'dismissed', 'referred');
  if v_report is null then
    raise exception 'NOT_AVAILABLE: this report cannot be rated here. If it is linked to your account, sign in and rate it from My reports.';
  end if;

  insert into public.service_ratings (rater_id, kind, target_id, score, comment)
  values (null, 'report_outcome', v_report, p_score::smallint, v_comment)
  on conflict (target_id) where rater_id is null
  do update set score = excluded.score, comment = excluded.comment
  returning id into v_id;

  return jsonb_build_object('ok', true);
end;
$mg$;

-- D. a person's own ratings -------------------------------------------------------------------------
create or replace function public.mg_my_ratings()
returns table (
  kind       text,
  target_id  uuid,
  score      smallint,
  comment    text,
  updated_at timestamptz
)
language plpgsql stable security definer set search_path = public
as $mg$
begin
  if auth.uid() is null or public.mg_is_anonymous() then
    return;
  end if;
  return query
    select s.kind, s.target_id, s.score, s.comment, coalesce(s.updated_at, s.created_at)
      from public.service_ratings s
     where s.rater_id = auth.uid()
     order by coalesce(s.updated_at, s.created_at) desc
     limit 500;
end;
$mg$;

-- E. helpful votes ------------------------------------------------------------------------------------
create or replace function public.record_page_helpful(p_page text, p_helpful boolean)
returns void
language plpgsql
security definer set search_path = public, extensions
as $mg$
declare
  v_page  text := lower(btrim(coalesce(p_page, '')));
  v_src   text;
  v_key   text;
  v_count integer;
  v_all   integer;
begin
  if v_page not in ('help', 'safety', 'glossary', 'notices', 'about') then
    raise exception 'INVALID_INPUT: unknown page';
  end if;
  if p_helpful is null then
    raise exception 'INVALID_INPUT: say whether the page was helpful';
  end if;

  v_src := public.mg_client_ip();
  v_key := 'helpful:' || case when v_src is null or v_src = ''
                              then 'global'
                              else encode(digest('mgliberia-v1:' || v_src, 'sha256'), 'hex') end;
  insert into public.rate_limits (bucket, count, window_start)
  values (v_key, 1, now())
  on conflict (bucket) do update
    set count = case when public.rate_limits.window_start < now() - interval '60 seconds'
                     then 1 else public.rate_limits.count + 1 end,
        window_start = case when public.rate_limits.window_start < now() - interval '60 seconds'
                            then now() else public.rate_limits.window_start end
  returning count into v_count;
  if v_count > 15 then
    raise exception 'RATE_LIMITED: too many votes from your network right now; try again in a minute';
  end if;

  insert into public.rate_limits (bucket, count, window_start)
  values ('global:helpful_all', 1, now())
  on conflict (bucket) do update
    set count = case when public.rate_limits.window_start < now() - interval '60 seconds'
                     then 1 else public.rate_limits.count + 1 end,
        window_start = case when public.rate_limits.window_start < now() - interval '60 seconds'
                            then now() else public.rate_limits.window_start end
  returning count into v_all;
  if v_all > 600 then
    raise exception 'RATE_LIMITED: the service is busy; try again in a minute';
  end if;

  insert into public.content_helpful_daily (page, day, helpful, not_helpful)
  values (v_page, current_date, case when p_helpful then 1 else 0 end, case when p_helpful then 0 else 1 end)
  on conflict (page, day) do update
    set helpful     = public.content_helpful_daily.helpful     + (case when p_helpful then 1 else 0 end),
        not_helpful = public.content_helpful_daily.not_helpful + (case when p_helpful then 0 else 1 end);
end;
$mg$;

-- F. Ministry summary -----------------------------------------------------------------------------------
create or replace function public.mg_ratings_summary(p_days integer default 90)
returns jsonb
language plpgsql stable security definer set search_path = public
as $mg$
declare
  c_min constant integer := 5;
  v_days integer := least(greatest(coalesce(p_days, 90), 7), 730);
  v_from timestamptz := now() - make_interval(days => least(greatest(coalesce(p_days, 90), 7), 730));
  v_prev timestamptz := now() - make_interval(days => 2 * least(greatest(coalesce(p_days, 90), 7), 730));
  v_kinds jsonb := '{}'::jsonb;
  v_comments jsonb := '[]'::jsonb;
  v_helpful jsonb;
  k text;
  n integer;
  pn integer;
  v_avg numeric;
  v_pavg numeric;
  v_dist jsonb;
begin
  if auth.uid() is null or not public.mg_is_reviewer() then
    raise exception 'FORBIDDEN: reviewer role required';
  end if;

  foreach k in array array['feedback_response', 'report_outcome', 'app'] loop
    select count(*), avg(s.score)
      into n, v_avg
      from public.service_ratings s
     where s.kind = k and coalesce(s.updated_at, s.created_at) >= v_from;
    if n < c_min then
      v_kinds := v_kinds || jsonb_build_object(k, jsonb_build_object(
        'count', n, 'average', null, 'distribution', null, 'previous_average', null, 'suppressed', true));
    else
      select jsonb_object_agg(g.sc::text, coalesce(d.c, 0)) into v_dist
        from generate_series(1, 5) as g(sc)
        left join (select s.score as sc, count(*) as c
                     from public.service_ratings s
                    where s.kind = k and coalesce(s.updated_at, s.created_at) >= v_from
                    group by s.score) d on d.sc = g.sc;
      select count(*), avg(s.score)
        into pn, v_pavg
        from public.service_ratings s
       where s.kind = k
         and coalesce(s.updated_at, s.created_at) >= v_prev
         and coalesce(s.updated_at, s.created_at) < v_from;
      v_kinds := v_kinds || jsonb_build_object(k, jsonb_build_object(
        'count', n,
        'average', round(v_avg, 2),
        'distribution', v_dist,
        'previous_average', case when pn >= c_min then round(v_pavg, 2) end,
        'suppressed', false));
      v_comments := v_comments || coalesce((
        select jsonb_agg(jsonb_build_object('kind', x.kind, 'score', x.score, 'comment', x.comment, 'at', x.at)
                         order by x.at desc)
          from (select s.kind, s.score, s.comment, coalesce(s.updated_at, s.created_at) as at
                  from public.service_ratings s
                 where s.kind = k and s.comment is not null
                   and coalesce(s.updated_at, s.created_at) >= v_from
                 order by coalesce(s.updated_at, s.created_at) desc
                 limit 10) x), '[]'::jsonb);
    end if;
  end loop;

  select coalesce(jsonb_agg(jsonb_build_object('page', h.page, 'helpful', h.helpful, 'not_helpful', h.not_helpful)
                            order by h.page), '[]'::jsonb)
    into v_helpful
    from (select c.page, sum(c.helpful)::int as helpful, sum(c.not_helpful)::int as not_helpful
            from public.content_helpful_daily c
           where c.day >= (v_from)::date
           group by c.page) h;

  return jsonb_build_object(
    'period_days', v_days,
    'min_group', c_min,
    'kinds', v_kinds,
    'comments', v_comments,
    'helpful', v_helpful);
end;
$mg$;

-- grants -----------------------------------------------------------------------------------------------------
revoke all on function public.mg_submit_rating(text, uuid, integer, text) from public, anon;
revoke all on function public.rate_report_by_code(text, integer, text) from public;
revoke all on function public.mg_my_ratings() from public, anon;
revoke all on function public.record_page_helpful(text, boolean) from public;
revoke all on function public.mg_ratings_summary(integer) from public, anon;
grant execute on function public.mg_submit_rating(text, uuid, integer, text) to authenticated;
grant execute on function public.rate_report_by_code(text, integer, text) to anon, authenticated;
grant execute on function public.mg_my_ratings() to authenticated;
grant execute on function public.record_page_helpful(text, boolean) to anon, authenticated;
grant execute on function public.mg_ratings_summary(integer) to authenticated;

commit;

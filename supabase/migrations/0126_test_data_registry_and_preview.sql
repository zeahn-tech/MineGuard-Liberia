-- ============================================================================
-- MINEGUARD LIBERIA — migration 0126: test-data classification, developer controls and preview (PR1)
--
-- Records WHICH rows, accounts and files are test data. It removes nothing: there is no cleanup code and no schedule.
--   * every public table is classified 'enrol' or 'protected' (mg_test_data_rules). An unclassified table blocks enrolment.
--   * a developer creates a MANIFEST up to a cutoff time, reviews it, then ENROLS it once. Enrolment then seals.
--   * anything newer than the cutoff, and every developer account, is never enrolled.
--   * all entry points require a developer AND a second-factor (aal2) session, checked in the database.
-- Files: enrolled only when enrolled records point at them; orphaned or ambiguous files are needs_review.
-- Idempotent. Rollback: supabase/maintenance/rollback_0126_test_data_registry_and_preview.sql
-- ============================================================================
begin;

create table if not exists public.test_data_manifests (
  id          uuid primary key default gen_random_uuid(),
  cutoff      timestamptz not null,
  created_by  uuid not null references public.profiles(id),
  created_at  timestamptz not null default now(),
  item_count  integer not null,
  items_hash  text not null,
  summary     jsonb not null
);
create table if not exists public.test_data_manifest_items (
  manifest_id uuid not null references public.test_data_manifests(id),
  seq         integer not null,
  kind        text not null check (kind in ('row','account','file')),
  item_table  text not null,
  record_key  jsonb not null,
  class       text not null check (class in ('include','after_cutoff','needs_review','developer_protected')),
  reason      text,
  primary key (manifest_id, seq)
);
create index if not exists test_data_manifest_items_key on public.test_data_manifest_items (manifest_id, kind, item_table, record_key);
create table if not exists public.test_data_enrolments (
  kind        text not null check (kind in ('row','account','file')),
  item_table  text not null,
  record_key  jsonb not null,
  manifest_id uuid not null references public.test_data_manifests(id),
  enrolled_by uuid not null references public.profiles(id),
  enrolled_at timestamptz not null default now(),
  primary key (kind, item_table, record_key)
);
create table if not exists public.test_data_state (
  id                boolean primary key default true check (id),
  sealed_at         timestamptz,
  sealed_manifest   uuid references public.test_data_manifests(id),
  enrolment_closed_at timestamptz
);
insert into public.test_data_state (id) values (true) on conflict (id) do nothing;
-- refused calls by signed-in accounts, one row per account/function/reason/hour; accounts without a role are pooled
create table if not exists public.test_data_refusals (
  actor_id      uuid not null,
  function_name text not null,
  reason        text not null,
  hour          timestamptz not null,
  attempts      integer not null default 1,
  last_at       timestamptz not null default now(),
  primary key (actor_id, function_name, reason, hour)
);
create index if not exists test_data_refusals_hour on public.test_data_refusals (hour);

do $mg$
declare t text;
begin
  foreach t in array array['test_data_manifests','test_data_manifest_items','test_data_enrolments','test_data_state','test_data_refusals'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon, authenticated', t);
    perform public.mg_require_aal2(('public.' || t)::regclass);
  end loop;
end
$mg$;

-- the registry and manifests are append-only
create or replace function public.mg_guard_test_data_append_only()
returns trigger language plpgsql set search_path = public, pg_temp
as $mg$ begin raise exception 'IMMUTABLE: the test-data registry is never edited'; end $mg$;
revoke all on function public.mg_guard_test_data_append_only() from public, anon, authenticated;
do $mg$
declare t text;
begin
  foreach t in array array['test_data_manifests','test_data_manifest_items','test_data_enrolments'] loop
    execute format('drop trigger if exists %I on public.%I', t || '_append_only', t);
    execute format('create trigger %I before update or delete on public.%I for each row execute function public.mg_guard_test_data_append_only()', t || '_append_only', t);
  end loop;
end
$mg$;

create or replace function public.mg_guard_test_data_eligible()
returns trigger language plpgsql security definer set search_path = public, pg_temp
as $mg$
begin
  if not exists (select 1 from public.test_data_manifest_items i
                  where i.manifest_id = new.manifest_id and i.kind = new.kind and i.item_table = new.item_table
                    and i.record_key = new.record_key and i.class = 'include') then
    raise exception 'NOT_ELIGIBLE: only items the preview classed include can be enrolled';
  end if;
  return new;
end
$mg$;
revoke all on function public.mg_guard_test_data_eligible() from public, anon, authenticated;
drop trigger if exists test_data_enrolments_eligible on public.test_data_enrolments;
create trigger test_data_enrolments_eligible before insert on public.test_data_enrolments
  for each row execute function public.mg_guard_test_data_eligible();

-- ---- classification of EVERY public table --------------------------------------------------------------------
-- time_expr is evaluated on alias t. dev_expr marks rows that belong to a developer account and stay.
create or replace function public.mg_test_data_rules()
returns table (table_name text, disposition text, time_expr text, dev_expr text)
language sql immutable set search_path = public, pg_temp
as $mg$
  select r.n, 'enrol', r.e, r.d from (values
    ('profiles','t.created_at','t.id'),
    ('organizations','t.created_at',null), ('sites','t.created_at',null), ('organization_members','t.created_at',null),
    ('organization_invitations','t.created_at',null), ('organization_member_blocks','t.created_at',null),
    ('organization_imports','t.created_at',null), ('organization_import_rows','t.created_at',null),
    ('site_registration_requests','t.created_at',null), ('site_assignments','t.created_at',null),
    ('site_boundaries','t.created_at',null), ('job_safety_analyses','t.created_at',null), ('jsa_photos','t.created_at',null),
    ('inspections','t.created_at',null), ('inspection_assignments','t.created_at',null), ('findings','t.created_at',null),
    ('corrective_actions','t.created_at',null), ('incidents','t.created_at',null),
    ('environmental_observations','t.created_at',null), ('evidence','t.created_at',null),
    ('emergency_alerts','t.created_at',null), ('emergency_alert_acks','t.acked_at',null),
    ('emergency_alert_deliveries','t.created_at',null), ('emergency_alert_revisions','t.changed_at',null),
    ('emergency_alert_views','t.reported_at',null), ('emergency_contacts','t.created_at',null),
    ('community_reports','t.created_at',null), ('report_attachments','t.created_at',null),
    ('report_tracking','t.created_at',null), ('public_feedback','t.created_at',null), ('help_requests','t.created_at',null),
    ('service_ratings','t.created_at',null), ('notifications','t.created_at',null),
    ('general_push_outbox','t.created_at',null), ('general_push_deliveries','t.created_at',null),
    ('voice_push_outbox','t.created_at',null),
    ('push_subscriptions','t.created_at','t.user_id'), ('push_preferences','t.updated_at','t.user_id'),
    ('nav_seen','t.seen_at','t.user_id'), ('export_schedules','t.created_at','t.owner_id'),
    ('ministry_notices','t.sent_at',null),
    ('ministry_company_requests','(select o.created_at from public.organizations o where o.id = t.organization_id)',null),
    ('ministry_company_responses','(select o.created_at from public.ministry_company_requests q join public.organizations o on o.id = q.organization_id where q.id = t.request_id)',null),
    ('ministry_voice_reports','t.created_at',null), ('ministry_voice_attachments','t.created_at',null),
    ('ministry_voice_events','t.at',null), ('ministry_voice_messages','t.at',null),
    ('ministry_voice_identity','(select q.created_at from public.ministry_voice_reports q where q.id = t.report_id)',null),
    ('ministry_voice_site_codes','t.rotated_at',null),
    ('ministry_voice_code_usage','(select s.created_at from public.sites s where s.id = t.site_id)',null),
    ('worker_voice_reports','t.created_at',null), ('worker_voice_attachments','t.created_at',null),
    ('worker_voice_events','t.at',null), ('worker_voice_messages','t.at',null),
    ('worker_voice_identity','(select q.created_at from public.worker_voice_reports q where q.id = t.report_id)',null),
    ('worker_voice_site_codes','t.rotated_at',null),
    ('worker_voice_code_usage','(select s.created_at from public.sites s where s.id = t.site_id)',null),
    ('public_content','t.created_at',null), ('public_content_events','t.created_at',null),
    ('content_helpful_daily','(t.day + 1)::timestamptz',null)
  ) r(n, e, d)
  union all
  select p, 'protected', null, null from unnest(array[
    'admin_areas','admin_boundaries','county_codes','inspection_templates','inspection_template_versions',
    'risk_config_versions','permissions','platform_developers','platform_settings','voice_retention_policy','meta',
    'rate_limits','site_code_counters','audit_log','account_restriction_events','voice_disposal_log',
    'evidence_url_audit','report_attachment_url_audit','ai_request_log',
    'test_data_manifests','test_data_manifest_items','test_data_enrolments','test_data_state','test_data_refusals']) p
$mg$;

-- every public column that holds a Storage path (a test fails if a new path column is not listed here)
create or replace function public.mg_test_data_file_refs()
returns table (table_name text, path_column text, bucket text, owner_expr text, segment int)
language sql immutable set search_path = public, pg_temp
as $mg$
  values ('evidence', 'storage_path', 'evidence', 't.uploaded_by_id', 1),
         ('jsa_photos', 'storage_path', 'jsa-photos', 't.uploaded_by_id', 1),
         ('report_attachments', 'storage_path', 'report-uploads', 't.report_id', 2),
         ('help_requests', 'screenshot_path', 'help-screenshots', 't.reporter_id', 1),
         ('profiles', 'avatar_path', 'avatars', 't.id', 1)
$mg$;

-- ---- the inventory, as one read-only SELECT (kind, item_table, record_key, class, reason) ----------------------
-- A file is enrolled ONLY when records that are themselves enrolled point at it and its owner agrees with them.
-- Orphaned and ambiguous files are needs_review: never enrolled, so never in a later cleanup scope.
create or replace function public.mg_test_data_inventory_sql(p_cutoff timestamptz)
returns text language plpgsql stable set search_path = public, pg_temp
as $mg$
declare r record; f record; v_key text; v_class text; v_parts text[] := '{}'; v_refs text[] := '{}';
  v_dev constant text := 'in (select d.user_id from public.platform_developers d)';
begin
  for r in select x.* from public.mg_test_data_rules() x
            where x.disposition = 'enrol' and to_regclass('public.' || x.table_name) is not null order by x.table_name loop
    select 'jsonb_build_object(' || string_agg(format('%L, t.%I', a.attname, a.attname), ', ' order by a.attnum) || ')'
      into v_key from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
     where i.indrelid = ('public.' || r.table_name)::regclass and i.indisprimary;
    if v_key is null then raise exception 'BLOCKED: table % has no primary key', r.table_name; end if;
    v_class := format('case when %s then ''developer_protected'' when (%s) is null then ''needs_review'' when (%s) <= %L::timestamptz then ''include'' else ''after_cutoff'' end',
                      coalesce(r.dev_expr || ' ' || v_dev, 'false'), r.time_expr, r.time_expr, p_cutoff);
    v_parts := v_parts || format(
      'select %L::text kind, %L::text item_table, %s record_key, c.class, case c.class when ''developer_protected'' then ''developer_account'' when ''needs_review'' then ''no_timestamp'' end reason from public.%I t cross join lateral (select %s class) c',
      case when r.table_name = 'profiles' then 'account' else 'row' end, r.table_name, v_key, r.table_name, v_class);
    -- every column that records a Storage path: bucket, path column, who it belongs to, which path segment names them
    for f in select * from public.mg_test_data_file_refs() x where x.table_name = r.table_name loop
      v_refs := v_refs || format('select %L::text bucket, t.%I::text path, (%s)::text owner, %s segment, %s class from public.%I t where t.%I is not null',
                                 f.bucket, f.path_column, f.owner_expr, f.segment, v_class, r.table_name, f.path_column);
    end loop;
  end loop;
  v_parts := v_parts || format($q$
    select 'file'::text kind, o.bucket_id::text item_table, jsonb_build_object('name', o.name) record_key, v.c[1] class, v.c[2] reason
      from storage.objects o
      cross join lateral (
        select count(*) n,
               count(*) filter (where x.class = 'include') included,
               count(*) filter (where x.class = 'developer_protected') developer,
               count(*) filter (where x.owner is distinct from split_part(o.name, '/', x.segment)
                                   or (x.segment = 1 and coalesce(to_jsonb(o) ->> 'owner_id', x.owner) is distinct from x.owner)) wrong_owner
          from (%s) x where x.bucket = o.bucket_id and x.path = o.name) s
      cross join lateral (select case
          when o.bucket_id = 'avatars' and split_part(o.name, '/', 1) in (select d.user_id::text from public.platform_developers d)
            then array['developer_protected', 'referenced_by_developer']
          when s.n > 0 and s.developer = s.n then array['developer_protected', 'referenced_by_developer']
          when o.bucket_id not in (select b.bucket from public.mg_test_data_file_refs() b) then array['needs_review', 'unknown_bucket']
          when o.created_at > %L::timestamptz then array['after_cutoff', 'uploaded_after_cutoff']
          when s.n = 0 then array['needs_review', 'orphaned']
          when s.included = 0 and s.developer = 0 then array['after_cutoff', 'referencing_record_not_enrolled']
          when s.included < s.n then array['needs_review', 'mixed_references']
          when s.n > 1 then array['needs_review', 'shared']
          when s.wrong_owner > 0 then array['needs_review', 'owner_mismatch']
          else array['include', 'referenced_by_enrolled'] end c) v
  $q$, array_to_string(v_refs, ' union all '), p_cutoff);
  return array_to_string(v_parts, ' union all ');
end
$mg$;

-- ---- reasons enrolment must stop -----------------------------------------------------------------------------
create or replace function public.mg_test_data_blockers(p_cutoff timestamptz)
returns jsonb language plpgsql stable set search_path = public, pg_temp
as $mg$
declare r record; v_n bigint; v_out jsonb := '[]';
begin
  for r in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
            where n.nspname = 'public' and c.relkind in ('r','p')
              and c.relname not in (select x.table_name from public.mg_test_data_rules() x) order by 1 loop
    v_out := v_out || jsonb_build_object('reason','unclassified table','table', r.relname);
  end loop;
  -- a record newer than the cutoff that hangs off an older (included) record
  for r in
    select c.conname, ch.relname child, pa.relname parent, x.time_expr child_time, y.time_expr parent_time, y.dev_expr parent_dev,
           (select string_agg(format('c.%I = p.%I', a.attname, b.attname), ' and ')
              from unnest(c.conkey, c.confkey) k(ck, pk)
              join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.ck
              join pg_attribute b on b.attrelid = c.confrelid and b.attnum = k.pk) cond
      from pg_constraint c
      join pg_class ch on ch.oid = c.conrelid join pg_class pa on pa.oid = c.confrelid
      join public.mg_test_data_rules() x on x.table_name = ch.relname and x.disposition = 'enrol'
      join public.mg_test_data_rules() y on y.table_name = pa.relname and y.disposition = 'enrol'
     where c.contype = 'f' and c.connamespace = 'public'::regnamespace
  loop
    execute format('select count(*) from (select t.* from public.%I t where (%s) > %L) c where exists (select 1 from (select t.* from public.%I t where (%s) <= %L and not (%s)) p where %s)',
                   r.child, r.child_time, p_cutoff, r.parent, r.parent_time, p_cutoff,
                   coalesce(r.parent_dev || ' in (select d.user_id from public.platform_developers d)', 'false'), r.cond) into v_n;
    if v_n > 0 then
      v_out := v_out || jsonb_build_object('reason','newer record linked to older data','table', r.child, 'parent', r.parent, 'count', v_n);
    end if;
  end loop;
  return v_out;
end
$mg$;

-- ---- gate ------------------------------------------------------------------------------------------------------
-- Returns null when the caller may proceed. Otherwise it RECORDS the attempt and returns {"refused": reason} with HTTP
-- 403. It does not raise, because raising would roll the record back. Every entry point must return at once.
create or replace function public.mg_test_data_gate(p_function text)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $mg$
declare v_reason text; v_uid uuid := auth.uid(); v_new boolean; v_actor uuid;
  v_public constant uuid := '00000000-0000-0000-0000-000000000000';  -- every account without a portal role, pooled
begin
  if not coalesce(public.mg_is_developer(), false) then v_reason := 'FORBIDDEN';
  -- stricter than 0116: a verified factor AND a session that used it
  elsif coalesce(auth.jwt() ->> 'aal', 'aal1') <> 'aal2'
        or not exists (select 1 from auth.mfa_factors f where f.user_id = v_uid and f.status::text = 'verified') then v_reason := 'MFA_REQUIRED';
  else return null;
  end if;
  if v_uid is not null then
    -- public and guest accounts are cheap to create: they share one counter so they cannot fill the tables
    v_actor := coalesce((select p.id from public.profiles p where p.id = v_uid and p.role is not null), v_public);
    -- hard ceiling: after 50 distinct rows in an hour, further new callers join the pooled rows (at most 10 of those)
    if v_actor <> v_public
       and not exists (select 1 from public.test_data_refusals r where r.actor_id = v_actor and r.function_name = p_function and r.reason = v_reason and r.hour = date_trunc('hour', now()))
       and (select count(*) from public.test_data_refusals r where r.hour = date_trunc('hour', now())) >= 50 then
      v_actor := v_public;
    end if;
    -- stop writing once a counter reaches 1000, so a flood cannot keep generating row versions
    if coalesce((select r.attempts from public.test_data_refusals r where r.actor_id = v_actor and r.function_name = p_function
                    and r.reason = v_reason and r.hour = date_trunc('hour', now())), 0) < 1000 then
      insert into public.test_data_refusals as t (actor_id, function_name, reason, hour)
      values (v_actor, p_function, v_reason, date_trunc('hour', now()))
      on conflict (actor_id, function_name, reason, hour) do update set attempts = t.attempts + 1, last_at = now()
      returning t.attempts = 1 into v_new;
    end if;
    if v_new then
      insert into public.audit_log (actor_id, actor_label, action, entity_type, entity_id, summary, details)
      values (nullif(v_actor, v_public), 'refused caller', 'test_data.refused', 'test_data_function', p_function,
              'Refused access to test-data controls', jsonb_build_object('reason', v_reason, 'user_id', nullif(v_actor, v_public)));
    end if;
  end if;
  perform set_config('response.status', '403', true);
  return jsonb_build_object('refused', v_reason);
end
$mg$;

create or replace function public.mg_test_data_assert_open(p_cutoff timestamptz)
returns void language plpgsql stable security definer set search_path = public, pg_temp
as $mg$
begin
  if p_cutoff is null or p_cutoff > now() then raise exception 'BAD_CUTOFF: the cutoff must be a past time'; end if;
  if exists (select 1 from public.test_data_state s where s.enrolment_closed_at is not null)
     or exists (select 1 from public.platform_settings p where p.key = 'production_data_locked' and p.value = 'true') then
    raise exception 'CLOSED: test-data enrolment is closed because real data is being accepted';
  end if;
  if exists (select 1 from public.test_data_state s where s.sealed_at is not null) then
    raise exception 'SEALED: existing data has already been enrolled';
  end if;
end
$mg$;

-- ---- developer entry points ------------------------------------------------------------------------------------
create or replace function public.mg_test_data_status()
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $mg$
declare v_no jsonb;
begin
  v_no := public.mg_test_data_gate('status');
  if v_no is not null then return v_no; end if;
  return jsonb_build_object(
    'state', (select to_jsonb(s) - 'id' from public.test_data_state s),
    'enrolled', (select count(*) from public.test_data_enrolments),
    'latest_manifest', (select to_jsonb(m) from public.test_data_manifests m order by m.created_at desc limit 1),
    'developers', (select coalesce(jsonb_agg(jsonb_build_object(
                      'email', u.email, 'active', d.revoked_at is null, 'confirmed', u.email_confirmed_at is not null,
                      'mfa', exists (select 1 from auth.mfa_factors f where f.user_id = d.user_id and f.status = 'verified'))
                      order by u.email), '[]')
                     from public.platform_developers d join auth.users u on u.id = d.user_id),
    'refusals', (select coalesce(jsonb_agg(to_jsonb(q) order by q.last_at desc), '[]') from
                  (select r.function_name, r.reason, r.attempts, r.last_at, u.email
                     from public.test_data_refusals r left join auth.users u on u.id = r.actor_id order by r.last_at desc limit 20) q));
end
$mg$;

create or replace function public.mg_test_data_create_manifest(p_cutoff timestamptz)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $mg$
declare v_no jsonb; v_id uuid := gen_random_uuid(); v_sql text; v_items jsonb; v_n int; v_hash text; v_summary jsonb;
begin
  v_no := public.mg_test_data_gate('create_manifest');
  if v_no is not null then return v_no; end if;
  perform public.mg_test_data_assert_open(p_cutoff);
  v_sql := public.mg_test_data_inventory_sql(p_cutoff);
  -- one snapshot of the inventory feeds the counts, the hash and the items
  execute format($q$
    select coalesce(jsonb_agg(jsonb_build_object('seq', s.seq, 'kind', s.kind, 'item_table', s.item_table, 'record_key', s.record_key, 'class', s.class, 'reason', s.reason) order by s.seq), '[]')
      from (select row_number() over (order by i.kind, i.item_table, i.record_key::text) seq, i.* from (%s) i) s $q$, v_sql) into v_items;
  select count(*) filter (where i.class = 'include'),
         encode(sha256(convert_to(coalesce(string_agg(i.kind || '|' || i.item_table || '|' || i.record_key::text, E'\n' order by i.seq)
                filter (where i.class = 'include'), ''), 'UTF8')), 'hex')
    into v_n, v_hash
    from jsonb_to_recordset(v_items) i(seq int, kind text, item_table text, record_key jsonb, class text);
  select jsonb_build_object(
      'counts', (select coalesce(jsonb_agg(to_jsonb(g) order by g.kind, g.item_table, g.class, g.reason), '[]') from
                  (select i.kind, i.item_table, i.class, i.reason, count(*) n
                     from jsonb_to_recordset(v_items) i(kind text, item_table text, class text, reason text) group by 1,2,3,4) g),
      'item_total', jsonb_array_length(v_items),
      'protected_tables', (select jsonb_agg(x.table_name order by x.table_name) from public.mg_test_data_rules() x where x.disposition = 'protected'),
      'log_rows_removed_by_cascade', (select count(*) from public.evidence_url_audit) + (select count(*) from public.report_attachment_url_audit),
      'blockers', public.mg_test_data_blockers(p_cutoff))
    into v_summary;
  insert into public.test_data_manifests (id, cutoff, created_by, item_count, items_hash, summary)
  values (v_id, p_cutoff, auth.uid(), v_n, v_hash, v_summary);
  insert into public.test_data_manifest_items (manifest_id, seq, kind, item_table, record_key, class, reason)
  select v_id, i.seq, i.kind, i.item_table, i.record_key, i.class, i.reason
    from jsonb_to_recordset(v_items) i(seq int, kind text, item_table text, record_key jsonb, class text, reason text);
  insert into public.audit_log (actor_id, actor_label, action, entity_type, entity_id, summary, details)
  values (auth.uid(), 'developer', 'test_data.manifest_created', 'test_data_manifest', v_id::text, 'Test-data preview created', jsonb_build_object('items', v_n));
  return jsonb_build_object('id', v_id, 'cutoff', p_cutoff, 'item_count', v_n, 'hash', v_hash, 'summary', v_summary);
end
$mg$;

create or replace function public.mg_test_data_manifest_items(p_manifest uuid, p_offset int default 0, p_limit int default 100)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $mg$
declare v_no jsonb;
begin
  v_no := public.mg_test_data_gate('manifest_items');
  if v_no is not null then return v_no; end if;
  return (select coalesce(jsonb_agg(to_jsonb(q) - 'manifest_id' order by q.seq), '[]') from
    (select * from public.test_data_manifest_items i where i.manifest_id = p_manifest
      order by i.seq offset greatest(p_offset, 0) limit least(greatest(p_limit, 1), 500)) q);
end
$mg$;

create or replace function public.mg_test_data_enrol(p_manifest uuid, p_phrase text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $mg$
declare v_no jsonb; m public.test_data_manifests; v_hash text; v_blockers jsonb;
begin
  v_no := public.mg_test_data_gate('enrol');
  if v_no is not null then return v_no; end if;
  perform 1 from public.test_data_state for update;   -- one enrolment at a time
  select * into m from public.test_data_manifests where id = p_manifest;
  if not found then raise exception 'NOT_FOUND: no such preview'; end if;
  perform public.mg_test_data_assert_open(m.cutoff);
  if m.created_at < now() - interval '24 hours' then raise exception 'STALE: create a new preview'; end if;
  if p_phrase is distinct from 'ENROL ' || m.item_count || ' TEST RECORDS' then
    raise exception 'CONFIRM: type ENROL % TEST RECORDS', m.item_count;
  end if;
  v_blockers := public.mg_test_data_blockers(m.cutoff);
  if jsonb_array_length(v_blockers) > 0
     or exists (select 1 from public.test_data_manifest_items where manifest_id = m.id and class = 'needs_review' and kind <> 'file') then
    raise exception 'BLOCKED: resolve the items listed in the preview first';
  end if;
  execute format($q$select encode(sha256(convert_to(coalesce(string_agg(i.kind || '|' || i.item_table || '|' || i.record_key::text, E'\n'
      order by i.kind, i.item_table, i.record_key::text), ''), 'UTF8')), 'hex') from (%s) i where i.class = 'include'$q$,
      public.mg_test_data_inventory_sql(m.cutoff)) into v_hash;
  if v_hash <> m.items_hash then raise exception 'CHANGED: the data no longer matches this preview'; end if;
  insert into public.test_data_enrolments (kind, item_table, record_key, manifest_id, enrolled_by)
  select kind, item_table, record_key, m.id, auth.uid() from public.test_data_manifest_items
   where manifest_id = m.id and class = 'include';
  update public.test_data_state set sealed_at = now(), sealed_manifest = m.id where id;
  insert into public.audit_log (actor_id, actor_label, action, entity_type, entity_id, summary, details)
  values (auth.uid(), 'developer', 'test_data.enrolled', 'test_data_manifest', m.id::text, 'Existing test data enrolled', jsonb_build_object('items', m.item_count));
  return jsonb_build_object('enrolled', m.item_count);
end
$mg$;

create or replace function public.mg_test_data_close_enrolment(p_phrase text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp
as $mg$
declare v_no jsonb;
begin
  v_no := public.mg_test_data_gate('close_enrolment');
  if v_no is not null then return v_no; end if;
  if p_phrase is distinct from 'CLOSE TEST DATA ENROLMENT' then raise exception 'CONFIRM: type CLOSE TEST DATA ENROLMENT'; end if;
  update public.test_data_state set enrolment_closed_at = coalesce(enrolment_closed_at, now()) where id;
  insert into public.audit_log (actor_id, actor_label, action, entity_type, summary)
  values (auth.uid(), 'developer', 'test_data.enrolment_closed', 'test_data_state', 'Test-data enrolment permanently closed');
  return jsonb_build_object('closed', true);
end
$mg$;

do $mg$
declare f text;
begin
  foreach f in array array['mg_test_data_rules()','mg_test_data_file_refs()','mg_test_data_inventory_sql(timestamptz)','mg_test_data_blockers(timestamptz)',
      'mg_test_data_gate(text)','mg_test_data_assert_open(timestamptz)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['mg_test_data_status()','mg_test_data_create_manifest(timestamptz)','mg_test_data_manifest_items(uuid,int,int)',
      'mg_test_data_enrol(uuid,text)','mg_test_data_close_enrolment(text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end
$mg$;

commit;

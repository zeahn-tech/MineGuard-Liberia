-- ============================================================================
-- MINEGUARD LIBERIA — migration 0127: the developer chooses what is enrolled
--
-- Replaces "enrol everything up to a date" with item-by-item selection, in as many batches as wanted, and lets an
-- item be taken off the list again. Nothing here removes application data.
--   * only items the preview classes 'include' can be ticked; developer ACCOUNTS and their settings never can;
--     companies, sites and other records that developers created can, like any other.
--   * if a ticked record has others attached that could not survive without it, they are LISTED and must be ticked
--     too (or the record left out). Nothing is added silently.
-- Idempotent. Rollback: supabase/maintenance/rollback_0127_test_data_item_selection.sql
-- ============================================================================
begin;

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
    ('nav_seen','t.seen_at','t.user_id'), ('export_schedules','t.created_at',null),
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
    ('content_helpful_daily','t.day::timestamptz',null)
  ) r(n, e, d)
  union all
  select p, 'protected', null, null from unnest(array[
    'admin_areas','admin_boundaries','county_codes','inspection_templates','inspection_template_versions',
    'risk_config_versions','permissions','platform_developers','platform_settings','voice_retention_policy','meta',
    'rate_limits','site_code_counters','audit_log','account_restriction_events','voice_disposal_log',
    'evidence_url_audit','report_attachment_url_audit','ai_request_log',
    'test_data_manifests','test_data_manifest_items','test_data_enrolments','test_data_state','test_data_refusals']) p
$mg$;

drop function if exists public.mg_test_data_enrol(uuid, text);

-- the registry is never edited; an entry is removed only by mg_test_data_unenrol (audited)
create or replace function public.mg_guard_test_data_registry()
returns trigger language plpgsql set search_path = public, pg_temp
as $mg$
begin
  if tg_op = 'DELETE' and coalesce(current_setting('mg.test_data_unenrol', true), '') = '1' then return old; end if;
  raise exception 'IMMUTABLE: the test-data registry is changed only through the developer screen';
end
$mg$;
revoke all on function public.mg_guard_test_data_registry() from public, anon, authenticated;
drop trigger if exists test_data_enrolments_append_only on public.test_data_enrolments;
create trigger test_data_enrolments_append_only before update or delete on public.test_data_enrolments
  for each row execute function public.mg_guard_test_data_registry();

create or replace function public.mg_test_data_assert_open(p_cutoff timestamptz)
returns void language plpgsql stable security definer set search_path = public, pg_temp
as $mg$
begin
  if p_cutoff is null or p_cutoff > now() then raise exception 'BAD_CUTOFF: the cutoff must be a past time'; end if;
  if exists (select 1 from public.test_data_state s where s.enrolment_closed_at is not null)
     or exists (select 1 from public.platform_settings p where p.key = 'production_data_locked' and p.value = 'true') then
    raise exception 'CLOSED: test-data enrolment is closed because real data is being accepted';
  end if;
end
$mg$;

create or replace function public.mg_test_data_key_sql(p_table text, p_alias text)
returns text language sql stable set search_path = public, pg_temp
as $mg$
  select 'jsonb_build_object(' || string_agg(format('%L, %I.%I', a.attname, p_alias, a.attname), ', ' order by a.attnum) || ')'
    from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = any(i.indkey)
   where i.indrelid = ('public.' || p_table)::regclass and i.indisprimary
$mg$;

-- Starting from some items, everything that must go with them (p_up = false), or everything that requires them
-- (p_up = true). "Requires": a child row that would be deleted with its parent, or would stop the parent being
-- deleted. Accounts are only ever chosen explicitly, and a record that merely mentions an account is not tied to it.
create or replace function public.mg_test_data_closure(p_manifest uuid, p_seqs int[], p_up boolean)
returns int[] language plpgsql stable set search_path = public, pg_temp
as $mg$
declare v_sel int[] := coalesce(p_seqs, '{}'); v_add int[]; v_changed boolean := true; r record; f record;
  v_from text; v_to text; v_up boolean;
begin
  while v_changed loop
    v_changed := false;
    for r in
      select ch.relname child, pa.relname parent,
             (select string_agg(format('x.%I = y.%I', a.attname, b.attname), ' and ')
                from unnest(c.conkey, c.confkey) k(ck, pk)
                join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.ck
                join pg_attribute b on b.attrelid = c.confrelid and b.attnum = k.pk) cond
        from pg_constraint c
        join pg_class ch on ch.oid = c.conrelid join pg_class pa on pa.oid = c.confrelid
        join public.mg_test_data_rules() rc on rc.table_name = ch.relname and rc.disposition = 'enrol'
        join public.mg_test_data_rules() rp on rp.table_name = pa.relname and rp.disposition = 'enrol'
       where c.contype = 'f' and c.connamespace = 'public'::regnamespace and ch.relname <> 'profiles'
         and ((pa.relname = 'profiles' and c.confdeltype = 'c') or (pa.relname <> 'profiles' and c.confdeltype in ('c','a','r')))
    loop
      v_from := case when p_up then r.child else r.parent end;
      v_to := case when p_up then r.parent else r.child end;
      continue when not exists (select 1 from public.test_data_manifest_items i
                                 where i.manifest_id = p_manifest and i.item_table = v_from and i.seq = any(v_sel));
      execute format(
        'select array_agg(t.seq) from public.%I x join public.%I y on %s
           join public.test_data_manifest_items t on t.manifest_id = $1 and t.item_table = %L and t.record_key = %s
           join public.test_data_manifest_items s on s.manifest_id = $1 and s.item_table = %L and s.record_key = %s
          where s.seq = any($2) and not t.seq = any($2)',
        r.child, r.parent, r.cond,
        v_to, public.mg_test_data_key_sql(v_to, case when p_up then 'y' else 'x' end),
        v_from, public.mg_test_data_key_sql(v_from, case when p_up then 'x' else 'y' end))
        into v_add using p_manifest, v_sel;
      if v_add is not null then v_sel := v_sel || v_add; v_changed := true; end if;
    end loop;
    -- an ELIGIBLE file goes with the record that points at it; a shared or unclear file is never required or taken
    -- (and, when removing, the files of a record that comes off the list come off too)
    for v_up in select unnest(case when p_up then array[true, false] else array[false] end) loop
    for f in select * from public.mg_test_data_file_refs() loop
      execute format(
        'select array_agg(%s.seq) from public.%I x
           join public.test_data_manifest_items fi on fi.manifest_id = $1 and fi.kind = ''file'' and fi.item_table = %L and fi.class = ''include'' and fi.record_key ->> ''name'' = x.%I
           join public.test_data_manifest_items ri on ri.manifest_id = $1 and ri.item_table = %L and ri.record_key = %s
          where %s.seq = any($2) and not %s.seq = any($2)',
        case when v_up then 'ri' else 'fi' end, f.table_name, f.bucket, f.path_column, f.table_name,
        public.mg_test_data_key_sql(f.table_name, 'x'),
        case when v_up then 'fi' else 'ri' end, case when v_up then 'ri' else 'fi' end)
        into v_add using p_manifest, v_sel;
      if v_add is not null then v_sel := v_sel || v_add; v_changed := true; end if;
    end loop;
    end loop;
  end loop;
  return (select coalesce(array_agg(distinct s order by s), '{}') from unnest(v_sel) s);
end
$mg$;

-- a name a person can recognise
create or replace function public.mg_test_data_describe(p_manifest uuid, p_seqs int[])
returns jsonb language plpgsql stable set search_path = public, pg_temp
as $mg$
declare i public.test_data_manifest_items; j jsonb; v_out jsonb := '[]';
begin
  for i in select * from public.test_data_manifest_items where manifest_id = p_manifest and seq = any(p_seqs) order by item_table, seq loop
    j := null;
    if i.kind = 'file' then
      j := jsonb_build_object('name', i.record_key ->> 'name');
    else
      execute format('select to_jsonb(x) from public.%I x where %s = $1', i.item_table, public.mg_test_data_key_sql(i.item_table, 'x'))
        into j using i.record_key;
    end if;
    v_out := v_out || jsonb_build_object(
      'seq', i.seq, 'kind', i.kind, 'item_table', i.item_table, 'class', i.class,
      'label', coalesce(nullif(j ->> 'name', ''), nullif(j ->> 'title', ''), nullif(j ->> 'subject', ''), nullif(j ->> 'email', ''),
                        nullif(j ->> 'code', ''), nullif(left(j ->> 'description', 70), ''), nullif(left(j ->> 'summary', 70), ''),
                        nullif(left(j ->> 'body', 70), ''), nullif(left(j ->> 'message', 70), ''), left(i.record_key::text, 70)),
      'detail', concat_ws(' · ', j ->> 'role', j ->> 'status', left(j ->> 'created_at', 10)),
      'enrolled', exists (select 1 from public.test_data_enrolments e
                           where e.kind = i.kind and e.item_table = i.item_table and e.record_key = i.record_key));
  end loop;
  return v_out;
end
$mg$;

create or replace function public.mg_test_data_enrolled_seqs(p_manifest uuid)
returns int[] language sql stable set search_path = public, pg_temp
as $mg$
  select coalesce(array_agg(i.seq), '{}') from public.test_data_manifest_items i
    join public.test_data_enrolments e on e.kind = i.kind and e.item_table = i.item_table and e.record_key = i.record_key
   where i.manifest_id = p_manifest
$mg$;

-- ---- developer entry points ------------------------------------------------------------------------------------
create or replace function public.mg_test_data_prepare()
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $mg$
declare v_no jsonb;
begin
  v_no := public.mg_test_data_gate('prepare');
  if v_no is not null then return v_no; end if;
  return public.mg_test_data_create_manifest(now());
end
$mg$;

create or replace function public.mg_test_data_list(p_manifest uuid, p_table text, p_enrolled boolean, p_offset int default 0, p_limit int default 50)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $mg$
declare v_no jsonb; v_all int[]; v_page int[]; v_done int[];
begin
  v_no := public.mg_test_data_gate('list');
  if v_no is not null then return v_no; end if;
  v_done := public.mg_test_data_enrolled_seqs(p_manifest);
  select coalesce(array_agg(seq order by seq), '{}') into v_all from public.test_data_manifest_items
   where manifest_id = p_manifest and item_table = p_table and kind <> 'file' and class = 'include' and (seq = any(v_done)) = p_enrolled;
  v_page := v_all[greatest(p_offset, 0) + 1 : greatest(p_offset, 0) + least(greatest(p_limit, 1), 200)];
  return jsonb_build_object('total', cardinality(v_all), 'seqs', to_jsonb(v_all), 'items', public.mg_test_data_describe(p_manifest, v_page));
end
$mg$;

-- what else would have to be ticked (adding), or would come off the list too (removing)
create or replace function public.mg_test_data_plan(p_manifest uuid, p_seqs int[], p_remove boolean)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $mg$
declare v_no jsonb; v_done int[]; v_all int[]; v_extra int[];
begin
  v_no := public.mg_test_data_gate('plan');
  if v_no is not null then return v_no; end if;
  v_done := public.mg_test_data_enrolled_seqs(p_manifest);
  if p_remove then
    v_all := public.mg_test_data_closure(p_manifest, p_seqs, true);
    select coalesce(array_agg(s), '{}') into v_all from unnest(v_all) s where s = any(v_done);
  else
    -- walk from what is ticked AND already listed, so nothing attached is missed
    v_all := public.mg_test_data_closure(p_manifest, p_seqs, false);
    select coalesce(array_agg(s), '{}') into v_all from unnest(v_all) s where not s = any(v_done);
  end if;
  select coalesce(array_agg(s), '{}') into v_extra from unnest(v_all) s where not s = any(coalesce(p_seqs, '{}'));
  return jsonb_build_object('count', cardinality(v_all), 'all', to_jsonb(v_all), 'extra', public.mg_test_data_describe(p_manifest, v_extra));
end
$mg$;

create or replace function public.mg_test_data_enrol_selected(p_manifest uuid, p_seqs int[], p_phrase text)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $mg$
declare v_no jsonb; m public.test_data_manifests; v_plan int[]; v_done int[]; v_new int[]; v_bad bigint; v_blockers jsonb;
begin
  v_no := public.mg_test_data_gate('enrol_selected');
  if v_no is not null then return v_no; end if;
  perform 1 from public.test_data_state for update;
  select * into m from public.test_data_manifests where id = p_manifest;
  if not found then raise exception 'NOT_FOUND: no such preview'; end if;
  perform public.mg_test_data_assert_open(m.cutoff);
  if m.created_at < now() - interval '24 hours' then raise exception 'STALE: reload your data'; end if;
  v_blockers := public.mg_test_data_blockers(m.cutoff);
  if exists (select 1 from jsonb_array_elements(v_blockers) b where b ->> 'reason' = 'unclassified table') then
    raise exception 'BLOCKED: a table has not been classified';
  end if;
  v_done := public.mg_test_data_enrolled_seqs(m.id);
  select coalesce(array_agg(s), '{}') into v_new from (select distinct unnest(coalesce(p_seqs, '{}')) s) q where not s = any(v_done);
  if cardinality(v_new) = 0 then raise exception 'EMPTY: nothing new is selected'; end if;
  if (select count(*) from public.test_data_manifest_items where manifest_id = m.id and seq = any(v_new) and class = 'include') <> cardinality(v_new) then
    raise exception 'NOT_ELIGIBLE: the selection holds an item that cannot be enrolled';
  end if;
  v_plan := public.mg_test_data_closure(m.id, v_new || v_done, false);
  if exists (select 1 from unnest(v_plan) s where not s = any(v_new) and not s = any(v_done)) then
    raise exception 'INCOMPLETE: records attached to your selection are not ticked';
  end if;
  if p_phrase is distinct from 'ENROL ' || cardinality(v_new) || ' TEST RECORDS' then
    raise exception 'CONFIRM: type ENROL % TEST RECORDS', cardinality(v_new);
  end if;
  -- still eligible right now (a file may have gained a second reference, a row may be gone)
  execute format($q$select count(*) from public.test_data_manifest_items s
      where s.manifest_id = $1 and s.seq = any($2)
        and not exists (select 1 from (%s) i where i.class = 'include' and i.kind = s.kind and i.item_table = s.item_table and i.record_key = s.record_key)$q$,
      public.mg_test_data_inventory_sql(m.cutoff)) into v_bad using m.id, v_new;
  if v_bad > 0 then raise exception 'CHANGED: % ticked item(s) changed, reload your data', v_bad; end if;
  insert into public.test_data_enrolments (kind, item_table, record_key, manifest_id, enrolled_by)
  select kind, item_table, record_key, m.id, auth.uid() from public.test_data_manifest_items
   where manifest_id = m.id and seq = any(v_new)
  on conflict (kind, item_table, record_key) do nothing;
  insert into public.audit_log (actor_id, actor_label, action, entity_type, entity_id, summary, details)
  values (auth.uid(), 'developer', 'test_data.enrolled', 'test_data_manifest', m.id::text, 'Selected test data enrolled', jsonb_build_object('items', cardinality(v_new)));
  return jsonb_build_object('enrolled', cardinality(v_new));
end
$mg$;

create or replace function public.mg_test_data_unenrol(p_manifest uuid, p_seqs int[], p_phrase text)
returns jsonb language plpgsql volatile security definer set search_path = public, pg_temp
as $mg$
declare v_no jsonb; v_done int[]; v_all int[];
begin
  v_no := public.mg_test_data_gate('unenrol');
  if v_no is not null then return v_no; end if;
  perform 1 from public.test_data_state for update;
  v_done := public.mg_test_data_enrolled_seqs(p_manifest);
  v_all := public.mg_test_data_closure(p_manifest, p_seqs, true);
  select coalesce(array_agg(s), '{}') into v_all from unnest(v_all) s where s = any(v_done);
  if cardinality(v_all) = 0 then raise exception 'EMPTY: nothing on the list is selected'; end if;
  if p_phrase is distinct from 'REMOVE ' || cardinality(v_all) || ' TEST RECORDS' then
    raise exception 'CONFIRM: type REMOVE % TEST RECORDS', cardinality(v_all);
  end if;
  perform set_config('mg.test_data_unenrol', '1', true);
  delete from public.test_data_enrolments e using public.test_data_manifest_items i
   where i.manifest_id = p_manifest and i.seq = any(v_all) and e.kind = i.kind and e.item_table = i.item_table and e.record_key = i.record_key;
  perform set_config('mg.test_data_unenrol', '', true);
  insert into public.audit_log (actor_id, actor_label, action, entity_type, entity_id, summary, details)
  values (auth.uid(), 'developer', 'test_data.unenrolled', 'test_data_manifest', p_manifest::text, 'Items taken off the test-data list', jsonb_build_object('items', cardinality(v_all)));
  return jsonb_build_object('removed', cardinality(v_all));
end
$mg$;

do $mg$
declare f text;
begin
  foreach f in array array['mg_test_data_rules()','mg_test_data_assert_open(timestamptz)','mg_test_data_key_sql(text,text)',
      'mg_test_data_closure(uuid,int[],boolean)','mg_test_data_describe(uuid,int[])','mg_test_data_enrolled_seqs(uuid)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
  end loop;
  foreach f in array array['mg_test_data_prepare()','mg_test_data_list(uuid,text,boolean,int,int)','mg_test_data_plan(uuid,int[],boolean)',
      'mg_test_data_enrol_selected(uuid,int[],text)','mg_test_data_unenrol(uuid,int[],text)'] loop
    execute format('revoke all on function public.%s from public, anon', f);
    execute format('grant execute on function public.%s to authenticated', f);
  end loop;
end
$mg$;

commit;

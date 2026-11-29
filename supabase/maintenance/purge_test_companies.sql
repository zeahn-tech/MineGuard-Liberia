-- ============================================================================
-- PURGE TEST COMPANIES (owner-run maintenance; NOT a migration; never callable from the app)
--
-- For pre-launch clean-up of TEST data. Deletes the chosen companies AND every record that belongs to them: sites, site codes,
-- incidents, inspections, findings, corrective actions, evidence rows, emergency alerts, site requests, Worker Voice / Ministry
-- Voice reports about those sites, invitations, memberships, imports, and so on. The tables are found automatically by following
-- the database's foreign keys outward from `organizations` (so tables added later are covered too).
--
-- WHAT IT DOES NOT DELETE
--   * user accounts: profiles are kept (company staff are only detached from the company: profiles.organization_id := NULL).
--     Remove test logins afterwards in Supabase -> Authentication -> Users.
--   * Ministry staff, other companies, site-code counters (a deleted code is never reused), the audit log (append-only; it also
--     records this purge).
--   * files in Storage (evidence photos/attachments of deleted rows stay as orphaned files; delete the bucket folders in the dashboard).
--
-- SAFETY
--   1. DRY RUN is the default: it only reports what WOULD be deleted, table by table. Nothing changes.
--   2. To execute you must repeat the exact count in a confirmation phrase: 'DELETE <n> COMPANIES'.
--   3. One transaction: any error rolls everything back. Guards on the affected tables are switched off for the delete and switched
--      back on before it ends (the check at the end must say guards_enabled = true). Two break-glass audit entries are written.
--   4. LAUNCH LOCK: once real data exists, run:  insert into public.platform_settings (key, value) values ('production_data_locked','true')
--      on conflict (key) do update set value = 'true';   After that this script refuses to run at all.
--   5. Choosing companies: by exact NAME, or p_all := true for every company of kind 'operator' (still needs the phrase).
--
-- HOW TO RUN (Supabase SQL editor; paste the whole file; edit ONLY the last statement):
--   a) dry run:  select * from pg_temp.mg_purge_test_companies(array['ZZ Notice Test Co'], false, false, '');
--   b) execute:  select * from pg_temp.mg_purge_test_companies(array['ZZ Notice Test Co'], false, true, 'DELETE 1 COMPANIES');
--   all test companies:  select * from pg_temp.mg_purge_test_companies(array[]::text[], true, false, '');  (then execute with the phrase it prints)
-- Rehearsed on a scratch database (tests/purge-test-companies.test.ts); take a backup first (docs/27 step 3).
-- ============================================================================
create or replace function pg_temp.mg_purge_test_companies(p_names text[], p_all boolean, p_execute boolean, p_confirm text)
returns table (step text, table_name text, row_count bigint)
language plpgsql
as $mg$
declare
  v_locked text;
  v_targets int;
  v_phrase text;
  r record;
  v_cols_child text;
  v_cols_parent text;
  v_new bigint;
  v_pass int := 0;
  v_left bigint;
  v_progress boolean;
  v_deleted bigint;
  v_tbls text[];
  t text;
  v_detached bigint;
begin
  select value into v_locked from public.platform_settings where key = 'production_data_locked';
  if v_locked = 'true' then
    raise exception 'LOCKED: production_data_locked is true; this script refuses to run on launched data';
  end if;

  drop table if exists pg_temp._purge_targets, pg_temp._purge_rows;
  create temp table _purge_targets on commit drop as
    select o.id, o.name, o.ctid as c from public.organizations o
     where o.kind = 'operator' and (p_all or o.name = any (coalesce(p_names, array[]::text[])));
  select count(*) into v_targets from _purge_targets;
  if v_targets = 0 then
    raise exception 'STOP: no company matches (names are matched exactly; operator companies only)';
  end if;
  if not p_all and v_targets <> coalesce(array_length(p_names, 1), 0) then
    raise exception 'STOP: % of the % names you gave did not match a company', coalesce(array_length(p_names, 1), 0) - v_targets, coalesce(array_length(p_names, 1), 0);
  end if;
  v_phrase := 'DELETE ' || v_targets || ' COMPANIES';

  -- 1. find every row that belongs to the targets: follow foreign keys child-ward until nothing new appears (profiles are a boundary)
  create temp table _purge_rows (tbl text not null, row_ctid tid not null, primary key (tbl, row_ctid)) on commit drop;
  insert into _purge_rows select 'public.organizations'::regclass::text, c from _purge_targets;
  loop
    v_pass := v_pass + 1;
    if v_pass > 40 then raise exception 'STOP: foreign-key walk did not settle'; end if;
    v_progress := false;
    for r in
      select c.conrelid::regclass::text as child, c.confrelid::regclass::text as parent, c.oid as con
        from pg_constraint c
       where c.contype = 'f' and c.connamespace = 'public'::regnamespace
         and c.conrelid <> 'public.profiles'::regclass and c.confrelid <> 'public.profiles'::regclass
    loop
      select string_agg(format('c.%I', a.attname), ', ' order by k.ord), string_agg(format('p.%I', b.attname), ', ' order by k.ord)
        into v_cols_child, v_cols_parent
        from pg_constraint c
        cross join lateral unnest(c.conkey, c.confkey) with ordinality as k(ck, pk, ord)
        join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k.ck
        join pg_attribute b on b.attrelid = c.confrelid and b.attnum = k.pk
       where c.oid = r.con;
      execute format(
        'insert into _purge_rows select %L, c.ctid from %s c where exists (select 1 from %s p join _purge_rows m on m.tbl = %L and m.row_ctid = p.ctid where (%s) = (%s)) on conflict do nothing',
        r.child, r.child, r.parent, r.parent, v_cols_child, v_cols_parent);
      get diagnostics v_new = row_count;
      if v_new > 0 then v_progress := true; end if;
    end loop;
    exit when not v_progress;
  end loop;

  -- people to detach (kept as accounts)
  select count(*) into v_detached from public.profiles where organization_id in (select id from _purge_targets);

  step := case when p_execute then 'to delete' else 'would delete' end;
  for r in select m.tbl, count(*) n from _purge_rows m group by m.tbl order by (m.tbl = 'public.organizations'::regclass::text), m.tbl loop
    table_name := r.tbl; row_count := r.n; return next;
  end loop;
  step := 'accounts kept, detached from company'; table_name := 'public.profiles'; row_count := v_detached; return next;
  step := 'companies'; table_name := (select string_agg(name, ' | ' order by name) from _purge_targets); row_count := v_targets; return next;

  if not p_execute then
    step := 'DRY RUN ONLY - to execute, repeat with p_execute = true and this exact phrase'; table_name := v_phrase; row_count := 0; return next;
    return;
  end if;
  if p_confirm is distinct from v_phrase then
    raise exception 'STOP: confirmation phrase must be exactly: %', v_phrase;
  end if;

  -- 2. execute: break-glass audit entry, guards off on the affected tables, delete leaf-first, guards on
  insert into public.audit_log (actor_id, actor_label, action, entity_type, entity_id, summary, details)
  values (null, 'break-glass: purge_test_companies', 'break_glass.purge_started', 'organizations', null,
          'Deleting ' || v_targets || ' test company(ies) and their records (pre-launch clean-up)',
          jsonb_build_object('companies', (select jsonb_agg(name order by name) from _purge_targets), 'database_user', session_user));
  select array_agg(distinct tbl) into v_tbls from _purge_rows;
  foreach t in array v_tbls loop execute format('alter table %s disable trigger user', t); end loop;
  alter table public.profiles disable trigger user;
  update public.profiles set organization_id = null where organization_id in (select id from _purge_targets);

  v_pass := 0;
  loop
    v_pass := v_pass + 1;
    if v_pass > 60 then raise exception 'STOP: could not delete in a safe order (still referenced); rolled back'; end if;
    v_progress := false;
    foreach t in array v_tbls loop
      begin
        execute format('delete from %s where ctid in (select row_ctid from _purge_rows where tbl = %L)', t, t);
        get diagnostics v_deleted = row_count;
        if v_deleted > 0 then
          v_progress := true;
          delete from _purge_rows where tbl = t;
        end if;
      exception when foreign_key_violation then
        null;   -- a child still points here: another table goes first on the next pass
      end;
    end loop;
    select count(*) into v_left from _purge_rows;
    exit when v_left = 0;
    if not v_progress then raise exception 'STOP: % rows could not be deleted; rolled back', v_left; end if;
  end loop;

  foreach t in array v_tbls loop execute format('alter table %s enable trigger user', t); end loop;
  alter table public.profiles enable trigger user;
  insert into public.audit_log (actor_id, actor_label, action, entity_type, entity_id, summary, details)
  values (null, 'break-glass: purge_test_companies', 'break_glass.purge_finished', 'organizations', null,
          'Guards re-enabled; ' || v_targets || ' test company(ies) deleted', jsonb_build_object('phrase', v_phrase));

  step := 'DONE: companies deleted'; table_name := ''; row_count := v_targets; return next;
  step := 'check: guards_enabled'; table_name := (select bool_and(tgenabled = 'O')::text from pg_trigger t2
                                                   where t2.tgrelid in (select x::regclass::oid from unnest(v_tbls) x) and not t2.tgisinternal);
  row_count := 0; return next;
end;
$mg$;

-- >>> edit only this line (dry run by default) <<<
select * from pg_temp.mg_purge_test_companies(array['ZZ Notice Test Co'], false, false, '');

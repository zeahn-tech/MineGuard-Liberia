-- REVIEW TEMPLATE. Read-only. Running it against a hosted database needs separate authorization.
-- Before the role exists: what PUBLIC holds, which mg_preflight would inherit. Each row is
--   refusal category | object
-- using the same category names and predicates as scripts/snapshot-preflight.sh.
-- To repeat it for the created role:  psql -v subject=mg_preflight -f 01-inventory.sql
-- The role's own attributes, memberships and grants are checked by 02a-verify-role.sql.
-- The last line is "inventory-complete"; without it the run did not finish.
\set ON_ERROR_STOP on
\if :{?subject}
\else
  \set subject public
\endif
begin transaction read only;
set local search_path = pg_catalog;

with who as (select coalesce((select oid from pg_roles where rolname = :'subject'), 0::oid) as oid),
ns as (
  select oid, nspname, has_schema_privilege(:'subject', oid, 'usage') as usage from pg_namespace
  where nspname !~ '^pg_' and nspname <> 'information_schema'),
rel as (
  select c.oid, c.relkind, ns.nspname, ns.usage, format('%I.%I', ns.nspname, c.relname) as name
  from pg_class c join ns on ns.oid = c.relnamespace where c.relkind in ('r', 'v', 'm', 'f', 'p', 'S')),
found(category, object) as (
  select 'database-create', datname::text from pg_database where datallowconn
    and has_database_privilege(:'subject', oid, 'connect') and has_database_privilege(:'subject', oid, 'create')
  union select 'temporary-tables', datname::text from pg_database where datallowconn
    and has_database_privilege(:'subject', oid, 'connect') and has_database_privilege(:'subject', oid, 'temporary')
  union select 'schema-create', nspname::text from ns where has_schema_privilege(:'subject', oid, 'create')
  union select 'table-privilege', name from rel
    where nspname <> 'net' and case when relkind = 'S' then false else
      (usage and (has_table_privilege(:'subject', oid, 'select,insert,update,delete,truncate,references,trigger')
        or has_any_column_privilege(:'subject', oid, 'select,insert,update,references')))
      -- MAINTAIN (17+) needs no schema USAGE: VACUUM and ANALYZE of the whole database reach it
      or case when current_setting('server_version_num')::int >= 170000
        then has_table_privilege(:'subject', oid, 'maintain') else false end end
  union select 'sequence-privilege', name from rel
    where usage and nspname <> 'net'
      and case when relkind = 'S' then has_sequence_privilege(:'subject', oid, 'usage,select,update') else false end
  union select 'security-definer-function', p.oid::regprocedure::text from pg_proc p join ns on ns.oid = p.pronamespace
    where ns.usage and p.prosecdef and has_function_privilege(:'subject', p.oid, 'execute')
      and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
  union select 'foreign-data-wrapper', fdwname::text from pg_foreign_data_wrapper
    where has_foreign_data_wrapper_privilege(:'subject', oid, 'usage')
  union select 'foreign-server', srvname::text from pg_foreign_server where has_server_privilege(:'subject', oid, 'usage')
  union select 'large-object-access', l.oid::text from pg_largeobject_metadata l, aclexplode(l.lomacl) a
    where a.grantee = 0
  union select 'system-object-privilege', s.name from (
      select 'pg_class'::regclass as cls, c.oid as obj, 0 as sub, c.relacl as acl,
             acldefault(case when c.relkind = 'S' then 's'::"char" else 'r'::"char" end, c.relowner)
               -- initdb grants these on information_schema without recording them in pg_init_privs
               || case when c.relnamespace = 'information_schema'::regnamespace
                    then array[makeaclitem(0, c.relowner, 'SELECT', false)] else '{}'::aclitem[] end as def,
             c.oid::regclass::text as name
        from pg_class c where c.relnamespace in ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
      union all select 'pg_class'::regclass, c.oid, a.attnum, a.attacl, acldefault('c', c.relowner), c.oid::regclass::text || '.' || a.attname
        from pg_attribute a join pg_class c on c.oid = a.attrelid
        where c.relnamespace in ('pg_catalog'::regnamespace, 'information_schema'::regnamespace) and a.attacl is not null
      union all select 'pg_proc'::regclass, p.oid, 0, p.proacl, acldefault('f', p.proowner), p.oid::regprocedure::text
        from pg_proc p where p.pronamespace in ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
      union all select 'pg_namespace'::regclass, n.oid, 0, n.nspacl, acldefault('n', n.nspowner)
               || case when n.nspname = 'information_schema'
                    then array[makeaclitem(0, n.nspowner, 'USAGE', false)] else '{}'::aclitem[] end, n.nspname::text
        from pg_namespace n where n.nspname in ('pg_catalog', 'information_schema')
    ) s, aclexplode(s.acl) a, who
    where a.grantee in (0, who.oid)
      and not exists (
        select 1 from aclexplode(coalesce(
          (select i.initprivs from pg_init_privs i where i.classoid = s.cls and i.objoid = s.obj and i.objsubid = s.sub), s.def)) b
        where b.grantee = a.grantee and b.privilege_type = a.privilege_type)
  union select 'tablespace-create', spcname::text from pg_tablespace
    where has_tablespace_privilege(:'subject', oid, 'create')
  -- this session's values, then settings stored for all roles or for the subject
  union select 'unsafe-setting', 'lo_compat_privileges' where current_setting('lo_compat_privileges')::boolean
  union select 'unsafe-setting', 'session_replication_role' where current_setting('session_replication_role') <> 'origin'
  union select 'unsafe-setting', split_part(c, '=', 1)
    from pg_db_role_setting s, unnest(s.setconfig) c, who
    where s.setrole in (0, who.oid)
      and case split_part(c, '=', 1)
            when 'lo_compat_privileges' then split_part(c, '=', 2)::boolean
            when 'session_replication_role' then lower(split_part(c, '=', 2)) <> 'origin'
            else false end
  union select 'parameter-privilege', p.parname from pg_parameter_acl p, aclexplode(p.paracl) a, who
    where a.grantee in (0, who.oid)
  union select 'pg-net-schema', nspname::text from ns where nspname = 'net' and usage
  union select 'pg-net-table', name from rel
    where nspname = 'net' and case when relkind = 'S' then false else
      has_table_privilege(:'subject', oid, 'select,insert,update,delete,truncate,references,trigger')
      or has_any_column_privilege(:'subject', oid, 'select,insert,update,references')
      or case when current_setting('server_version_num')::int >= 170000
        then has_table_privilege(:'subject', oid, 'maintain') else false end end
  union select 'pg-net-sequence', name from rel
    where nspname = 'net'
      and case when relkind = 'S' then has_sequence_privilege(:'subject', oid, 'usage,select,update') else false end
  union select 'pg-net-function', p.oid::regprocedure::text from pg_proc p join ns on ns.oid = p.pronamespace
    where ns.nspname = 'net' and has_function_privilege(:'subject', p.oid, 'execute')
)
select category, object from found order by 1, 2;

-- Information for a pg_net remediation plan, not a refusal: what postgres holds in "net"
-- by direct grant or ownership, as opposed to through PUBLIC.
select 'postgres-direct', format('%I.%I', n.nspname, c.relname), a.privilege_type
  from pg_class c join pg_namespace n on n.oid = c.relnamespace,
       aclexplode(coalesce(c.relacl, acldefault(case when c.relkind = 'S' then 's'::"char" else 'r'::"char" end, c.relowner))) a
 where n.nspname = 'net' and c.relkind in ('r', 'S') and a.grantee = (select oid from pg_roles where rolname = 'postgres')
union all
select 'postgres-direct', p.oid::regprocedure::text, a.privilege_type
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace,
       aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
 where n.nspname = 'net' and a.grantee = (select oid from pg_roles where rolname = 'postgres')
 order by 2, 3;

select 'inventory-complete';
rollback;

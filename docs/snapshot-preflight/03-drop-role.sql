-- REVIEW TEMPLATE. Do not run against a hosted database without separate authorization.
-- Run with psql as the administrator that created the role (PostgreSQL 16 or later).
-- DROP OWNED only reaches the CURRENT database. If the role still has objects or grants
-- elsewhere, this stops with the login disabled and lists those databases: run the same
-- file in each of them (psql -d <database> -f 03-drop-role.sql). The last run drops the role.
-- "(shared object)" means a database or tablespace it owns: reassign or drop that by hand.
-- A grant made by another role may survive DROP OWNED (PostgreSQL only warns). Each one is
-- listed as  blocker | object type | object | reason. The named grantor (or a superuser)
-- must revoke it in that database, then run this file again:
--   REVOKE ALL ON <type> <object> FROM mg_preflight;            -- TABLE, SCHEMA, SEQUENCE, ...
--   REVOKE ALL (<column>) ON TABLE <table> FROM mg_preflight;   -- for a column
\set ON_ERROR_STOP on
select exists (select 1 from pg_roles where rolname = 'mg_preflight') as present \gset
\if :present
  alter role mg_preflight nologin;                          -- no new sessions
  grant mg_preflight to current_user with inherit true;     -- needed for the two steps below
  select pg_terminate_backend(pid) from pg_stat_activity where usename = 'mg_preflight';
  drop owned by mg_preflight;                               -- this database only

  select distinct 'still-owns-objects-in', coalesce(d.datname, '(shared object)')
    from pg_shdepend s join pg_roles r on r.oid = s.refobjid left join pg_database d on d.oid = s.dbid
   where s.refclassid = 'pg_authid'::regclass and r.rolname = 'mg_preflight';
  -- Describe what is left here (objects in other databases can only be named from inside them).
  with me as (select oid from pg_roles where rolname = 'mg_preflight'),
  acl(classid, objid, objsubid, items) as (
    select 'pg_class'::regclass, oid, 0, relacl from pg_class
    union all select 'pg_class'::regclass, attrelid, attnum::int, attacl from pg_attribute where attacl is not null
    union all select 'pg_namespace'::regclass, oid, 0, nspacl from pg_namespace
    union all select 'pg_proc'::regclass, oid, 0, proacl from pg_proc
    union all select 'pg_type'::regclass, oid, 0, typacl from pg_type
    union all select 'pg_language'::regclass, oid, 0, lanacl from pg_language
    union all select 'pg_database'::regclass, oid, 0, datacl from pg_database
    union all select 'pg_tablespace'::regclass, oid, 0, spcacl from pg_tablespace
    union all select 'pg_foreign_data_wrapper'::regclass, oid, 0, fdwacl from pg_foreign_data_wrapper
    union all select 'pg_foreign_server'::regclass, oid, 0, srvacl from pg_foreign_server
    union all select 'pg_largeobject'::regclass, oid, 0, lomacl from pg_largeobject_metadata)
  select distinct 'blocker', o.type, o.identity,
         case d.deptype
           when 'o' then 'owned by mg_preflight'
           when 'a' then 'granted by ' || coalesce((
             select string_agg(distinct a.grantor::regrole::text, ', ') from acl, aclexplode(acl.items) a
              where acl.classid = d.classid and acl.objid = d.objid and acl.objsubid = d.objsubid and a.grantee = me.oid),
             'an unknown role: inspect the object')
           else 'a policy or other dependency' end
    from pg_shdepend d join me on d.refobjid = me.oid,
         pg_identify_object(d.classid, d.objid, d.objsubid) o
   where d.refclassid = 'pg_authid'::regclass
     and d.dbid in (0, (select oid from pg_database where datname = current_database()));

  select count(*) > 0 as remaining
    from pg_shdepend s join pg_roles r on r.oid = s.refobjid
   where s.refclassid = 'pg_authid'::regclass and r.rolname = 'mg_preflight' \gset
  \if :remaining
    do $$ begin raise exception 'mg_preflight was NOT dropped (login stays disabled): resolve every database and blocker listed above'; end $$;
  \else
    drop role mg_preflight;
  \endif
\endif

-- REVIEW TEMPLATE. Do not run against a hosted database without separate authorization.
-- Run with psql as the administrator that created the role (PostgreSQL 16 or later).
-- DROP OWNED only reaches the CURRENT database. If the role still has objects or grants
-- elsewhere, this stops with the login disabled and lists those databases: run the same
-- file in each of them (psql -d <database> -f 03-drop-role.sql). The last run drops the role.
-- "(shared object)" means a database or tablespace it owns: reassign or drop that by hand.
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
  select count(*) > 0 as remaining
    from pg_shdepend s join pg_roles r on r.oid = s.refobjid
   where s.refclassid = 'pg_authid'::regclass and r.rolname = 'mg_preflight' \gset
  \if :remaining
    do $$ begin raise exception 'mg_preflight was not dropped: see the databases listed above'; end $$;
  \else
    drop role mg_preflight;
  \endif
\endif

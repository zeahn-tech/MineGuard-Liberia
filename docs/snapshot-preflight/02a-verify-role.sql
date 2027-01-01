-- REVIEW TEMPLATE. Read-only. Running it against a hosted database needs separate authorization.
-- Run after 02-create-role.sql. Each row is  refusal category | detail.
-- Only the line "verification-complete" means nothing was found.
-- Object privileges are checked separately: psql -v subject=mg_preflight -f 01-inventory.sql
\set ON_ERROR_STOP on
begin transaction read only;
set local search_path = pg_catalog;

with me as (select * from pg_roles where rolname = 'mg_preflight'),
found(category, detail) as (
  select 'unexpected-role', 'mg_preflight does not exist' where not exists (select 1 from me)
  union select 'role-attribute', a.name from me, lateral (values
      ('superuser', rolsuper), ('createrole', rolcreaterole), ('createdb', rolcreatedb),
      ('replication', rolreplication), ('bypassrls', rolbypassrls), ('inherit', rolinherit)) a(name, on_)
    where a.on_
  union select 'connection-limit', rolconnlimit::text from me where rolconnlimit not between 2 and 5
  union select 'expiry', coalesce(rolvaliduntil::text, 'none') from me
    where rolvaliduntil is null or rolvaliduntil > now() + interval '24 hours' or rolvaliduntil <= now()
  union select 'role-setting', coalesce((select datname from pg_database where oid = s.setdatabase), 'all databases') || ': ' || c
    from pg_db_role_setting s join me on s.setrole = me.oid, unnest(s.setconfig) c
    where c <> 'default_transaction_read_only=on'
  union select 'membership', m.roleid::regrole::text from pg_auth_members m join me on m.member = me.oid
  -- pg_shdepend is shared: ownership, grants and policies in every database
  union select 'direct-grant-or-ownership',
      format('database %s: %s %s', coalesce((select datname from pg_database where oid = d.dbid), '(shared)'),
             case d.deptype when 'o' then 'owns' when 'a' then 'is granted on' when 'r' then 'policy names it on' else d.deptype::text end,
             d.classid::regclass::text || ' ' || d.objid)
    from pg_shdepend d join me on d.refobjid = me.oid where d.refclassid = 'pg_authid'::regclass
)
select category, detail from found
union all select 'verification-complete', '' where not exists (select 1 from found)
order by 1, 2;

rollback;

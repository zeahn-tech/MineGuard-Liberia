-- REVIEW TEMPLATE. Read-only. Running it against a hosted database needs separate authorization.
-- Lists what PUBLIC holds (every role, including mg_preflight, has it) and, for pg_net,
-- what postgres holds by DIRECT grant or ownership as opposed to through PUBLIC.
begin transaction read only;

with obj(kind, schema_name, name, owner, acl) as (
  select 'database', null::name, datname::text, datdba, coalesce(datacl, acldefault('d', datdba))
    from pg_database where datname = current_database()
  union all select 'schema', nspname, nspname::text, nspowner, coalesce(nspacl, acldefault('n', nspowner))
    from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema'
  union all select case c.relkind when 'S' then 'sequence' else 'relation' end, n.nspname, c.relname::text, c.relowner,
      coalesce(c.relacl, acldefault(case c.relkind when 'S' then 's'::"char" else 'r'::"char" end, c.relowner))
    from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'v', 'm', 'f', 'p', 'S') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
  union all select case when p.prosecdef then 'definer function' else 'function' end, n.nspname,
      p.oid::regprocedure::text, p.proowner, coalesce(p.proacl, acldefault('f', p.proowner))
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname !~ '^pg_' and n.nspname <> 'information_schema' and (p.prosecdef or n.nspname = 'net')
)
select o.kind, o.schema_name, o.name,
       case when a.grantee = 0 then 'PUBLIC' else 'postgres (direct)' end as holder,
       a.privilege_type
  from obj o, aclexplode(o.acl) a
 where a.grantee = 0
    or ((o.schema_name = 'net') and a.grantee = (select oid from pg_roles where rolname = 'postgres'))
 order by 1, 2, 3, 4, 5;

rollback;

-- REVIEW TEMPLATE. Do not run against a hosted database without separate authorization.
-- Run with psql as the administrator (needs CREATEROLE). No password is stored here:
-- afterwards run  \password mg_preflight  in the same psql session.
-- The role expires after four hours. Re-running fails if the role already exists.
\set ON_ERROR_STOP on
begin;
create role mg_preflight login noinherit nosuperuser nocreatedb nocreaterole noreplication nobypassrls
  connection limit 5;
alter role mg_preflight set default_transaction_read_only = on; -- a default only, not a boundary
do $$ begin
  execute format('alter role mg_preflight valid until %L', now() + interval '4 hours');
end $$;
commit;

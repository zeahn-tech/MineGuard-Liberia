-- REVIEW TEMPLATE. Do not run against a hosted database without separate authorization.
-- Run with psql as the administrator that created the role (PostgreSQL 16 or later).
-- Safe to repeat if it stops part-way.
\set ON_ERROR_STOP on
select exists (select 1 from pg_roles where rolname = 'mg_preflight') as present \gset
\if :present
  alter role mg_preflight nologin;                          -- no new sessions
  grant mg_preflight to current_user with inherit true;     -- needed for the two steps below
  select pg_terminate_backend(pid) from pg_stat_activity where usename = 'mg_preflight';
  drop owned by mg_preflight;                               -- anything it made or was granted here
  drop role mg_preflight;
\endif

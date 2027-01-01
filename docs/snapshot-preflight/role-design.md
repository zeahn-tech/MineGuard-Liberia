# Snapshot preflight role: design

Status: proposed, for review. Nothing here has been run on a hosted database.

## Lifecycle

1. Run `01-inventory.sql` (read-only) and resolve every row. It covers what PUBLIC would give
   the role; it **cannot** cover the role's own attributes or grants, which do not exist yet.
2. `02-create-role.sql`, then `\password mg_preflight`. Expires after 4 hours.
   Then run `02a-verify-role.sql` and `01-inventory.sql` with `-v subject=mg_preflight`.
3. Set the two `SUPABASE_PREFLIGHT_DB_*` environment secrets and run the workflow once.
4. `03-drop-role.sql`, then delete the two secrets. Drop the role whether the run passed or not.
   If it lists other databases, run it again in each one; `DROP OWNED` does not cross databases.
   If it lists a blocker granted by another role, that grantor or a superuser revokes it first.
   Until the file ends without error the role still exists, with login disabled, and the
   administrator who ran it remains an inheriting member.

Expiry blocks new password logins only; it does not end sessions. Step 4 is still required.

## Refusal conditions

The script checks the privileges listed below after connecting and before it exports a snapshot
or consumes a transaction ID. Any one refuses the run. It is not a complete audit of the server.

**A refusal does not restrain the credential.** It only stops the script. Whoever holds the
password can still use everything the role has, until the role is dropped. The controls that
matter are the checks before and after creation, a short life and prompt removal.

| Category | Condition |
|---|---|
| `unexpected-role` | not `mg_preflight`, or the session user differs |
| `role-attribute` | superuser, createrole, createdb, replication, bypassrls or inherit |
| `connection-limit` | not between 2 and 5 (the run holds two sessions at once) |
| `expiry` | unset, past, or more than 24 hours away |
| `membership` | member of any role |
| `direct-grant-or-ownership` | owns anything, is granted anything, or is named in a policy |
| `database-create`, `temporary-tables` | CREATE or TEMPORARY on any database it can connect to |
| `system-object-privilege` | a `pg_catalog` or `information_schema` privilege for PUBLIC or the role beyond the initial one |
| `parameter-privilege` | SET or ALTER SYSTEM on a parameter for PUBLIC or the role |
| `tablespace-create` | CREATE on a tablespace |
| `unsafe-setting` | `lo_compat_privileges` on (large-object permissions are then not enforced), or `session_replication_role` other than `origin` |
| `role-setting` | any setting stored for the role except `default_transaction_read_only=on` |
| `schema-create` | CREATE on any non-system schema |
| `table-privilege`, `sequence-privilege` | any privilege, incl. column level, in a schema it can use |
| `table-privilege` (PostgreSQL 17+) | MAINTAIN on any application table, with or without schema USAGE |
| `security-definer-function` | can execute one in a schema it can use |
| `foreign-data-wrapper` | USAGE on a foreign data wrapper |
| `foreign-server` | USAGE on a foreign server |
| `large-object-access` | a large object grants anything to PUBLIC |
| `pg-net-schema` | USAGE on schema `net` |
| `pg-net-table` | any table or column privilege in `net`, even without schema USAGE |
| `pg-net-sequence` | any sequence privilege in `net`, even without schema USAGE |
| `pg-net-function` | EXECUTE on any function in `net`, even without schema USAGE |

There is no allow-list. A check that errors, returns nothing or returns unexpected text refuses.

## Earlier production findings (not re-verified)

- PUBLIC held privileges on the `pg_net` schema, its two data-bearing tables, its sequence and
  its HTTP functions.
- The `postgres` cron role had no INSERT, sequence USAGE or HTTP function EXECUTE of its own.

A remediation (separately authorized) must give `postgres` its own direct grants first, confirm
them in `aclexplode` output rather than with `has_*_privilege` (which includes PUBLIC), then
revoke from PUBLIC, then test cron delivery. Who is able to revoke on the hosted objects
depends on their owner, which is not verified.

## Expected to refuse today

- **TEMPORARY**: PostgreSQL grants it to PUBLIC by default. Revoking it affects every role, so
  grant it explicitly to any role that needs it first.
- **`public.track_community_report(text)`**: SECURITY DEFINER, executable by PUBLIC in a database
  built from the migrations, and it writes to `public.rate_limits`. `anon` and `authenticated`
  have explicit grants; check other callers before revoking PUBLIC.
- **pg_net**, as above.
- Hosted extensions may add further PUBLIC grants. Unknown until the inventory is run.

## Accepted, not checked

- Creating large objects, advisory locks, NOTIFY and ordinary session settings: available to
  any login, and not practical to revoke. These can use storage or resources; the role is
  therefore **not read-only**. `default_transaction_read_only` can be switched off by the role.
- Reading system catalogs, including function source.
- Non-SECURITY-DEFINER functions outside `net`: they run with the role's own privileges, but an
  extension function with outside effects would not be detected.
- **Other databases.** The check sees database-level CONNECT, CREATE and TEMPORARY for every
  database, and the role's own grants and ownership everywhere (`pg_shdepend`). It cannot see
  what PUBLIC holds on schemas, tables, functions or large objects inside another database.
  Any role that can connect to a database can create large objects there; only revoking CONNECT
  prevents that, and nothing here does so.
- Changes made after the check, during the same run.

## Workflow configuration and secret boundary

- Secrets: `SUPABASE_PREFLIGHT_DB_USER`, `SUPABASE_PREFLIGHT_DB_PASSWORD`.
- Variables: `SUPABASE_DB_HOST` (shared with the backup), `SUPABASE_PROJECT_REF`,
  `SUPABASE_DB_CA_CERT`. A missing one fails the run. Whether they exist is not verified.
- The job uses the `production-backup` environment, which also holds the administrator secrets
  used by backups. Only the environment's deployment-branch rule can keep another branch's
  version of this workflow away from them. That rule is not verified.

## What the statement test can and cannot show

The test compares every statement the server logs for the role with an exact list (`psql`) and
with a reference `pg_dump` of the same local database. It shows what this script version sends
there. It does not make the role read-only, and it does not see work done inside functions,
fast-path calls, a different `pg_dump` version's behaviour on another database, or anything a
password holder does outside the script.

# Snapshot preflight role: design

Status: proposed, for review. Nothing here has been run on a hosted database.

## Lifecycle

1. Run `01-inventory.sql` (read-only) and resolve every refusal condition.
2. `02-create-role.sql`, then `\password mg_preflight`. Expires after 4 hours.
3. Set the two `SUPABASE_PREFLIGHT_DB_*` environment secrets and run the workflow once.
4. `03-drop-role.sql`, then delete the two secrets. Drop the role whether the run passed or not.

Expiry blocks new password logins only; it does not end sessions. Step 4 is still required.

## Refusal conditions

The script checks effective privileges (direct, inherited and PUBLIC) after connecting and
before it exports a snapshot or consumes a transaction ID. Any one refuses the run.

| Category | Condition |
|---|---|
| `unexpected-role` | not `mg_preflight`, or the session user differs |
| `role-attribute` | superuser, createrole, createdb, replication, bypassrls or inherit |
| `connection-limit` | not between 1 and 5 |
| `expiry` | unset, past, or more than 24 hours away |
| `membership` | member of any role |
| `direct-grant-or-ownership` | owns anything, is granted anything, or is named in a policy |
| `database-create`, `temporary-tables` | CREATE or TEMPORARY on the database |
| `schema-create` | CREATE on any non-system schema |
| `table-privilege`, `sequence-privilege` | any privilege, incl. column level, in a schema it can use |
| `security-definer-function` | can execute one in a schema it can use |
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
- Other databases in the cluster.
- Changes made after the check, during the same run.

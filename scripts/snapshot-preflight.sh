#!/usr/bin/env bash
# Read-only check that an exported PostgreSQL snapshot can be shared across
# separate connections (e.g. through a session-mode pooler).
# Connection comes from libpq variables: PGHOST PGPORT PGUSER PGPASSWORD PGDATABASE
# and PGSSLROOTCERT (the server's CA certificate file). TLS is always verify-full:
# encrypted, chain checked against that CA, and the host name must match. There is
# no fallback, and any PGSSLMODE from the caller is overridden.
# Output is fixed PASS/FAIL lines only: never ids, hosts, users or database messages.
#
# No application table or record is read or modified: the only statements are
# session settings, snapshot functions and a schema-only pg_dump to /dev/null.
# It is NOT strictly read-only in the broadest database sense:
#   * pg_current_xact_id() consumes one transaction ID, so that a session which
#     did not import the snapshot is guaranteed to see a different state;
#   * holding a snapshot for the hold period delays vacuum cleanup meanwhile.
#
# Must run as the temporary role mg_preflight with no grants. pg_dump therefore
# excludes every relation, so it locks no table and needs no table privilege. "No
# grants" is not "no access": the role still has whatever PUBLIC has, so the role
# check below refuses to continue when that is more than the design accepts.
# Design and SQL templates: docs/snapshot-preflight/.
#
# The hostname and port only express the intended connection. A passing run shows
# that snapshot sharing worked over it; it does not prove which pooler mode served it.
set -uo pipefail
set +x
umask 077

# Nothing inherited may weaken or redirect the connection.
unset PGSERVICE PGSERVICEFILE PGHOSTADDR PGOPTIONS PGSSLCRL PGSSLCRLDIR PGREQUIRESSL
export PGSSLMODE=verify-full PGGSSENCMODE=disable

TMP="$(mktemp -d 2>/dev/null)" || { echo "FAIL setup category=no-temp-dir"; echo "RESULT FAIL"; exit 1; }
EXP_PID=""
SLEEP_PID=""
CHILD="" # the client call in progress
cleanup() {
  trap '' INT TERM HUP # a second signal must not cut the cleanup short
  if [ -n "$CHILD" ]; then
    kill "$CHILD" 2>/dev/null # timeout forwards it, then kills after its grace period
    # Polled, not waited for: a second `wait` on the pid whose `wait` the signal
    # interrupted can block for ever.
    for _ in $(seq 50); do
      kill -0 "$CHILD" 2>/dev/null || break
      sleep 0.1
    done
    kill -9 "$CHILD" 2>/dev/null
  fi
  [ -n "$SLEEP_PID" ] && kill "$SLEEP_PID" 2>/dev/null
  [ -n "$EXP_PID" ] && kill -9 "$EXP_PID" 2>/dev/null
  rm -rf "$TMP"
  # Set by the workflow, which wrote the certificate file for this run only.
  [ "${PREFLIGHT_DELETE_CA_FILE:-}" = 1 ] && rm -f "${PGSSLROOTCERT:-}"
}
trap cleanup EXIT
trap 'exit 130' INT TERM HUP # a cancelled job still runs the cleanup
trap '' PIPE # a dead exporter must be reported, not kill the script silently
exec 2>"$TMP/shell.err"

export PGCONNECT_TIMEOUT=15 PGAPPNAME=snapshot-preflight LC_ALL=C LC_MESSAGES=C
RELEASE_WAIT="${PREFLIGHT_RELEASE_WAIT:-30}"
# How long the exporter must stay usable, and how often it is kept active. The
# heartbeat must be well under the exporter's 180s idle-in-transaction timeout.
HOLD="${PREFLIGHT_HOLD_SECONDS:-300}"
HEARTBEAT="${PREFLIGHT_HEARTBEAT_SECONDS:-30}"
# Client-side limit on every one-shot call, in case the pooler stops answering.
CALL_TIMEOUT="${PREFLIGHT_CALL_TIMEOUT:-60}"

say() {
  echo "$1"
  [ -n "${GITHUB_STEP_SUMMARY:-}" ] && echo "- $1" >>"$GITHUB_STEP_SUMMARY"
  return 0
}
pass() { say "PASS $1"; }
fail() { say "FAIL $1 category=$2"; say "RESULT FAIL"; exit 1; }

# Map a private error file to a fixed category. The file itself is never printed.
category() {
  if grep -qiE 'certificate|does not match host name|does not support SSL|SSL error|sslrootcert' "$1"; then echo tls
  elif grep -qiE 'password authentication failed|no password supplied|tenant or user not found' "$1"; then echo auth
  elif grep -qiE 'could not connect|connection refused|could not translate host|timeout expired|connection to server .* failed' "$1"; then echo connect
  elif grep -qi 'server version mismatch' "$1"; then echo version
  elif grep -qiE 'invalid snapshot identifier|ERROR: +snapshot "[^"]*" does not exist' "$1"; then echo snapshot-invalid
  elif grep -qiE 'permission denied|must be' "$1"; then echo permission
  elif grep -qiE 'statement timeout|idle-in-transaction' "$1"; then echo timeout
  elif grep -qiE 'server closed the connection|terminating connection' "$1"; then echo connection-lost
  else echo unexpected; fi
}

# Run a client with a time limit; a timeout is recorded in the private error stream.
# It runs in the background and is waited for, so that a signal is handled at once.
# For the same reason callers must not put it in a pipeline or a $(...) subshell.
bounded() {
  timeout --foreground -k 3 "$CALL_TIMEOUT" "$@" <&0 &
  CHILD=$!
  wait "$CHILD"
  local rc=$?
  CHILD=""
  [ "$rc" -eq 124 ] && echo 'statement timeout' >&2
  return "$rc"
}

# One-shot session. Prints query results; errors go to the named file.
q() { bounded psql -X -q -tA -v ON_ERROR_STOP=1 -f - 2>"$TMP/$1"; }

dump_with_snapshot() {
  bounded pg_dump --snapshot="$SNAP" --lock-wait-timeout=15000 --schema-only --schema=public --exclude-table='*.*' --no-owner -f /dev/null 2>"$TMP/$1"
}

# --- role check: refuse anything beyond a bare login -----------------------------
# "No explicit grants" is not enough: PUBLIC privileges count, so effective
# privileges are tested. Prints one category per violation, or "ok".
# Accepted, not checked here: see docs/snapshot-preflight/role-design.md.
role_check_sql() {
  cat <<'SQL'
set search_path = pg_catalog;
with me as (select * from pg_roles where rolname = current_user),
ns as (
  select oid, nspname, has_schema_privilege(oid, 'usage') as usage from pg_namespace
  where nspname !~ '^pg_' and nspname <> 'information_schema'),
rel as (
  select c.oid, c.relkind, ns.nspname, ns.usage from pg_class c join ns on ns.oid = c.relnamespace
  where c.relkind in ('r', 'v', 'm', 'f', 'p', 'S')),
bad(code) as (
  select 'unexpected-role' where current_user <> 'mg_preflight' or session_user <> current_user
  union select 'role-attribute' from me
    where rolsuper or rolcreaterole or rolcreatedb or rolreplication or rolbypassrls or rolinherit
  union select 'connection-limit' from me where rolconnlimit not between 2 and 5
  union select 'expiry' from me
    where rolvaliduntil is null or rolvaliduntil > now() + interval '24 hours' or rolvaliduntil <= now()
  union select 'membership' from pg_auth_members m join me on m.member = me.oid
  -- ownership, direct grants and policies that name the role
  union select 'direct-grant-or-ownership' from pg_shdepend d join me on d.refobjid = me.oid
    where d.refclassid = 'pg_authid'::regclass
  -- every database the role can connect to, not only this one
  union select 'database-create' from pg_database where datallowconn
    and has_database_privilege(oid, 'connect') and has_database_privilege(oid, 'create')
  union select 'temporary-tables' from pg_database where datallowconn
    and has_database_privilege(oid, 'connect') and has_database_privilege(oid, 'temporary')
  -- system objects: anything given to PUBLIC or this role beyond the initial privileges
  union select 'system-object-privilege' from (
      select 'pg_class'::regclass as cls, c.oid as obj, 0 as sub, c.relacl as acl,
             acldefault(case when c.relkind = 'S' then 's'::"char" else 'r'::"char" end, c.relowner)
               -- initdb grants these on information_schema without recording them in pg_init_privs
               || case when c.relnamespace = 'information_schema'::regnamespace
                    then array[makeaclitem(0, c.relowner, 'SELECT', false)] else '{}'::aclitem[] end as def
        from pg_class c where c.relnamespace in ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
      union all select 'pg_class'::regclass, c.oid, a.attnum, a.attacl, acldefault('c', c.relowner)
        from pg_attribute a join pg_class c on c.oid = a.attrelid
        where c.relnamespace in ('pg_catalog'::regnamespace, 'information_schema'::regnamespace) and a.attacl is not null
      union all select 'pg_proc'::regclass, p.oid, 0, p.proacl, acldefault('f', p.proowner)
        from pg_proc p where p.pronamespace in ('pg_catalog'::regnamespace, 'information_schema'::regnamespace)
      union all select 'pg_namespace'::regclass, n.oid, 0, n.nspacl, acldefault('n', n.nspowner)
               || case when n.nspname = 'information_schema'
                    then array[makeaclitem(0, n.nspowner, 'USAGE', false)] else '{}'::aclitem[] end
        from pg_namespace n where n.nspname in ('pg_catalog', 'information_schema')
    ) s, aclexplode(s.acl) a
    where a.grantee in (0, (select oid from me))
      and not exists (
        select 1 from aclexplode(coalesce(
          (select i.initprivs from pg_init_privs i where i.classoid = s.cls and i.objoid = s.obj and i.objsubid = s.sub), s.def)) b
        where b.grantee = a.grantee and b.privilege_type = a.privilege_type)
  union select 'tablespace-create' from pg_tablespace where has_tablespace_privilege(oid, 'create')
  -- settings that change what the privilege checks mean, whatever their source
  union select 'unsafe-setting' where current_setting('lo_compat_privileges')::boolean
    or current_setting('session_replication_role') <> 'origin'
  -- the role may carry the one setting 02-create-role.sql gives it, in no other value
  union select 'role-setting' from pg_db_role_setting s join me on s.setrole = me.oid, unnest(s.setconfig) c
    where c <> 'default_transaction_read_only=on'
  union select 'parameter-privilege' from pg_parameter_acl p, aclexplode(p.paracl) a
    where a.grantee in (0, (select oid from me))
  union select 'schema-create' from ns where has_schema_privilege(oid, 'create')
  union select 'table-privilege' from rel
    where nspname <> 'net' and case when relkind = 'S' then false else
      (usage and (has_table_privilege(oid, 'select,insert,update,delete,truncate,references,trigger')
        or has_any_column_privilege(oid, 'select,insert,update,references')))
      -- MAINTAIN (17+) needs no schema USAGE: VACUUM and ANALYZE of the whole database reach it
      or case when current_setting('server_version_num')::int >= 170000
        then has_table_privilege(oid, 'maintain') else false end end
  union select 'sequence-privilege' from rel
    where usage and nspname <> 'net'
      and case when relkind = 'S' then has_sequence_privilege(oid, 'usage,select,update') else false end
  union select 'security-definer-function' from pg_proc p join ns on ns.oid = p.pronamespace
    where ns.usage and p.prosecdef and has_function_privilege(p.oid, 'execute')
      and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
  -- USAGE on a wrapper allows creating servers that use it
  union select 'foreign-data-wrapper' from pg_foreign_data_wrapper where has_foreign_data_wrapper_privilege(oid, 'usage')
  union select 'foreign-server' from pg_foreign_server where has_server_privilege(oid, 'usage')
  union select 'large-object-access' from pg_largeobject_metadata l, aclexplode(l.lomacl) a
    where a.grantee = 0
  -- pg_net: any one of these is enough, whether or not the others are present
  union select 'pg-net-schema' from ns where nspname = 'net' and usage
  union select 'pg-net-table' from rel
    where nspname = 'net' and case when relkind = 'S' then false else
      has_table_privilege(oid, 'select,insert,update,delete,truncate,references,trigger')
      or has_any_column_privilege(oid, 'select,insert,update,references')
      or case when current_setting('server_version_num')::int >= 170000
        then has_table_privilege(oid, 'maintain') else false end end
  union select 'pg-net-sequence' from rel
    where nspname = 'net'
      and case when relkind = 'S' then has_sequence_privilege(oid, 'usage,select,update') else false end
  union select 'pg-net-function' from pg_proc p join ns on ns.oid = p.pronamespace
    where ns.nspname = 'net' and has_function_privilege(p.oid, 'execute')
)
select code from bad union all select 'ok' where not exists (select 1 from bad) order by 1;
SQL
}

# --- exporter: one long-lived session ------------------------------------------
# ask <sql>: run in the exporter session, result lines in $REPLY_TEXT
ask() {
  local line
  REPLY_TEXT=""
  printf '%s\n\\echo __END__\n' "$1" >&"${EXP_IN}" || return 1
  while IFS= read -r -t 60 line <&"${EXP_OUT}"; do
    [ "$line" = "__END__" ] && return 0
    REPLY_TEXT+="${REPLY_TEXT:+$'\n'}$line"
  done
  return 1
}
open_exporter() {
  coproc EXPC { exec psql -X -q -tA -v ON_ERROR_STOP=1 2>"$TMP/exporter.err"; }
  EXP_PID=$EXPC_PID
  exec {EXP_OUT}<&"${EXPC[0]}" {EXP_IN}>&"${EXPC[1]}"
  ask "begin isolation level repeatable read read only;
       set local statement_timeout = '60s';
       set local idle_in_transaction_session_timeout = '180s';" || return 1
  ask "select pg_export_snapshot();" || return 1
  SNAP="$REPLY_TEXT"
  [[ "$SNAP" =~ ^[0-9A-Fa-f-]+$ ]]
}
close_exporter() {
  printf '\\q\n' >&"${EXP_IN}" || true # end-of-input alone never arrives: bash keeps its own copy of the pipe
  exec {EXP_IN}>&- {EXP_OUT}<&-
  [ -n "$EXP_PID" ] && wait "$EXP_PID" 2>/dev/null
  EXP_PID=""
}

import_sql() {
  cat <<SQL
begin isolation level repeatable read read only;
set transaction snapshot '$SNAP';
set local statement_timeout = '60s';
select pg_current_snapshot()::text || '|' || pg_backend_pid();
commit;
SQL
}

for t in psql pg_dump timeout; do command -v "$t" >/dev/null || fail tools missing; done
# A Unix socket or a host list would sidestep certificate and host name checks.
[ -n "${PGHOST:-}" ] && [ -n "${PGPASSWORD:-}" ] && [ -n "${PGUSER:-}" ] || fail configuration missing
case "$PGHOST" in /* | @* | *,*) fail configuration invalid-host ;; esac
[ -n "${PGSSLROOTCERT:-}" ] || fail configuration missing-ca
[ -f "$PGSSLROOTCERT" ] && [ -s "$PGSSLROOTCERT" ] || fail configuration invalid-ca
for n in "$HEARTBEAT" "$CALL_TIMEOUT" "$RELEASE_WAIT"; do
  [[ "$n" =~ ^[1-9][0-9]{0,3}$ ]] || fail configuration invalid
done
[[ "$HOLD" =~ ^(0|[1-9][0-9]{0,3})$ ]] || fail configuration invalid

q connect.err <<<'select pg_is_in_recovery();' >"$TMP/out" || fail connect "$(category "$TMP/connect.err")"
recovery="$(<"$TMP/out")"
[ "$recovery" = "f" ] || fail connect replica
pass connect

# Before any snapshot or transaction ID: an unacceptable role goes no further.
q role.err <<<"$(role_check_sql)" >"$TMP/out" || fail role-check "$(category "$TMP/role.err")"
verdict="$(<"$TMP/out")"
if [ "$verdict" != ok ]; then
  [[ "$verdict" =~ ^[a-z-]+($'\n'[a-z-]+)*$ ]] || fail role-check unexpected
  while IFS= read -r code; do say "FAIL role-check category=$code"; done <<<"$verdict"
  say "RESULT FAIL"
  exit 1
fi
pass role-check

open_exporter || fail export "$(category "$TMP/exporter.err")"
ask "select current_setting('transaction_isolation') || '|' || current_setting('transaction_read_only');" || fail export "$(category "$TMP/exporter.err")"
[ "$REPLY_TEXT" = "repeatable read|on" ] || fail export wrong-transaction-mode
ask "select pg_current_snapshot()::text || '|' || pg_backend_pid() || '|' || transaction_timestamp();" || fail export "$(category "$TMP/exporter.err")"
IFS='|' read -r EXP_SNAPSHOT EXP_BACKEND EXP_STARTED <<<"$REPLY_TEXT"
pass export-snapshot

# Move the database on, so a session that did NOT import must see something else.
q advance.err <<<'select pg_current_xact_id();' >/dev/null || fail control "$(category "$TMP/advance.err")"
q control.err <<<'select pg_current_snapshot()::text;' >"$TMP/out" || fail control "$(category "$TMP/control.err")"
control="$(<"$TMP/out")"
[ "$control" != "$EXP_SNAPSHOT" ] || fail control inconclusive
pass control-differs-without-import

q a.err <<<"$(import_sql)" >"$TMP/out" || fail import-inventory-connection "$(category "$TMP/a.err")"
a="$(<"$TMP/out")"
[ "${a%|*}" = "$EXP_SNAPSHOT" ] || fail import-inventory-connection snapshot-mismatch
[ "${a##*|}" != "$EXP_BACKEND" ] || fail import-inventory-connection same-backend
pass import-inventory-connection

dump_with_snapshot dump.err \
  || fail import-pg_dump-connection "$(category "$TMP/dump.err")"
pass import-pg_dump-connection

# The exporter must still be in the same transaction after both consumers ended.
ask "select pg_current_snapshot()::text || '|' || pg_backend_pid() || '|' || transaction_timestamp();" || fail exporter-held exporter-lost
[ "$REPLY_TEXT" = "$EXP_SNAPSHOT|$EXP_BACKEND|$EXP_STARTED" ] || fail exporter-held transaction-changed
pass exporter-held

# Hold the snapshot as long as a slow backup might, keeping the exporter active.
deadline=$((SECONDS + HOLD))
while [ "$SECONDS" -lt "$deadline" ]; do
  left=$((deadline - SECONDS))
  # Waited for in the background so that a cancellation is handled immediately.
  sleep $((left < HEARTBEAT ? left : HEARTBEAT)) &
  SLEEP_PID=$!
  wait "$SLEEP_PID"
  SLEEP_PID=""
  ask "select 1;" && [ "$REPLY_TEXT" = 1 ] || fail hold exporter-lost
done
ask "select pg_current_snapshot()::text || '|' || pg_backend_pid() || '|' || transaction_timestamp();" || fail hold exporter-lost
[ "$REPLY_TEXT" = "$EXP_SNAPSHOT|$EXP_BACKEND|$EXP_STARTED" ] || fail hold transaction-changed
pass hold

# After the hold, a new separate connection must still be able to import it.
q h.err <<<"$(import_sql)" >"$TMP/out" || fail usable-after-hold "$(category "$TMP/h.err")"
h="$(<"$TMP/out")"
[ "${h%|*}" = "$EXP_SNAPSHOT" ] || fail usable-after-hold snapshot-mismatch
[ "${h##*|}" != "$EXP_BACKEND" ] || fail usable-after-hold same-backend
pass usable-after-hold

# Early end 1: the exporter rolls back. Its id must stop working for both consumers.
ask "rollback;" || fail early-end-rollback exporter-lost
if q r.err <<<"$(import_sql)" >/dev/null; then fail early-end-rollback still-importable; fi
[ "$(category "$TMP/r.err")" = snapshot-invalid ] || fail early-end-rollback "$(category "$TMP/r.err")"
if dump_with_snapshot rd.err; then fail early-end-rollback still-importable; fi
[ "$(category "$TMP/rd.err")" = snapshot-invalid ] || fail early-end-rollback "$(category "$TMP/rd.err")"
close_exporter
pass early-end-rollback

# Early end 2: the exporter connection dies without saying goodbye.
open_exporter || fail early-end-disconnect "$(category "$TMP/exporter.err")"
kill -9 "$EXP_PID"
close_exporter
released=""
for _ in $(seq 1 "$RELEASE_WAIT"); do
  if ! q k.err <<<"$(import_sql)" >/dev/null; then released=1; break; fi
  sleep 1
done
[ -n "$released" ] || fail early-end-disconnect still-importable
[ "$(category "$TMP/k.err")" = snapshot-invalid ] || fail early-end-disconnect "$(category "$TMP/k.err")"
pass early-end-disconnect

say "RESULT PASS"

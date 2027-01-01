// Behaviour tests for the read-only snapshot preflight, against a throwaway local cluster.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SCRIPT = join(ROOT, "scripts/snapshot-preflight.sh");
const PG_ROOT = "/usr/lib/postgresql";
// PREFLIGHT_PG_MAJOR pins the server version; without it the newest installed one is used.
const MAJOR = process.env.PREFLIGHT_PG_MAJOR;
const BIN = existsSync(PG_ROOT)
  ? readdirSync(PG_ROOT).filter((v) => !MAJOR || v === MAJOR).sort((a, b) => Number(b) - Number(a)).map((v) => join(PG_ROOT, v, "bin")).find((d) => existsSync(join(d, "initdb")))
  : undefined;
const runnable = !!BIN && process.getuid?.() !== 0;
// A pinned version that cannot run is an error, never a skip.
if (MAJOR && !runnable) throw new Error(`PostgreSQL ${MAJOR} server binaries and a non-root user are required`);
// Never skip silently on CI.
if (!runnable && process.env.GITHUB_ACTIONS) throw new Error("snapshot preflight tests need PostgreSQL server binaries and a non-root user");

const PASSWORD = "CANARY-password-9f3c";
const PORT = 20000 + (process.pid % 20000);
const PLAIN_PORT = PORT + 1; // a second server with TLS switched off

describe("snapshot preflight workflow", () => {
  const wf = readFileSync(join(ROOT, ".github/workflows/snapshot-preflight.yml"), "utf8");
  test("manual only, main only, protected environment, read-only token", () => {
    expect(wf).toContain("workflow_dispatch:");
    expect(wf).not.toMatch(/^\s*(schedule|push|pull_request|pull_request_target|workflow_run|workflow_call):/m);
    expect(wf).toContain("github.ref == 'refs/heads/main'");
    expect(wf).toContain("environment: production-backup");
    expect(wf).toContain("contents: read");
    expect(wf).not.toContain("SERVICE_ROLE");
    expect(wf).not.toContain("upload-artifact");
    expect(wf).toContain('PGPORT: "5432"');
    expect(wf).toContain("pooler\\.supabase\\.com$");
  });
  test("credentials come only from masked secrets; host matches the backup; TLS cannot be weakened", () => {
    expect(wf).toContain("PGHOST: ${{ vars.SUPABASE_DB_HOST }}");
    expect(wf).not.toContain("secrets.SUPABASE_DB_HOST");
    expect(wf).toContain("PGUSER: ${{ secrets.SUPABASE_PREFLIGHT_DB_USER }}");
    expect(wf).toContain("PGPASSWORD: ${{ secrets.SUPABASE_PREFLIGHT_DB_PASSWORD }}");
    // No administrator secret, and no expression that could fall back to one.
    expect(wf).not.toMatch(/secrets\.SUPABASE_DB_(USER|PASSWORD)|SUPABASE_DB_URL|toJSON|secrets\[/);
    expect(wf.match(/\$\{\{[^}]*\|\|[^}]*\}\}/)).toBeNull();
    expect(wf).not.toMatch(/vars\.SUPABASE_DB_USER/);
    expect(readFileSync(join(ROOT, ".github/workflows/backup.yml"), "utf8")).toContain("vars.SUPABASE_DB_HOST");
    expect(wf).not.toMatch(/PGSSLMODE|sslmode/);
    expect(readFileSync(SCRIPT, "utf8").match(/PGSSLMODE=\S+/g)).toEqual(["PGSSLMODE=verify-full"]);
  });
  test("production keeps the five-minute default hold", () => {
    expect(wf).not.toMatch(/PREFLIGHT_(HOLD|HEARTBEAT|CALL|RELEASE)/);
    const script = readFileSync(SCRIPT, "utf8");
    expect(script).toContain('HOLD="${PREFLIGHT_HOLD_SECONDS:-300}"');
    expect(script).toContain('HEARTBEAT="${PREFLIGHT_HEARTBEAT_SECONDS:-30}"');
  });
});

// Run the workflow's own shell block, with the database script replaced by a marker.
describe("snapshot preflight configuration guard", () => {
  const wf = readFileSync(join(ROOT, ".github/workflows/snapshot-preflight.yml"), "utf8");
  const block = wf.slice(wf.lastIndexOf("        run: |\n") + 15).replace(/^ {10}/gm, "");
  let dir = "";
  let ca = "";
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "pf-wf-"));
    mkdirSync(join(dir, "scripts"));
    writeFileSync(join(dir, "scripts/snapshot-preflight.sh"), 'echo "REACHED $(test -s "$PGSSLROOTCERT" && echo with-ca)"\n[ "${PREFLIGHT_DELETE_CA_FILE:-}" = 1 ] && rm -f "$PGSSLROOTCERT"\n');
    spawnSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=test", "-keyout", join(dir, "k"), "-out", join(dir, "c")]);
    ca = readFileSync(join(dir, "c"), "utf8");
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  const good = () => ({
    PGHOST: "aws-0-test-1.pooler.supabase.com",
    PGUSER: "mg_preflight.abcdefghijklmnopqrst",
    PGPASSWORD: "CANARY-pw",
    DB_CA_CERT: ca,
    PROJECT_REF: "abcdefghijklmnopqrst",
  });
  const run = (env: Record<string, string>) => {
    const r = spawnSync("bash", ["-e", "-c", block], { cwd: dir, encoding: "utf8", env: { PATH: process.env.PATH, RUNNER_TEMP: dir, ...env } });
    expect(r.stdout + r.stderr).not.toContain("CANARY");
    expect(existsSync(join(dir, "supabase-ca.crt"))).toBe(false);
    return { code: r.status, out: r.stdout };
  };
  test("a complete configuration reaches the script with the CA file", () => {
    expect(run(good()).out).toContain("REACHED with-ca");
  });
  // Fill the step's env block the way GitHub would, from a given set of secrets.
  const variables = () => ({ SUPABASE_DB_HOST: "aws-0-test-1.pooler.supabase.com", SUPABASE_PROJECT_REF: "abcdefghijklmnopqrst", SUPABASE_DB_CA_CERT: ca }) as Record<string, string>;
  const fromSecrets = (secrets: Record<string, string>) =>
    Object.fromEntries(
      [...wf.matchAll(/^ {10}(\w+): \$\{\{ (secrets|vars)\.(\w+) \}\}$/gm)].map(([, key, kind, name]) => [
        key,
        kind === "vars" ? (variables()[name] ?? "") : (secrets[name] ?? ""),
      ]),
    );
  const admin = {
    SUPABASE_DB_USER: "postgres.abcdefghijklmnopqrst",
    SUPABASE_DB_PASSWORD: "CANARY-admin",
  };
  const dedicated = {
    SUPABASE_PREFLIGHT_DB_USER: "mg_preflight.abcdefghijklmnopqrst",
    SUPABASE_PREFLIGHT_DB_PASSWORD: "CANARY-dedicated",
  };
  test("both dedicated credentials present: proceeds", () => {
    expect(run(fromSecrets({ ...admin, ...dedicated })).out).toContain("REACHED");
  });
  test.each(Object.keys(dedicated))("without %s it fails closed even though admin secrets exist", (name) => {
    const r = run(fromSecrets({ ...admin, ...dedicated, [name]: "" }));
    expect(r.out).toBe("FAIL configuration category=missing\nRESULT FAIL\n");
    expect(r.code).toBe(1);
  });

  test.each([
    [{ PGHOST: "" }, "missing"],
    [{ PGUSER: "" }, "missing"],
    [{ PGPASSWORD: "" }, "missing"],
    [{ PGHOST: "db.abcdefghijklmnopqrst.supabase.co" }, "not-session-pooler"],
    [{ PGHOST: "evil.example,aws-0.pooler.supabase.com" }, "not-session-pooler"],
    [{ PGHOST: "aws-0.pooler.supabase.com.evil.example" }, "not-session-pooler"],
    [{ PGUSER: "postgres" }, "unexpected-user"],
    [{ PGUSER: "postgres.abcdefghijklmnopqrst" }, "unexpected-user"],
    [{ PGUSER: "mg_preflight" }, "unexpected-user"],
    [{ PGUSER: "mg_preflight_admin.abcdefghijklmnopqrst" }, "unexpected-user"],
    [{ PROJECT_REF: "" }, "missing"],
    [{ PROJECT_REF: "zzzzzzzzzzzzzzzzzzzz" }, "project-mismatch"],
    [{ PGUSER: "mg_preflight.zzzzzzzzzzzzzzzzzzzz" }, "project-mismatch"],
    [{ DB_CA_CERT: "" }, "missing-ca"],
    [{ DB_CA_CERT: "not a certificate" }, "invalid-ca"],
  ])("refuses %o", (change, category) => {
    const r = run({ ...good(), ...change });
    expect(r.out).toBe(`FAIL configuration category=${category}\nRESULT FAIL\n`);
    expect(r.code).toBe(1);
  });
});

describe("snapshot preflight PostgreSQL 17 workflow", () => {
  const wf = readFileSync(join(ROOT, ".github/workflows/snapshot-preflight-tests.yml"), "utf8");
  test("pins and installs 17, runs the whole suite, uses no secrets", () => {
    expect(wf).toContain('PREFLIGHT_PG_MAJOR: "17"');
    expect(wf).toContain("postgresql-17 postgresql-client-17");
    expect(wf).toContain("bun test --timeout 60000 tests/snapshot-preflight.test.ts");
    expect(wf).not.toMatch(/secrets\.|environment:|\s-t |--test-name-pattern/);
    expect(wf).toContain("production deployment depends on ci.yml");
  });
});

describe("snapshot preflight supply chain", () => {
  test.each(["snapshot-preflight.yml", "snapshot-preflight-tests.yml"])("%s pins actions, checks the PostgreSQL major and is read-only", (file) => {
    const wf = readFileSync(join(ROOT, ".github/workflows", file), "utf8");
    const uses = [...wf.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
    expect(uses.length).toBeGreaterThan(0);
    for (const u of uses) expect(u).toMatch(/@[0-9a-f]{40}$/);
    expect(wf).toContain("grep -qE ' 17\\.'");
    expect(wf).toContain("permissions:\n  contents: read\n");
    expect(wf).not.toMatch(/:\s*write\b/);
  });
});

// Run the script's own error classifier on a given message.
describe("snapshot preflight error categories", () => {
  const script = readFileSync(SCRIPT, "utf8");
  const fn = script.slice(script.indexOf("category() {"), script.indexOf("# Run a client with a time limit"));
  const classify = (message: string) => {
    const d = mkdtempSync(join(tmpdir(), "pf-cat-"));
    writeFileSync(join(d, "err"), message + "\n");
    const r = spawnSync("bash", ["-c", `${fn}\ncategory "$1"`, "bash", join(d, "err")], { encoding: "utf8" });
    rmSync(d, { recursive: true, force: true });
    return r.stdout.trim();
  };
  test.each([
    'ERROR:  invalid snapshot identifier: "00000002-00000002-1"',
    'ERROR:  snapshot "00000002-00000002-1" does not exist',
    'pg_dump: error: query failed: ERROR:  snapshot "00000002-00000002-1" does not exist',
  ])("recognises %s", (m) => expect(classify(m)).toBe("snapshot-invalid"));
  test.each([
    'ERROR:  relation "snapshot" does not exist',
    'ERROR:  role "snapshot" does not exist',
    'ERROR:  replication slot "snapshot" does not exist',
    "ERROR:  something else went wrong",
    "",
  ])("does not treat %s as an invalid snapshot", (m) => expect(classify(m)).toBe("unexpected"));
});

describe.skipIf(!runnable)("snapshot preflight script", () => {
  let dir = "";
  const tool = (name: string) => join(BIN!, name);

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "pf-"));
    writeFileSync(join(dir, "pw"), PASSWORD);
    const init = spawnSync(tool("initdb"), ["-D", join(dir, "data"), "-U", "postgres", "--auth=scram-sha-256", `--pwfile=${join(dir, "pw")}`]);
    expect(init.status).toBe(0);
    // A test CA and a server certificate valid for "localhost" only (not 127.0.0.1).
    const ssl = (args: string[]) => expect(spawnSync("openssl", args, { cwd: dir }).status).toBe(0);
    for (const ca of ["ca", "other-ca"]) {
      ssl(["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", `/CN=${ca}`, "-keyout", `${ca}.key`, "-out", `${ca}.crt`]);
    }
    ssl(["req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=localhost", "-keyout", "server.key", "-out", "server.csr"]);
    writeFileSync(join(dir, "san"), "subjectAltName=DNS:localhost\n");
    ssl(["x509", "-req", "-in", "server.csr", "-CA", "ca.crt", "-CAkey", "ca.key", "-CAcreateserial", "-days", "2", "-extfile", "san", "-out", "server.crt"]);
    chmodSync(join(dir, "server.key"), 0o600);
    const serve = (data: string, port: number, extra: string) => {
      const start = spawnSync(tool("pg_ctl"), ["-D", data, "-o", `-p ${port} -k ${dir} -c listen_addresses=127.0.0.1 -c log_statement=all -c log_line_prefix='<%u|%a> ' ${extra}`, "-l", `${data}.log`, "-w", "start"]);
      expect(start.status).toBe(0);
    };
    serve(join(dir, "data"), PORT, `-c ssl=on -c ssl_cert_file=${dir}/server.crt -c ssl_key_file=${dir}/server.key`);
    // Something to lock in public, and the login role exactly as proposed: no grants.
    admin(`create table public.app(id int); alter table public.app enable row level security;
           create view public.app_view as select 1 as x; create sequence public.app_seq;
           create role mg_preflight login noinherit connection limit 5 password '${PASSWORD}';
           alter role mg_preflight set default_transaction_read_only = on;
           do $$ begin execute format('alter role mg_preflight valid until %L', now() + interval '1 hour'); end $$;
           revoke temporary on database postgres from public`);
    expect(spawnSync(tool("initdb"), ["-D", join(dir, "plain"), "-U", "postgres", "--auth=scram-sha-256", `--pwfile=${join(dir, "pw")}`]).status).toBe(0);
    serve(join(dir, "plain"), PLAIN_PORT, "-c ssl=off");
  });
  afterAll(() => {
    for (const data of ["data", "plain"]) spawnSync(tool("pg_ctl"), ["-D", join(dir, data), "-m", "immediate", "stop"]);
    rmSync(dir, { recursive: true, force: true });
  });

  /** Run SQL as the test cluster's superuser. */
  function admin(sql: string): string {
    const r = spawnSync(tool("psql"), ["-X", "-q", "-tA", "-v", "ON_ERROR_STOP=1", "-h", dir, "-p", String(PORT), "-U", "postgres", "-d", "postgres", "-c", sql], { encoding: "utf8", env: { PGPASSWORD: PASSWORD } });
    expect(r.status).toBe(0);
    return r.stdout.trim();
  }

  /** The role check must refuse with exactly these categories, before any snapshot work. */
  function refused(setup: string, undo: string, codes: string[]) {
    admin(setup);
    try {
      const r = run();
      expect(r.out).toBe(["PASS connect", ...codes.map((c) => `FAIL role-check category=${c}`), "RESULT FAIL", ""].join("\n"));
      expect(r.code).toBe(1);
    } finally {
      admin(undo);
    }
  }

  /** Put a wrapper for one client tool first on PATH. */
  function stub(name: "psql" | "pg_dump", body: string): string {
    const d = mkdtempSync(join(dir, "stub-"));
    writeFileSync(join(d, name), `#!/usr/bin/env bash\nREAL=${tool(name)}\n${body}\n`);
    chmodSync(join(d, name), 0o755);
    return d;
  }
  function environment(env: Record<string, string> = {}, first?: string): Record<string, string> {
    return {
      PATH: [first, BIN, process.env.PATH].filter(Boolean).join(":"),
      PGHOST: "localhost", PGPORT: String(PORT), PGUSER: "mg_preflight", PGPASSWORD: PASSWORD, PGDATABASE: "postgres",
      PGSSLROOTCERT: join(dir, "ca.crt"),
      GITHUB_STEP_SUMMARY: join(dir, "summary.md"), PREFLIGHT_RELEASE_WAIT: "5", PREFLIGHT_HOLD_SECONDS: "2", PREFLIGHT_HEARTBEAT_SECONDS: "1", TMPDIR: dir,
      ...env,
    };
  }
  function run(env: Record<string, string> = {}, first?: string) {
    const summary = join(dir, "summary.md");
    writeFileSync(summary, "");
    const r = spawnSync("bash", [SCRIPT], { encoding: "utf8", timeout: 60_000, env: environment(env, first) });
    const all = r.stdout + r.stderr + readFileSync(summary, "utf8");
    // Only fixed lines may ever reach the log or the run summary.
    for (const line of all.split("\n").filter(Boolean)) {
      expect(line).toMatch(/^(- )?(PASS [\w-]+|FAIL [\w-]+ category=[\w-]+|RESULT (PASS|FAIL))$/);
    }
    expect(all).not.toContain("CANARY");
    expect(all).not.toContain("127.0.0.1");
    expect(all).not.toContain("localhost");
    return { code: r.status, out: r.stdout };
  }

  test.skipIf(!MAJOR)("the server is the pinned major version", () => {
    expect(admin("select current_setting('server_version_num')::int / 10000")).toBe(MAJOR!);
  });
  test("succeeds when the snapshot can be shared", () => {
    const r = run();
    expect(r.out.match(/^PASS /gm)?.length).toBe(11);
    expect(r.out).toContain("RESULT PASS");
    expect(r.code).toBe(0);
  });
  test("the role that passed has no grants, attributes or memberships", () => {
    expect(admin(`select rolsuper or rolcreaterole or rolcreatedb or rolbypassrls or rolreplication from pg_roles where rolname = 'mg_preflight'`)).toBe("f");
    expect(admin(`select count(*) from pg_auth_members where member = 'mg_preflight'::regrole`)).toBe("0");
    expect(admin(`select has_table_privilege('mg_preflight', 'public.app', 'select')`)).toBe("f");
  });
  const R = "mg_preflight";
  test.each([
    ["createrole", `alter role ${R} createrole`, `alter role ${R} nocreaterole`, "role-attribute"],
    ["createdb", `alter role ${R} createdb`, `alter role ${R} nocreatedb`, "role-attribute"],
    ["replication", `alter role ${R} replication`, `alter role ${R} noreplication`, "role-attribute"],
    ["bypassrls", `alter role ${R} bypassrls`, `alter role ${R} nobypassrls`, "role-attribute"],
    ["inherit", `alter role ${R} inherit`, `alter role ${R} noinherit`, "role-attribute"],
    ["no connection limit", `alter role ${R} connection limit -1`, `alter role ${R} connection limit 5`, "connection-limit"],
    ["no expiry", `alter role ${R} valid until 'infinity'`, `do $$ begin execute format('alter role ${R} valid until %L', now() + interval '1 hour'); end $$`, "expiry"],
    ["membership", `grant pg_monitor to ${R}`, `revoke pg_monitor from ${R}`, "membership"],
    ["database create", `grant create on database postgres to public`, `revoke create on database postgres from public`, "database-create"],
    ["PUBLIC temporary", `grant temporary on database postgres to public`, `revoke temporary on database postgres from public`, "temporary-tables"],
    ["PUBLIC schema create", `grant create on schema public to public`, `revoke create on schema public from public`, "schema-create"],
    ["PUBLIC table read", `grant select on public.app to public`, `revoke select on public.app from public`, "table-privilege"],
    ["PUBLIC column read", `grant select (id) on public.app to public`, `revoke select (id) on public.app from public`, "table-privilege"],
    ["PUBLIC sequence", `grant usage on sequence public.app_seq to public`, `revoke usage on sequence public.app_seq from public`, "sequence-privilege"],
    ["SECURITY DEFINER function", `create function public.sd() returns int language sql security definer as 'select 1'`, `drop function public.sd()`, "security-definer-function"],
    ["foreign server", `create foreign data wrapper w; create server s foreign data wrapper w; grant usage on foreign server s to public`, `drop foreign data wrapper w cascade`, "foreign-server"],
    ["PUBLIC large object", `select lo_create(4242); grant select on large object 4242 to public`, `select lo_unlink(4242)`, "large-object-access"],
  ])("refuses: %s", (_name, setup, undo, code) => refused(setup, undo, [code]));

  test("connection limit 1 is refused before any snapshot; 2 is enough", () => {
    refused(`alter role ${R} connection limit 1`, `alter role ${R} connection limit 5`, ["connection-limit"]);
    admin(`alter role ${R} connection limit 2`);
    try {
      expect(run().out).toContain("RESULT PASS");
    } finally {
      admin(`alter role ${R} connection limit 5`);
    }
  });

  test("refuses a superuser", () => {
    admin(`alter role ${R} superuser`);
    try {
      expect(run().out).toStartWith("PASS connect\nFAIL role-check ");
      expect(run().out).toContain("category=role-attribute");
    } finally {
      admin(`alter role ${R} nosuperuser`);
    }
  });

  test("refuses PUBLIC USAGE on the postgres_fdw wrapper, which would let the role create servers", () => {
    const asRole = (sql: string) =>
      spawnSync(tool("psql"), ["-X", "-q", "-tA", "-v", "ON_ERROR_STOP=1", "-h", "localhost", "-p", String(PORT), "-U", R, "-d", "postgres", "-c", "set default_transaction_read_only = off", "-c", sql], { encoding: "utf8", env: { PGPASSWORD: PASSWORD } });
    const create = "begin; create server probe foreign data wrapper postgres_fdw; rollback";
    admin("create extension postgres_fdw");
    try {
      expect(asRole(create).status).not.toBe(0);
      admin("grant usage on foreign data wrapper postgres_fdw to public");
      expect(asRole(create).status).toBe(0); // the capability is real
      expect(refusals()).toEqual(["foreign-data-wrapper"]);
      expect(report("01-inventory.sql")).toEqual(["foreign-data-wrapper|postgres_fdw", "inventory-complete"]);
    } finally {
      admin("drop extension postgres_fdw cascade");
    }
  });

  test("refuses a direct grant even where it gives no reachable data", () => {
    refused(`create schema hidden; create table hidden.t(); grant select on hidden.t to ${R}`, `drop schema hidden cascade`, ["direct-grant-or-ownership"]);
  });

  // Stand-ins shaped like pg_net: the schema, two tables, a sequence and a function.
  const NET = `create schema net; create table net.http_request_queue(id int); create table net._http_response(id int);
    create sequence net.q_seq; create function net.http_get(url text) returns int language sql as 'select 1';
    revoke execute on function net.http_get(text) from public;`;
  const sqlFile = (file: string) => join(ROOT, "docs/snapshot-preflight", file);
  function report(file: string, ...args: string[]): string[] {
    const r = spawnSync(tool("psql"), ["-X", "-q", "-tA", "-h", dir, "-p", String(PORT), "-U", "postgres", "-d", "postgres", ...args, "-f", sqlFile(file)], { encoding: "utf8", env: { PGPASSWORD: PASSWORD } });
    expect(r.stderr).toBe("");
    expect(r.status).toBe(0);
    return r.stdout.trim().split("\n").filter((l) => l && !l.startsWith("postgres-direct"));
  }
  const categories = (lines: string[]) => [...new Set(lines.filter((l) => l.includes("|")).map((l) => l.split("|")[0]))].sort();
  const refusals = () => [...run().out.matchAll(/FAIL role-check category=([\w-]+)/g)].map((m) => m[1]).sort();

  test("a clean role: the script passes and both templates report nothing", () => {
    expect(report("01-inventory.sql")).toEqual(["inventory-complete"]);
    expect(report("01-inventory.sql", "-v", "subject=mg_preflight")).toEqual(["inventory-complete"]);
    expect(report("02a-verify-role.sql")).toEqual(["verification-complete|"]);
  });

  // PUBLIC-held conditions: the pre-creation inventory must name the same category as the script.
  const PUBLIC_CASES: [string, string, string, string][] = [
    ["database-create", "grant create on database postgres to public", "revoke create on database postgres from public", "postgres"],
    ["temporary-tables", "create database other", "drop database other", "other"],
    ["schema-create", "grant create on schema public to public", "revoke create on schema public from public", "public"],
    ["table-privilege", "grant select on public.app to public", "revoke select on public.app from public", "public.app"],
    ["table-privilege", "grant select (id) on public.app to public", "revoke select (id) on public.app from public", "public.app"],
    ["sequence-privilege", "grant usage on sequence public.app_seq to public", "revoke usage on sequence public.app_seq from public", "public.app_seq"],
    ["security-definer-function", "create function public.sd() returns int language sql security definer as 'select 1'", "drop function public.sd()", "public.sd()"],
    ["foreign-server", "create foreign data wrapper w; create server s foreign data wrapper w; grant usage on foreign server s to public", "drop foreign data wrapper w cascade", "s"],
    ["large-object-access", "select lo_create(4243); grant select on large object 4243 to public", "select lo_unlink(4243)", "4243"],
    ["system-object-privilege", "grant execute on function pg_read_file(text) to public", "revoke execute on function pg_read_file(text) from public", "pg_read_file(text)"],
    ["system-object-privilege", "grant select (rolpassword) on pg_authid to public", "revoke select (rolpassword) on pg_authid from public", "pg_authid.rolpassword"],
    ["system-object-privilege", "grant select on pg_authid to public", "revoke select on pg_authid from public", "pg_authid"],
    ["parameter-privilege", "grant set on parameter session_replication_role to public", "revoke set on parameter session_replication_role from public", "session_replication_role"],
  ];
  PUBLIC_CASES.push(
    ["tablespace-create", "grant create on tablespace pg_default to public", "revoke create on tablespace pg_default from public", "pg_default"],
    ["unsafe-setting", "alter database postgres set lo_compat_privileges = on", "alter database postgres reset lo_compat_privileges", "lo_compat_privileges"],
    ["unsafe-setting", "alter database postgres set session_replication_role = replica", "alter database postgres reset session_replication_role", "session_replication_role"],
  );
  test.each(PUBLIC_CASES)("script and inventory agree on %s: %s", (category, setup, undo, object) => {
    admin(setup);
    try {
      expect(refusals()).toEqual([category]);
      expect(report("01-inventory.sql")).toEqual([`${category}|${object}`, "inventory-complete"]);
    } finally {
      admin(undo);
    }
  });

  // MAINTAIN (PostgreSQL 17) works without schema USAGE, e.g. a database-wide VACUUM.
  test.each([
    ["a table in a usable schema", "", "public.app", "table-privilege"],
    ["a table in a schema without USAGE", "create schema hidden; create table hidden.t();", "hidden.t", "table-privilege"],
    ["a pg_net table without USAGE", "create schema net; create table net.t();", "net.t", "pg-net-table"],
  ])("refuses PUBLIC MAINTAIN on %s", (_name, setup, table, category) => {
    const grant = `${setup} grant maintain on ${table} to public`;
    if (Number(admin("select current_setting('server_version_num')::int")) < 170000) {
      expect(() => admin(grant)).toThrow(); // MAINTAIN cannot be granted before 17; the setup rolls back with it
      return;
    }
    admin(grant);
    try {
      // Only MAINTAIN is granted, and the two extra schemas give PUBLIC no USAGE.
      expect(admin(`select has_table_privilege('public', '${table}', 'select,insert,update,delete')`)).toBe("f");
      if (table !== "public.app") expect(admin(`select has_schema_privilege('public', '${table.split(".")[0]}', 'usage')`)).toBe("f");
      expect(refusals()).toEqual([category]);
      expect(report("01-inventory.sql")).toEqual([`${category}|${table}`, "inventory-complete"]);
    } finally {
      admin(setup ? `drop schema ${table.split(".")[0]} cascade` : `revoke maintain on ${table} from public`);
    }
  });

  test.each([
    ["role-attribute", "alter role mg_preflight createdb", "alter role mg_preflight nocreatedb"],
    ["connection-limit", "alter role mg_preflight connection limit -1", "alter role mg_preflight connection limit 5"],
    ["expiry", "alter role mg_preflight valid until 'infinity'", "do $$ begin execute format('alter role mg_preflight valid until %L', now() + interval '1 hour'); end $$"],
    ["membership", "grant pg_monitor to mg_preflight", "revoke pg_monitor from mg_preflight"],
    ["direct-grant-or-ownership", "grant select on public.app to mg_preflight", "revoke select on public.app from mg_preflight"],
    ["direct-grant-or-ownership", "create database other owner mg_preflight", "drop database other"],
  ])("script and post-creation check agree on %s: %s", (category, setup, undo) => {
    admin(setup);
    try {
      expect(refusals()).toContain(category);
      expect(categories(report("02a-verify-role.sql"))).toEqual([category]);
    } finally {
      admin(undo);
    }
  });

  test.each([
    ["session_replication_role = replica", ["role-setting", "unsafe-setting"]],
    ["lo_compat_privileges = on", ["role-setting", "unsafe-setting"]],
    ["default_transaction_read_only = off", ["role-setting"]],
    ["search_path = public", ["role-setting"]],
  ])("refuses a per-role setting: %s", (setting, expected) => {
    const name = setting.split(" ")[0];
    admin(`alter role mg_preflight set ${setting}`);
    try {
      expect(refusals()).toEqual(expected);
      expect(categories(report("02a-verify-role.sql"))).toEqual(["role-setting"]);
      if (expected.includes("unsafe-setting")) expect(categories(report("01-inventory.sql", "-v", "subject=mg_preflight"))).toEqual(["unsafe-setting"]);
    } finally {
      admin(`alter role mg_preflight reset ${name}; alter role mg_preflight set default_transaction_read_only = on`);
    }
  });

  test("an unrelated database setting is not refused", () => {
    admin("alter database postgres set work_mem = '8MB'");
    try {
      expect(run().code).toBe(0);
    } finally {
      admin("alter database postgres reset work_mem");
    }
  });

  test("every category the script can emit is covered by a template", () => {
    const names = (text: string) => [...text.matchAll(/(?:union )?select '([a-z-]+)'/g)].map((m) => m[1]);
    const script = readFileSync(SCRIPT, "utf8");
    const wanted = names(script.slice(script.indexOf("bad(code) as"), script.indexOf("select code from bad")));
    const covered = names(readFileSync(sqlFile("01-inventory.sql"), "utf8") + readFileSync(sqlFile("02a-verify-role.sql"), "utf8"));
    expect(wanted.length).toBeGreaterThan(15);
    expect(wanted.filter((c) => !covered.includes(c))).toEqual([]);
  });

  test.each([
    ["schema usage", `grant usage on schema net to public`, ["pg-net-schema"]],
    ["table", `grant select on net._http_response to public`, ["pg-net-table"]],
    ["sequence", `grant usage on sequence net.q_seq to public`, ["pg-net-sequence"]],
    ["function", `grant execute on function net.http_get(text) to public`, ["pg-net-function"]],
    ["the audited combination", `grant usage on schema net to public; grant all on all tables in schema net to public;
      grant all on all sequences in schema net to public; grant execute on all functions in schema net to public`,
      ["pg-net-function", "pg-net-schema", "pg-net-sequence", "pg-net-table"]],
  ])("refuses PUBLIC pg_net access: %s", (_name, grant, codes) => refused(`${NET} ${grant}`, `drop schema net cascade`, codes));

  test("inventory names the same pg_net categories as the script", () => {
    admin(`${NET} grant usage on schema net to public; grant select (id) on net.http_request_queue to public;
      grant usage on sequence net.q_seq to public; grant execute on function net.http_get(text) to public`);
    try {
      expect(categories(report("01-inventory.sql"))).toEqual(refusals());
      expect(refusals()).toEqual(["pg-net-function", "pg-net-schema", "pg-net-sequence", "pg-net-table"]);
    } finally {
      admin("drop schema net cascade");
    }
  });

  test("an isolated pg_net is accepted, and postgres keeps its own grants", () => {
    admin(`${NET} create role cron_like; grant usage on schema net to cron_like; grant insert on net.http_request_queue to cron_like`);
    try {
      expect(run().code).toBe(0);
      expect(admin(`select has_table_privilege('cron_like', 'net.http_request_queue', 'insert')`)).toBe("t");
    } finally {
      admin(`drop schema net cascade; drop role cron_like`);
    }
  });

  test("a failing or garbled role check fails closed", () => {
    const fake = (body: string) => stub("psql", `if [[ " $* " == *" -f - "* ]]; then sql="$(cat)"; if [[ $sql == *"with me as"* ]]; then ${body}; fi; printf '%s\\n' "$sql" | "$REAL" "$@"; else exec "$REAL" "$@"; fi`);
    for (const body of ["exit 3", "exit 0", "echo CANARY not a code; exit 0"]) {
      const r = run({}, fake(body));
      expect(r.out).toBe("PASS connect\nFAIL role-check category=unexpected\nRESULT FAIL\n");
      expect(r.code).toBe(1);
    }
  });
  test("without the table exclusion the restricted role is refused", () => {
    const d = stub("pg_dump", `args=(); for x in "$@"; do [[ $x == --exclude-table=* ]] || args+=("$x"); done; exec "$REAL" "\${args[@]}"`);
    expect(run({}, d).out).toContain("FAIL import-pg_dump-connection category=permission");
  });
  test("wrong password", () => {
    const r = run({ PGPASSWORD: "CANARY-wrong" });
    expect(r.out).toContain("FAIL connect category=auth");
    expect(r.code).toBe(1);
  });
  test("unreachable server", () => {
    expect(run({ PGPORT: "1" }).out).toContain("FAIL connect category=connect");
  });
  test("missing credential", () => {
    expect(run({ PGPASSWORD: "" }).out).toContain("FAIL configuration category=missing");
  });
  test("detects a consumer that did not import the snapshot", () => {
    const d = stub("psql", `if [[ " $* " == *" -f - "* ]]; then sed '/^set transaction snapshot/d' | "$REAL" "$@"; else exec "$REAL" "$@"; fi`);
    expect(run({}, d).out).toContain("FAIL import-inventory-connection category=snapshot-mismatch");
  });
  test("detects the exporter being terminated while a consumer runs", () => {
    const kill = `"${tool("psql")}" -X -q -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'snapshot-preflight' and state = 'idle in transaction'" >/dev/null; sleep 1; exit 0`;
    const r = run({}, stub("pg_dump", kill));
    expect(r.out).toContain("FAIL exporter-held category=exporter-lost");
    expect(r.code).toBe(1);
  });
  test("database errors are reduced to a category", () => {
    const d = stub("pg_dump", `echo "pg_dump: error: CANARY row value and CANARY command text" >&2; exit 1`);
    expect(run({}, d).out).toContain("FAIL import-pg_dump-connection category=unexpected");
  });
  // Shrink the exporter's idle timeout to 2s so the conflict shows up in seconds.
  const shortIdle = () =>
    stub("psql", `if [[ " $* " == *" -f - "* ]]; then exec "$REAL" "$@"; else exec "$REAL" "$@" < <(sed -u "s/'180s'/'2s'/"); fi`);
  test("heartbeats keep the exporter alive past its idle timeout", () => {
    const r = run({ PREFLIGHT_HOLD_SECONDS: "6" }, shortIdle());
    expect(r.out).toContain("PASS hold\nPASS usable-after-hold");
    expect(r.code).toBe(0);
  });
  test("a heartbeat slower than the idle timeout is reported", () => {
    const r = run({ PREFLIGHT_HOLD_SECONDS: "5", PREFLIGHT_HEARTBEAT_SECONDS: "5" }, shortIdle());
    expect(r.out).toContain("FAIL hold category=exporter-lost");
    expect(r.code).toBe(1);
  });
  test("detects the exporter being terminated during the hold", () => {
    const later = `( sleep 2; "${tool("psql")}" -X -q -c "select pg_terminate_backend(pid) from pg_stat_activity where application_name = 'snapshot-preflight' and state = 'idle in transaction'" ) >/dev/null 2>&1 &\nexec "$REAL" "$@"`;
    const r = run({ PREFLIGHT_HOLD_SECONDS: "5" }, stub("pg_dump", later));
    expect(r.out).toContain("PASS exporter-held\nFAIL hold category=exporter-lost");
  });
  test.each([["unset", undefined], ["empty", ""]])("PGHOST %s: a clear failure, not a silent abort", (_name, value) => {
    const env = environment();
    if (value === undefined) delete env.PGHOST;
    else env.PGHOST = value;
    const r = spawnSync("bash", [SCRIPT], { encoding: "utf8", timeout: 30_000, env });
    expect(r.stdout).toBe("FAIL configuration category=missing\nRESULT FAIL\n");
    expect(r.stderr).toBe("");
    expect(r.status).toBe(1);
  });
  test("rejects a malformed hold setting", () => {
    expect(run({ PREFLIGHT_HEARTBEAT_SECONDS: "0" }).out).toContain("FAIL configuration category=invalid");
  });
  // Exact evidence of what the role sends. psql statements must be in this list; pg_dump
  // statements must be ones a plain schema-only pg_dump of the same database also sends.
  // Nothing is matched by keyword, so anything new is a failure until reviewed here.
  const PSQL_ALLOWED = [
    "select pg_is_in_recovery();",
    "set search_path = pg_catalog;",
    "begin isolation level repeatable read read only;",
    "set local statement_timeout = '60s';",
    "set local idle_in_transaction_session_timeout = '180s';",
    "select pg_export_snapshot();",
    "select current_setting('transaction_isolation') || '|' || current_setting('transaction_read_only');",
    "select pg_current_snapshot()::text || '|' || pg_backend_pid() || '|' || transaction_timestamp();",
    "select pg_current_xact_id();",
    "select pg_current_snapshot()::text;",
    "set transaction snapshot '<id>';",
    "select pg_current_snapshot()::text || '|' || pg_backend_pid();",
    "select 1;",
    "commit;",
    "rollback;",
  ];
  // SHA-256 of the role check query. A deliberate change to that query updates this value.
  const ROLE_CHECK_SHA256 = "944708fa78b18b4d0024f75a52f30bd11eeda861ebe8d9c0273ddbf2a09d58e5";
  const DUMP_ARGS = "--lock-wait-timeout=15000 --schema-only --schema=public --exclude-table=*.* --no-owner -f /dev/null";
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");

  /** [application name, statement] for everything the role sent since `from`, including failed statements. */
  function statementsSince(from: number): [string, string][] {
    return readFileSync(join(dir, "data.log"), "utf8").slice(from).split(/^(?=<[^>\n]*\|[^>\n]*> )/m).flatMap((entry) => {
      const m = entry.match(/^<mg_preflight\|([^>\n]*)> [\s\S]*?(?:LOG: {2}(?:statement|execute [^:\n]*): |STATEMENT: {2})([\s\S]*)$/);
      return m ? [[m[1], m[2].replace(/\n\t/g, "\n").trim().replace(/(snapshot\s+)'[0-9A-F-]+'/gi, "$1'<id>'")] as [string, string]] : [];
    });
  }
  const logLength = () => readFileSync(join(dir, "data.log"), "utf8").length;

  /** Run a script and report what it sent that is not accounted for. */
  function unexpectedStatements(script = SCRIPT) {
    const calls = join(dir, "dump.args");
    rmSync(calls, { force: true });
    const recording = stub("pg_dump", `echo "$*" >> '${calls}'; PGAPPNAME=pf-dump exec "$REAL" "$@"`);
    let from = logLength();
    spawnSync("bash", [script], { encoding: "utf8", timeout: 60_000, env: environment({ PREFLIGHT_HOLD_SECONDS: "1" }, recording) });
    const sent = statementsSince(from);
    // The reference: the same real pg_dump and arguments, without the shared snapshot.
    from = logLength();
    const ref = spawnSync(tool("pg_dump"), DUMP_ARGS.split(" "), { encoding: "utf8", env: { ...environment(), PGAPPNAME: "pf-ref" } });
    expect(ref.status).toBe(0);
    const reference = new Set(statementsSince(from).map(([, text]) => text));
    reference.add("SET TRANSACTION SNAPSHOT '<id>'");
    const dumps = readFileSync(calls, "utf8").trim().split("\n").map((l) => l.replace(/^--snapshot=[0-9A-F-]+ /, ""));
    const bad = sent.filter(([app, text]) =>
      app === "snapshot-preflight" ? !(PSQL_ALLOWED.includes(text) || sha(text) === ROLE_CHECK_SHA256)
      : app === "pf-dump" ? !reference.has(text)
      : true).map(([, text]) => text);
    return { sent, reference, dumps, bad };
  }

  test("sends only the expected statements", () => {
    const { sent, reference, dumps, bad } = unexpectedStatements();
    expect(bad).toEqual([]);
    expect(dumps).toEqual([DUMP_ARGS, DUMP_ARGS]); // at import, and again after the hold
    expect(reference.size).toBeGreaterThan(30);
    expect(sent.filter(([app]) => app === "pf-dump").length).toBeGreaterThan(30);
    // The list holds nothing the script does not actually send.
    const psql = sent.filter(([app]) => app === "snapshot-preflight").map(([, text]) => text);
    expect(PSQL_ALLOWED.filter((a) => !psql.includes(a))).toEqual([]);
    expect(psql.map(sha)).toContain(ROLE_CHECK_SHA256);
  });

  const ADDED = [
    "copy (select 1) to stdout",
    "/* note */ copy (select 2) to stdout",
    "lock table public.app in access share mode",
    "insert into public.app values (1)",
    "update public.app set id = 2",
    "delete from public.app",
    "with gone as (delete from public.app returning id) select * from gone",
    "with changed as (update public.app set id = 3 returning 1) select * from changed",
    "create temp table z (i int)",
    "drop table public.app",
    "select 1 into made_table",
    "select * from public.app",
    "select count(*) from app_view",
    "select * from pg_class, public.app",
    "(select * from (public.app))",
    "explain analyze select * from public.app",
    "select\n  c.relname\nfrom\n  pg_class c",
    "select * from auth.users",
    "select lo_create(0)",
    "select public.track_community_report('x')",
    "select nextval('public.app_seq')",
    "select pg_notify('c', 'p')",
    "select set_config('work_mem', '8MB', false)",
    "set work_mem = '8MB'",
    "reset work_mem",
    "prepare p as select 1",
    "select pg_is_in_recovery(), lo_create(0)",
  ];
  function mutated(change: (source: string) => string): string {
    const copy = join(dir, "mutated.sh");
    writeFileSync(copy, change(readFileSync(SCRIPT, "utf8")));
    return copy;
  }
  test("every added statement is reported", () => {
    // One scratch copy sending them all; many fail to execute, which must not hide them.
    const extra = ADDED.map((sql, i) => `q mut.err >/dev/null <<'MUT${i}' || true\n${sql};\nMUT${i}\n`).join("");
    const copy = mutated((source) => {
      expect(source).toContain("\npass role-check\n");
      return source.replace("\npass role-check\n", () => `\npass role-check\n${extra}`);
    });
    const { bad } = unexpectedStatements(copy);
    expect(ADDED.filter((sql) => !bad.some((b) => b.includes(sql.replace(/^\/\* note \*\/ /, ""))))).toEqual([]);
    expect(bad.length).toBeGreaterThanOrEqual(ADDED.length);
  });
  test("a changed pg_dump argument list is reported", () => {
    const { dumps } = unexpectedStatements(mutated((source) => source.replace(/--schema-only /, "")));
    expect(dumps.length).toBeGreaterThan(0);
    expect(dumps).not.toContain(DUMP_ARGS);
  });
  test("a statement sent under another application name is reported", () => {
    const { bad } = unexpectedStatements(mutated((source) => source.replace("\npass role-check\n", () => "\npass role-check\nPGAPPNAME=other q mut.err >/dev/null <<<'select 1;' || true\n")));
    expect(bad).toEqual(["select 1;"]);
  });
  test("a stalled client call is cut off and reported", () => {
    const r = run({ PREFLIGHT_CALL_TIMEOUT: "2" }, stub("pg_dump", "exec sleep 30"));
    expect(r.out).toContain("FAIL import-pg_dump-connection category=timeout");
    expect(r.code).toBe(1);
  });
  test("cancellation still removes temporary files, every time", () => {
    // The stub signals the script itself, as a cancelled job would. Repeated because a
    // hang here was intermittent.
    const signals = stub("pg_dump", `kill -TERM "$(ps -o ppid= -p "$PPID" | tr -d ' ')"; exit 0`);
    for (let i = 0; i < 10; i++) {
      const started = Date.now();
      expect(run({}, signals).code).toBe(130);
      expect(Date.now() - started).toBeLessThan(10_000);
    }
    expect(readdirSync(dir).filter((f) => f.startsWith("tmp."))).toEqual([]);
  }, 120_000);
  test("refuses a certificate from another authority", () => {
    const r = run({ PGSSLROOTCERT: join(dir, "other-ca.crt") });
    expect(r.out).toContain("FAIL connect category=tls");
    expect(r.code).toBe(1);
  });
  test("refuses a certificate that does not match the host name", () => {
    expect(run({ PGHOST: "127.0.0.1" }).out).toContain("FAIL connect category=tls");
  });
  test.each(["disable", "prefer", "require"])("never falls back to an unverified connection (PGSSLMODE=%s)", (mode) => {
    expect(run({ PGPORT: String(PLAIN_PORT), PGSSLMODE: mode }).out).toContain("FAIL connect category=tls");
    expect(run({ PGSSLROOTCERT: join(dir, "other-ca.crt"), PGSSLMODE: mode }).out).toContain("FAIL connect category=tls");
  });
  test.each([
    [{ PGSSLROOTCERT: "" }, "missing-ca"],
    [{ PGSSLROOTCERT: "system" }, "invalid-ca"],
    [{ PGSSLROOTCERT: "/dev/null" }, "invalid-ca"],
    [{ PGHOST: "/tmp" }, "invalid-host"],
    [{ PGHOST: "localhost,127.0.0.1" }, "invalid-host"],
  ])("refuses the setting %o", (env, category) => {
    expect(run(env).out).toContain(`FAIL configuration category=${category}`);
  });
  test("cancellation during the hold exits at once and releases the database session", async () => {
    writeFileSync(join(dir, "summary.md"), "");
    const child = spawn("bash", [SCRIPT], { env: environment({ PREFLIGHT_HOLD_SECONDS: "60", PREFLIGHT_HEARTBEAT_SECONDS: "30" }) });
    let out = "";
    await new Promise<void>((ready) => child.stdout.on("data", (d) => { out += d; if (out.includes("PASS exporter-held")) ready(); }));
    await Bun.sleep(300);
    const sent = Date.now();
    child.kill("SIGTERM");
    const code = await new Promise((done) => child.on("close", done));
    expect(code).toBe(130);
    expect(Date.now() - sent).toBeLessThan(3000);
    expect(readdirSync(dir).filter((f) => f.startsWith("tmp."))).toEqual([]);
    await Bun.sleep(500);
    const left = spawnSync(tool("psql"), ["-X", "-tA", "-h", dir, "-p", String(PORT), "-U", "postgres", "-d", "postgres", "-c",
      "select count(*) from pg_stat_activity where application_name = 'snapshot-preflight'"], { encoding: "utf8", env: { PGPASSWORD: PASSWORD } });
    expect(left.stdout.trim()).toBe("0");
  });
  // A client that stalls at one stage, records its process id, and is then signalled.
  const STAGES: [string, "psql" | "pg_dump", string][] = [
    ["connect", "psql", "pg_is_in_recovery"],
    ["role check", "psql", "with me as"],
    ["exporter", "psql", ""],
    ["import", "psql", "set transaction snapshot"],
    ["pg_dump", "pg_dump", ""],
  ];
  async function cancelAt(stage: string, signal: "SIGINT" | "SIGTERM", group: boolean, ignoresTerm = false) {
    const [, name, marker] = STAGES.find((s) => s[0] === stage)!;
    const pidFile = join(dir, "stalled.pid");
    rmSync(pidFile, { force: true });
    const stall = `${ignoresTerm ? "trap '' TERM; " : ""}echo $$ > '${pidFile}'; exec sleep 30`;
    const body = name === "pg_dump" ? stall
      : stage === "exporter" ? `if [[ " $* " != *" -f - "* ]]; then ${stall}; fi; exec "$REAL" "$@"`
      : `if [[ " $* " == *" -f - "* ]]; then sql="$(cat)"; if [[ $sql == *"${marker}"* ]]; then ${stall}; fi; printf '%s\\n' "$sql" | "$REAL" "$@"; else exec "$REAL" "$@"; fi`;
    writeFileSync(join(dir, "summary.md"), "");
    const child = spawn("bash", [SCRIPT], { env: environment({}, stub(name, body)), detached: true, stdio: "ignore" });
    const closed = new Promise<number | null>((done) => child.on("close", done));
    for (let i = 0; i < 200 && !(existsSync(pidFile) && readFileSync(pidFile, "utf8").trim()); i++) await Bun.sleep(50);
    const stalled = Number(readFileSync(pidFile, "utf8"));
    await Bun.sleep(200);
    const sent = Date.now();
    process.kill(group ? -child.pid! : child.pid!, signal);
    expect(await closed).toBe(130);
    expect(Date.now() - sent).toBeLessThan(10_000);
    expect(readdirSync(dir).filter((f) => f.startsWith("tmp."))).toEqual([]);
    await Bun.sleep(200);
    expect(() => process.kill(stalled, 0)).toThrow(); // no client left running
  }
  const CANCELS = STAGES.flatMap(([stage]) => (["SIGINT", "SIGTERM"] as const).flatMap((signal) => [false, true].map((group) => [stage, signal, group ? "process group" : "script only"] as const)));
  test.each(CANCELS)("stalled %s: %s to the %s exits within 10s and cleans up", async (stage, signal, target) => {
    await cancelAt(stage, signal, target === "process group");
  }, 20_000);
  test("a client that ignores TERM is killed during cancellation", async () => {
    await cancelAt("pg_dump", "SIGTERM", false, true);
  }, 20_000);

  // The end of the workflow step itself, run by a parent shell as the runner does
  // (the guard above it accepts only a real pooler host), and signalled at that shell.
  test.each(["SIGINT", "SIGTERM"] as const)("%s to the workflow step's shell stops the script and its clients", async (signal) => {
    const wf = readFileSync(join(ROOT, ".github/workflows/snapshot-preflight.yml"), "utf8");
    const step = wf.slice(wf.indexOf('export PGSSLROOTCERT="$RUNNER_TEMP'));
    const body = step.slice(0, step.indexOf("exec bash scripts/snapshot-preflight.sh") + "exec bash scripts/snapshot-preflight.sh".length).replace(/^ {10}/gm, "");
    writeFileSync(join(dir, "step.sh"), `refuse() { exit 1; }\n${body}\n`);
    const pidFile = join(dir, "stalled.pid");
    const caFile = join(dir, "supabase-ca.crt");
    rmSync(pidFile, { force: true });
    const env = environment({ RUNNER_TEMP: dir, DB_CA_CERT: readFileSync(join(dir, "ca.crt"), "utf8") }, stub("pg_dump", `echo $$ > '${pidFile}'; exec sleep 30`));
    const child = spawn("bash", ["-e", join(dir, "step.sh")], { cwd: ROOT, env, detached: true, stdio: "ignore" });
    const closed = new Promise<number | null>((done) => child.on("close", done));
    for (let i = 0; i < 200 && !(existsSync(pidFile) && readFileSync(pidFile, "utf8").trim()); i++) await Bun.sleep(50);
    const stalled = Number(readFileSync(pidFile, "utf8"));
    expect(existsSync(caFile)).toBe(true);
    const sent = Date.now();
    process.kill(child.pid!, signal); // the parent shell only
    expect(await closed).toBe(130);
    expect(Date.now() - sent).toBeLessThan(10_000);
    await Bun.sleep(200);
    expect(() => process.kill(stalled, 0)).toThrow();
    expect(() => process.kill(-child.pid!, 0)).toThrow(); // nothing left in the group
    expect(existsSync(caFile)).toBe(false);
    expect(readdirSync(dir).filter((f) => f.startsWith("tmp."))).toEqual([]);
  }, 20_000);

  test("removes the CA file on completion only when asked to", () => {
    const ca = join(dir, "copy.crt");
    for (const [env, kept] of [[{}, true], [{ PREFLIGHT_DELETE_CA_FILE: "1" }, false]] as const) {
      writeFileSync(ca, readFileSync(join(dir, "ca.crt")));
      expect(run({ PGSSLROOTCERT: ca, ...env }).code).toBe(0);
      expect(existsSync(ca)).toBe(kept);
    }
  });

  test("leaves no temporary files behind", () => {
    run();
    expect(readdirSync(dir).filter((f) => f.startsWith("tmp."))).toEqual([]);
  });

  // The templates, run as a non-superuser administrator. Keep last: it replaces the fixture role.
  test("role templates create a role that passes and remove it completely", () => {
    const sql = (file: string) => join(ROOT, "docs/snapshot-preflight", file);
    const as = (user: string, args: string[]) =>
      spawnSync(tool("psql"), ["-X", "-q", "-tA", "-v", "ON_ERROR_STOP=1", "-h", dir, "-p", String(PORT), "-U", user, "-d", "postgres", ...args], { encoding: "utf8", env: { PGPASSWORD: PASSWORD } });
    const ok = (user: string, args: string[]) => {
      const r = as(user, args);
      expect(r.stderr).not.toContain("ERROR");
      expect(r.status).toBe(0);
      return r.stdout;
    };
    const count = () => admin("select count(*) from pg_roles where rolname = 'mg_preflight'");
    admin(`create role pf_admin login createrole password '${PASSWORD}'; grant mg_preflight to pf_admin with admin option`);
    ok("pf_admin", ["-f", sql("03-drop-role.sql")]);
    expect(count()).toBe("0");
    ok("pf_admin", ["-f", sql("02-create-role.sql")]);
    ok("pf_admin", ["-c", `alter role mg_preflight password '${PASSWORD}'`]);
    expect(run().out).toContain("RESULT PASS");
    ok("mg_preflight", ["-c", "set default_transaction_read_only = off", "-c", "select lo_create(0)"]);
    ok("pf_admin", ["-f", sql("03-drop-role.sql")]);
    expect(count()).toBe("0");
    ok("pf_admin", ["-f", sql("03-drop-role.sql")]); // repeatable
    // Objects in several databases: one run cannot remove them all.
    ok("pf_admin", ["-f", sql("02-create-role.sql")]);
    ok("pf_admin", ["-c", `alter role mg_preflight password '${PASSWORD}'`]);
    admin("create database extra");
    for (const db of ["postgres", "template1", "extra"]) ok("mg_preflight", ["-d", db, "-c", "set default_transaction_read_only = off", "-c", "select lo_create(0)"]);
    const drop = (db: string) => as("pf_admin", ["-d", db, "-f", sql("03-drop-role.sql")]);
    const first = drop("postgres");
    expect(first.status).not.toBe(0);
    expect(first.stdout).toContain("still-owns-objects-in|extra");
    expect(first.stdout).toContain("still-owns-objects-in|template1");
    expect(count()).toBe("1");
    expect(admin("select rolcanlogin from pg_roles where rolname = 'mg_preflight'")).toBe("f");
    expect(drop("template1").status).not.toBe(0);
    expect(drop("extra").status).toBe(0);
    expect(count()).toBe("0");
    admin("drop database extra");
    // A grant made by another role, which this administrator cannot revoke.
    ok("pf_admin", ["-f", sql("02-create-role.sql")]);
    admin(`create role grantor_role login password '${PASSWORD}'; create schema app authorization grantor_role`);
    ok("grantor_role", ["-c", "create table app.t(id int, v text); grant usage on schema app to mg_preflight; grant select on app.t to mg_preflight; grant update (v) on app.t to mg_preflight"]);
    const blocked = drop("postgres");
    expect(blocked.status).not.toBe(0);
    expect(blocked.stderr).toContain("was NOT dropped");
    for (const line of ["blocker|schema|app|granted by grantor_role", "blocker|table|app.t|granted by grantor_role", "blocker|table column|app.t.v|granted by grantor_role"]) expect(blocked.stdout).toContain(line);
    expect(admin("select rolcanlogin from pg_roles where rolname = 'mg_preflight'")).toBe("f");
    // The documented recovery, run by the grantor.
    ok("grantor_role", ["-c", "revoke all (v) on table app.t from mg_preflight; revoke all on table app.t from mg_preflight; revoke all on schema app from mg_preflight"]);
    ok("pf_admin", ["-f", sql("03-drop-role.sql")]);
    expect(count()).toBe("0");
    admin("drop schema app cascade; drop role grantor_role");
    admin(`create schema net; create table net.t(); grant select on net.t to public`);
    expect(ok("postgres", ["-f", sql("01-inventory.sql")])).toContain("pg-net-table|net.t");
    admin("drop schema net cascade");
  });
});

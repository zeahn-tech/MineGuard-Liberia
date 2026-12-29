// Behaviour tests for the read-only snapshot preflight, against a throwaway local cluster.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const SCRIPT = join(ROOT, "scripts/snapshot-preflight.sh");
const PG_ROOT = "/usr/lib/postgresql";
const BIN = existsSync(PG_ROOT)
  ? readdirSync(PG_ROOT).sort((a, b) => Number(b) - Number(a)).map((v) => join(PG_ROOT, v, "bin")).find((d) => existsSync(join(d, "initdb")))
  : undefined;
const runnable = !!BIN && process.getuid?.() !== 0;
// Never skip silently on CI.
if (!runnable && process.env.GITHUB_ACTIONS) throw new Error("snapshot preflight tests need PostgreSQL server binaries and a non-root user");

const PASSWORD = "CANARY-password-9f3c";
const PORT = 20000 + (process.pid % 20000);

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
    expect(wf).toContain("*.pooler.supabase.com");
  });
  test("production keeps the five-minute default hold", () => {
    expect(wf).not.toContain("PREFLIGHT_");
    const script = readFileSync(SCRIPT, "utf8");
    expect(script).toContain('HOLD="${PREFLIGHT_HOLD_SECONDS:-300}"');
    expect(script).toContain('HEARTBEAT="${PREFLIGHT_HEARTBEAT_SECONDS:-30}"');
  });
});

describe.skipIf(!runnable)("snapshot preflight script", () => {
  let dir = "";
  const tool = (name: string) => join(BIN!, name);

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "pf-"));
    writeFileSync(join(dir, "pw"), PASSWORD);
    const init = spawnSync(tool("initdb"), ["-D", join(dir, "data"), "-U", "postgres", "--auth=scram-sha-256", `--pwfile=${join(dir, "pw")}`]);
    expect(init.status).toBe(0);
    const start = spawnSync(tool("pg_ctl"), ["-D", join(dir, "data"), "-o", `-p ${PORT} -k ${dir} -c listen_addresses=127.0.0.1 -c log_statement=mod`, "-l", join(dir, "server.log"), "-w", "start"]);
    expect(start.status).toBe(0);
  });
  afterAll(() => {
    spawnSync(tool("pg_ctl"), ["-D", join(dir, "data"), "-m", "immediate", "stop"]);
    rmSync(dir, { recursive: true, force: true });
  });

  /** Put a wrapper for one client tool first on PATH. */
  function stub(name: "psql" | "pg_dump", body: string): string {
    const d = mkdtempSync(join(dir, "stub-"));
    writeFileSync(join(d, name), `#!/usr/bin/env bash\nREAL=${tool(name)}\n${body}\n`);
    chmodSync(join(d, name), 0o755);
    return d;
  }
  function run(env: Record<string, string> = {}, first?: string) {
    const summary = join(dir, "summary.md");
    writeFileSync(summary, "");
    const r = spawnSync("bash", [SCRIPT], {
      encoding: "utf8",
      timeout: 60_000,
      env: {
        PATH: [first, BIN, process.env.PATH].filter(Boolean).join(":"),
        PGHOST: "127.0.0.1", PGPORT: String(PORT), PGUSER: "postgres", PGPASSWORD: PASSWORD, PGDATABASE: "postgres",
        GITHUB_STEP_SUMMARY: summary, PREFLIGHT_RELEASE_WAIT: "5", PREFLIGHT_HOLD_SECONDS: "2", PREFLIGHT_HEARTBEAT_SECONDS: "1", TMPDIR: dir,
        ...env,
      },
    });
    const all = r.stdout + r.stderr + readFileSync(summary, "utf8");
    // Only fixed lines may ever reach the log or the run summary.
    for (const line of all.split("\n").filter(Boolean)) {
      expect(line).toMatch(/^(- )?(PASS [\w-]+|FAIL [\w-]+ category=[\w-]+|RESULT (PASS|FAIL))$/);
    }
    expect(all).not.toContain("CANARY");
    expect(all).not.toContain("127.0.0.1");
    return { code: r.status, out: r.stdout };
  }

  test("succeeds when the snapshot can be shared", () => {
    const r = run();
    expect(r.out.match(/^PASS /gm)?.length).toBe(10);
    expect(r.out).toContain("RESULT PASS");
    expect(r.code).toBe(0);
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
  test("rejects a malformed hold setting", () => {
    expect(run({ PREFLIGHT_HEARTBEAT_SECONDS: "0" }).out).toContain("FAIL configuration category=invalid");
  });
  test("runs no data-changing or schema-changing statement", () => {
    run();
    expect(readFileSync(join(dir, "server.log"), "utf8")).not.toContain("LOG:  statement:");
  });
  test("a stalled client call is cut off and reported", () => {
    const r = run({ PREFLIGHT_CALL_TIMEOUT: "2" }, stub("pg_dump", "exec sleep 30"));
    expect(r.out).toContain("FAIL import-pg_dump-connection category=timeout");
    expect(r.code).toBe(1);
  });
  test("cancellation still removes temporary files", () => {
    // The stub signals the script itself, as a cancelled job would.
    const r = run({}, stub("pg_dump", `kill -TERM "$(ps -o ppid= -p "$PPID" | tr -d ' ')"; exit 0`));
    expect(r.code).toBe(130);
    expect(readdirSync(dir).filter((f) => f.startsWith("tmp."))).toEqual([]);
  });
  test("leaves no temporary files behind", () => {
    run();
    expect(readdirSync(dir).filter((f) => f.startsWith("tmp."))).toEqual([]);
  });
});

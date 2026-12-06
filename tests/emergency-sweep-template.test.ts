// The emergency retry sweep template must work with how emergency-dispatch is actually deployed (JWT verification ON).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
const ROOT = join(import.meta.dir, "..");
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");

describe("emergency sweep cron template", () => {
  const cron = read("supabase/cron/emergency-dispatch-sweep.sql");
  test("fully commented out (never runs by accident)", () => {
    for (const l of cron.split("\n")) expect(l.trim() === "" || l.trim().startsWith("--")).toBe(true);
  });
  test("sends the gateway's JWT (anon key) AND the sweep secret, and calls the right function with a sweep body", () => {
    expect(cron).toContain("'Authorization','Bearer <ANON_KEY>'");
    expect(cron).toContain("'x-sweep-secret','<EMERGENCY_SWEEP_SECRET>'");
    expect(cron).toContain("/functions/v1/emergency-dispatch");
    expect(cron).toContain('{"sweep": true}');
  });
  test("is still needed: the pipeline deploys emergency-dispatch WITH JWT verification, so the gateway needs a JWT", () => {
    const wf = read(".github/workflows/db-migrate.yml");
    const loop = wf.slice(wf.indexOf("for fn in account-delete"), wf.indexOf("done", wf.indexOf("for fn in account-delete")));
    expect(loop).toContain("emergency-dispatch");
    expect(loop).not.toContain("--no-verify-jwt");
  });
  test("the function takes the sweep path on the secret header BEFORE it looks at Authorization, and rejects a wrong secret", () => {
    const fn = read("supabase/functions/emergency-dispatch/index.ts");
    expect(fn.indexOf('req.headers.get("x-sweep-secret")')).toBeLessThan(fn.indexOf('req.headers.get("Authorization")'));
    expect(fn).toContain("secretsMatch(presented, sweepSecret)");
  });
  test("a retry sweep never pushes alerts older than six hours", () => {
    const sql = read("supabase/migrations/0040_emergency_alerts.sql");
    expect(sql).toMatch(/6 hours/);
  });
});

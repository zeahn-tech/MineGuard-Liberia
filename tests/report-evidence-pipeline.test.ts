// The production pipeline deploys the reporter-evidence upload function (migration 0077) — and only that function loses JWT checks.
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..");
const wf = readFileSync(join(ROOT, ".github/workflows/db-migrate.yml"), "utf8");

describe("pipeline: report-evidence-upload", () => {
  test("is deployed from the repo, without JWT verification (reporters have no login)", () => {
    expect(wf).toMatch(/supabase functions deploy report-evidence-upload --project-ref "\$SUPABASE_PROJECT_REF" --use-api --no-verify-jwt/);
  });
  test("the JWT-verified loop is unchanged: it does not gain this function, and no other function loses verification", () => {
    const loop = wf.slice(wf.indexOf("for fn in account-delete"), wf.indexOf("done", wf.indexOf("for fn in account-delete")));
    expect(loop).toContain("for fn in account-delete ai-assist company-admin-invite emergency-dispatch;");
    expect(loop).not.toContain("report-evidence-upload");
    const noJwt = [...wf.matchAll(/supabase functions deploy (\S+) [^\n]*--no-verify-jwt/g)].map((m) => m[1]).sort();
    expect(noJwt).toEqual(["export-email", "notify-push", "report-evidence-upload", "worker-voice-push"]);
  });
  test("it deploys in the same gated job as the others (after the database is at the right version)", () => {
    const fnJob = wf.slice(wf.indexOf("\n  functions:"));
    expect(fnJob).toContain("report-evidence-upload");
    expect(fnJob).toContain("needs: [validate, plan, apply]");
    expect(fnJob).toContain("environment: production");
  });
  test("the function it deploys exists and takes its secrets from the environment, not from the repo", () => {
    const idx = join(ROOT, "supabase/functions/report-evidence-upload/index.ts");
    expect(existsSync(idx)).toBe(true);
    const src = readFileSync(idx, "utf8");
    expect(src).toContain('Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")');
    expect(src).not.toMatch(/eyJ[A-Za-z0-9_-]{20,}/); // no embedded keys
  });
});

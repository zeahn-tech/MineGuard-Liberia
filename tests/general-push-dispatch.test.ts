/* eslint-disable @typescript-eslint/no-explicit-any -- fake service client */
// General push dispatcher (notify-push): content-free payloads, honest outcomes, endpoint safety, retries, monitoring.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GENERAL_PUSH_CATEGORIES, generalPushPayload, handleGeneralPushSweep, queueAlerts } from "../supabase/functions/_shared/push/general";

const ROOT = join(import.meta.dir, "..");
const row = (n: number, category = "company_invitation", endpoint = `https://fcm.googleapis.com/fcm/send/${n}`) =>
  ({ delivery_id: `d${n}`, category, endpoint, p256dh: "k", auth: "a", lease_id: `l${n}` });
function fakeService(rows: any[], opts: { claimError?: boolean; stats?: any } = {}) {
  const records: any[] = []; const calls: string[] = [];
  return {
    records, calls,
    rpc: async (fn: string, args?: any) => {
      calls.push(fn);
      if (fn === "mg_push_claim") return opts.claimError ? { data: null, error: { message: "x" } } : { data: rows, error: null };
      if (fn === "mg_push_record") { records.push(args); return { data: null, error: null }; }
      if (fn === "mg_push_prune") return { data: 0, error: null };
      if (fn === "mg_push_queue_stats") return { data: opts.stats ?? { oldest_pending_seconds: 5, failed_last_24h: 0 }, error: null };
      throw new Error("unexpected rpc " + fn);
    },
  };
}

describe("payloads", () => {
  test("the eleven categories match the database list; every payload is exactly {v,t,c} and carries nothing else", () => {
    const sql = readFileSync(join(ROOT, "supabase/migrations/0097_inspection_decision_notifications.sql"), "utf8");
    const dbList = [...sql.slice(sql.indexOf("function public.mg_push_categories"), sql.indexOf("function public.mg_push_category_for")).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    expect([...GENERAL_PUSH_CATEGORIES].sort()).toEqual(dbList);
    for (const c of GENERAL_PUSH_CATEGORIES) {
      const p = JSON.parse(generalPushPayload(c)!);
      expect(Object.keys(p).sort()).toEqual(["c", "t", "v"]);
      expect(p).toEqual({ v: 1, t: "gn", c });
    }
  });
  test("unknown and sensitive categories produce no payload", () => {
    for (const c of ["employee_changes", "incident_report", "voice", "", "__proto__", "ROLE_CHANGE"]) expect(generalPushPayload(c)).toBeNull();
  });
});

describe("sweep", () => {
  test("each delivery sends the payload for ITS category and is recorded under ITS lease", async () => {
    const svc = fakeService([row(1, "role_change"), row(2, "site_status")]);
    const sent: string[] = [];
    const r = await handleGeneralPushSweep({ service: svc, sender: async (_s, p) => { sent.push(p); return { status: 201 }; } });
    expect(sent.map((p) => JSON.parse(p).c)).toEqual(["role_change", "site_status"]);
    expect(svc.records).toEqual([
      { p_delivery: "d1", p_state: "service_accepted", p_detail: "accepted 201", p_lease: "l1" },
      { p_delivery: "d2", p_state: "service_accepted", p_detail: "accepted 201", p_lease: "l2" },
    ]);
    expect(r.body).toMatchObject({ ok: true, claimed: 2, sent: 2 });
  });
  test("404/410 expire the subscription; 429/5xx/network retry; other 4xx are rejected; HTTP 400 is not retried", async () => {
    const svc = fakeService([row(1), row(2), row(3), row(4), row(5), row(6)]);
    const codes = [410, 404, 503, 429, 400, 0]; let i = 0;
    await handleGeneralPushSweep({ service: svc, sender: async () => ({ status: codes[i++] }) });
    expect(svc.records.map((x) => x.p_state)).toEqual(["subscription_expired", "subscription_expired", "retry", "retry", "service_rejected", "retry"]);
  });
  test("a thrown network error is a retry, not a crash", async () => {
    const svc = fakeService([row(1)]);
    await handleGeneralPushSweep({ service: svc, sender: async () => { throw new Error("socket"); } });
    expect(svc.records[0].p_state).toBe("retry");
  });
  test("private, plain-http, loopback and IPv6 endpoints are never contacted", async () => {
    const svc = fakeService([row(1, "role_change", "http://fcm.googleapis.com/x"), row(2, "role_change", "https://127.0.0.1/x"), row(3, "role_change", "https://10.0.0.5/x"), row(4, "role_change", "https://localhost/x"), row(5, "role_change", "https://[::1]/x")]);
    let calls = 0;
    await handleGeneralPushSweep({ service: svc, sender: async () => { calls++; return { status: 201 }; } });
    expect(calls).toBe(0);
    expect(svc.records.every((x) => x.p_state === "service_rejected")).toBe(true);
  });
  test("an unknown category in a claimed row is rejected and never sent", async () => {
    const svc = fakeService([row(1, "incident_report")]);
    let calls = 0;
    await handleGeneralPushSweep({ service: svc, sender: async () => { calls++; return { status: 201 }; } });
    expect(calls).toBe(0);
    expect(svc.records[0]).toMatchObject({ p_state: "service_rejected", p_detail: "unknown category" });
  });
  test("not configured: nothing is sent and every delivery is handed back without using an attempt", async () => {
    const svc = fakeService([row(1), row(2)]);
    const r = await handleGeneralPushSweep({ service: svc, sender: null });
    expect(svc.records.map((x) => x.p_state)).toEqual(["release", "release"]);
    expect(r.body).toMatchObject({ sent: 0, released: 2 });
  });
  test("out of time: remaining deliveries are released, not failed", async () => {
    const svc = fakeService([row(1), row(2), row(3)]);
    let t = 0; let sends = 0;
    await handleGeneralPushSweep({ service: svc, sender: async () => { sends++; return { status: 201 }; }, deadlineMs: 10, now: () => (t += 6) });
    expect(sends).toBeLessThan(3);
    expect(svc.records.filter((x) => x.p_state === "release").length).toBe(3 - sends);
  });
  test("a failed claim is reported as an error", async () => {
    expect((await handleGeneralPushSweep({ service: fakeService([], { claimError: true }), sender: async () => ({ status: 201 }) })).status).toBe(500);
  });
});

describe("monitoring and failure reporting", () => {
  test("old pending messages and many failures raise alerts; a healthy queue does not", async () => {
    expect(queueAlerts({ oldest_pending_seconds: 5, failed_last_24h: 0 })).toEqual([]);
    expect(queueAlerts({ oldest_pending_seconds: 3600, failed_last_24h: 0 }).length).toBe(1);
    expect(queueAlerts({ oldest_pending_seconds: 1, failed_last_24h: 99 }).length).toBe(1);
    expect(queueAlerts(null).length).toBe(1);
    const r = await handleGeneralPushSweep({ service: fakeService([], { stats: { oldest_pending_seconds: 9999, failed_last_24h: 0 } }), sender: async () => ({ status: 201 }) });
    expect((r.body as any).alerts.length).toBe(1);
  });
  test("pruning and statistics run after delivery and never block it", async () => {
    const svc = fakeService([row(1)]);
    await handleGeneralPushSweep({ service: svc, sender: async () => ({ status: 201 }) });
    expect(svc.calls).toEqual(["mg_push_claim", "mg_push_record", "mg_push_prune", "mg_push_queue_stats"]);
  });
});

describe("the function is not a user-facing door", () => {
  const fn = readFileSync(join(ROOT, "supabase/functions/notify-push/index.ts"), "utf8");
  test("POST only, constant-time secret check against its OWN secret, 401 otherwise, no JWT or user input used", () => {
    expect(fn).toContain('req.method !== "POST"');
    expect(fn).toContain("NOTIFY_PUSH_SECRET");
    expect(fn).not.toContain("WORKER_VOICE_PUSH_SECRET");
    expect(fn).toContain("secretsMatch(presented, expected)");
    expect(fn).not.toMatch(/req\.json\(\)|Authorization|getUser/);
  });
  test("secrets are never logged or returned", () => {
    const logs = fn.split("\n").filter((l) => /console\.(log|warn|error)/.test(l)).join("\n");
    expect(logs).not.toMatch(/\$\{(expected|presented)\}/); // only .length is ever interpolated
    expect(logs).not.toMatch(/PRIVATE_KEY|SERVICE_ROLE/);
  });
  test("the cron sample is fully commented out and uses its own secret", () => {
    const cron = readFileSync(join(ROOT, "supabase/cron/notify-push-sweep.sql"), "utf8");
    for (const line of cron.split("\n")) expect(line.trim() === "" || line.trim().startsWith("--")).toBe(true);
    expect(cron).toContain("NOTIFY_PUSH_SECRET");
    expect(cron).toContain("cron.job where jobname");
  });
  test("the production pipeline deploys notify-push without JWT verification (it authenticates its scheduler with its own secret)", () => {
    const wf = readFileSync(join(ROOT, ".github/workflows/db-migrate.yml"), "utf8");
    expect(wf).toMatch(/supabase functions deploy notify-push [^\n]*--use-api --no-verify-jwt/);
    expect(wf).toMatch(/for fn in account-delete ai-assist company-admin-invite emergency-dispatch;/); // others keep JWT verification
  });
  test("the existing emergency and voice functions are untouched by this change", () => {
    for (const f of ["emergency-dispatch", "worker-voice-push"]) expect(readFileSync(join(ROOT, `supabase/functions/${f}/index.ts`), "utf8")).not.toContain("notify-push");
  });
});

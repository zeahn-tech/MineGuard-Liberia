// ---------------------------------------------------------------------------
// General push dispatcher logic (pure; the Edge Function wires the real sender). Migrations 0063 + 0072.
//
// The payload is CONTENT-FREE: {"v":1,"t":"gn","c":"<category>"}. It carries no name, company, site, report, id or
// free text. The device maps the category to FIXED wording and a FIXED route (public/sw.js); the claim function has
// already re-checked the account, the preference and that the in-app notification is still pending.
// ---------------------------------------------------------------------------
import { classifyPushStatus, endpointAllowed } from "../emergency/dispatch.ts";

/** The fifteen approved categories (must equal public.mg_push_categories()). Anything else is never sent. */
export const GENERAL_PUSH_CATEGORIES = [
  "company_invitation", "company_join_request", "join_decision", "membership_decision", "role_change",
  "company_status", "site_status", "ca_deadline", "ca_decision", "inspection_assignment",
  "inspection_decision", "ministry_notice", "help_ticket", "export_ready", "jsa_review",
] as const;
export type GeneralPushCategory = (typeof GENERAL_PUSH_CATEGORIES)[number];

export const GENERAL_PUSH_PAYLOAD_VERSION = 1;
export function generalPushPayload(category: string): string | null {
  return (GENERAL_PUSH_CATEGORIES as readonly string[]).includes(category)
    ? JSON.stringify({ v: GENERAL_PUSH_PAYLOAD_VERSION, t: "gn", c: category })
    : null;
}

export interface GeneralClaimed { delivery_id: string; category: string; endpoint: string; p256dh: string; auth: string; lease_id: string }
export interface GeneralPushDeps {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  service: { rpc(fn: string, args?: Record<string, unknown>): any };
  sender: ((sub: { endpoint: string; p256dh: string; auth: string }, payload: string) => Promise<{ status: number }>) | null;
  /** wall-clock budget; claimed rows not reached are handed back WITHOUT using an attempt */
  deadlineMs?: number;
  now?: () => number;
}
export interface GeneralPushResult { status: number; body: Record<string, unknown> }

/** Thresholds that turn the queue statistics into a visible warning (log line + `alerts` in the response). */
export const MONITOR = { oldestPendingSeconds: 15 * 60, failedLast24h: 20 } as const;
export function queueAlerts(stats: { oldest_pending_seconds?: number | null; failed_last_24h?: number | null; rate_limited_pending?: number | null } | null | undefined): string[] {
  const out: string[] = [];
  if (!stats) return ["queue statistics unavailable"];
  if ((stats.oldest_pending_seconds ?? 0) > MONITOR.oldestPendingSeconds) out.push("oldest pending message is waiting more than 15 minutes");
  if ((stats.failed_last_24h ?? 0) > MONITOR.failedLast24h) out.push("many messages failed in the last 24 hours");
  return out;
}

export async function handleGeneralPushSweep(deps: GeneralPushDeps): Promise<GeneralPushResult> {
  const now = deps.now ?? Date.now;
  const deadline = now() + (deps.deadlineMs ?? 40_000);
  const claimed = await deps.service.rpc("mg_push_claim", { p_limit: 100 });
  if (claimed.error) return { status: 500, body: { ok: false, error: "CLAIM_FAILED" } };
  const rows = (claimed.data ?? []) as GeneralClaimed[];
  const out = { sent: 0, expired: 0, retry: 0, failed: 0, released: 0 };
  const record = (r: GeneralClaimed, state: string, detail: string) =>
    deps.service.rpc("mg_push_record", { p_delivery: r.delivery_id, p_state: state, p_detail: detail, p_lease: r.lease_id });

  for (const r of rows) {
    // not configured or out of time: hand the delivery back without using up an attempt
    if (!deps.sender) { await record(r, "release", "push is not configured on the server"); out.released++; continue; }
    if (now() > deadline) { await record(r, "release", "worker out of time"); out.released++; continue; }
    const payload = generalPushPayload(r.category);
    if (!payload) { await record(r, "service_rejected", "unknown category"); out.failed++; continue; }
    if (!endpointAllowed(r.endpoint)) { await record(r, "service_rejected", "endpoint rejected"); out.failed++; continue; }
    let status = 0;
    try { status = (await deps.sender({ endpoint: r.endpoint, p256dh: r.p256dh, auth: r.auth }, payload)).status; } catch { status = 0; }
    const c = classifyPushStatus(status);
    if (c === "accepted") { await record(r, "service_accepted", `accepted ${status}`); out.sent++; }
    else if (c === "expired") { await record(r, "subscription_expired", `subscription gone ${status}`); out.expired++; }
    else if (c === "retry") { await record(r, "retry", `retry later (${status})`); out.retry++; }
    else { await record(r, "service_rejected", `rejected ${status}`); out.failed++; }
  }

  // housekeeping and monitoring never block delivery
  let alerts: string[] = [];
  let stats: unknown = null;
  try {
    await deps.service.rpc("mg_push_prune", { p_days: 30 });
    const s = await deps.service.rpc("mg_push_queue_stats");
    stats = s?.data ?? null;
    alerts = queueAlerts(s?.data);
  } catch { alerts = ["queue statistics unavailable"]; }
  return { status: 200, body: { ok: true, claimed: rows.length, ...out, queue: stats, alerts } };
}

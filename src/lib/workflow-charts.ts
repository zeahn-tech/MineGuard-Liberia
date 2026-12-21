// ---------------------------------------------------------------------------
// WORKFLOW CHART DATA — pure aggregation over rows the pages already load
// (inspection assignments, inspections, emergency alert list, site requests).
// Nothing here reads anything new, so scope/RLS is unchanged. Every function
// is pure and takes `now` so it is testable and never reads the clock itself.
// ---------------------------------------------------------------------------
import type { InspectionAssignment, InspectionStatus, SiteRequest } from "./types";
import { isAssignmentOverdue } from "./types";
import type { AlertStatus, ListedAlert, Severity as AlertSeverity } from "./emergency";

const DAY = 24 * 60 * 60 * 1000;

export interface CountRow { key: string; label: string; value: number }

/** Assignment state shown to people: an open assignment past its date is "overdue". */
export function assignmentStateCounts(assignments: Pick<InspectionAssignment, "status" | "dueAt">[], now: number): CountRow[] {
  let open = 0, overdue = 0, completed = 0, cancelled = 0;
  for (const a of assignments) {
    if (a.status === "completed") completed++;
    else if (a.status === "cancelled") cancelled++;
    else if (isAssignmentOverdue(a, now)) overdue++;
    else open++;
  }
  return [
    { key: "open", label: "Open, on time", value: open },
    { key: "overdue", label: "Overdue", value: overdue },
    { key: "completed", label: "Completed", value: completed },
    { key: "cancelled", label: "Cancelled", value: cancelled },
  ];
}

/** Inspections by review outcome, in workflow order. Drafts are included so the scale is honest. */
export function inspectionOutcomeCounts(
  inspections: { status: InspectionStatus; revisionNumber?: number }[],
): CountRow[] {
  const by: Record<InspectionStatus, number> = { draft: 0, submitted: 0, under_review: 0, approved: 0, rejected: 0 };
  for (const i of inspections) if (i.status in by) by[i.status]++;
  const revisions = inspections.filter((i) => (i.revisionNumber ?? 1) > 1).length;
  return [
    { key: "draft", label: "Draft", value: by.draft },
    { key: "submitted", label: "Submitted", value: by.submitted },
    { key: "under_review", label: "Under review", value: by.under_review },
    { key: "approved", label: "Approved", value: by.approved },
    { key: "rejected", label: "Rejected", value: by.rejected },
    { key: "revisions", label: "Revisions (of the above)", value: revisions },
  ];
}

export interface TurnaroundSummary { count: number; averageDays: number | null; medianDays: number | null }

/** Days from an assignment being created to it being completed, for completed assignments. */
export function assignmentTurnaround(assignments: Pick<InspectionAssignment, "status" | "createdAt" | "completedAt">[]): TurnaroundSummary {
  const days = assignments
    .filter((a) => a.status === "completed" && typeof a.completedAt === "number" && a.completedAt >= a.createdAt)
    .map((a) => ((a.completedAt as number) - a.createdAt) / DAY)
    .sort((x, y) => x - y);
  if (days.length === 0) return { count: 0, averageDays: null, medianDays: null };
  const avg = days.reduce((n, d) => n + d, 0) / days.length;
  const mid = Math.floor(days.length / 2);
  const med = days.length % 2 ? days[mid] : (days[mid - 1] + days[mid]) / 2;
  return { count: days.length, averageDays: Math.round(avg * 10) / 10, medianDays: Math.round(med * 10) / 10 };
}

/** Counts per bucket of days-to-complete: same day, 1–3, 4–7, 8–14, 15+. */
export function turnaroundBuckets(assignments: Pick<InspectionAssignment, "status" | "createdAt" | "completedAt">[]): CountRow[] {
  const b = [
    { key: "d0", label: "Same day", value: 0 },
    { key: "d1", label: "1–3 days", value: 0 },
    { key: "d4", label: "4–7 days", value: 0 },
    { key: "d8", label: "8–14 days", value: 0 },
    { key: "d15", label: "15+ days", value: 0 },
  ];
  for (const a of assignments) {
    if (a.status !== "completed" || typeof a.completedAt !== "number" || a.completedAt < a.createdAt) continue;
    const d = (a.completedAt - a.createdAt) / DAY;
    b[d < 1 ? 0 : d < 4 ? 1 : d < 8 ? 2 : d < 15 ? 3 : 4].value++;
  }
  return b;
}

export const ALERT_SEVERITY_ORDER: AlertSeverity[] = ["advisory", "warning", "critical"];
export const ALERT_STATUS_ORDER: AlertStatus[] = ["draft", "active", "resolved", "cancelled"];
const prettify = (s: string) => s[0].toUpperCase() + s.slice(1);

export function alertSeverityCounts(alerts: Pick<ListedAlert, "severity">[]): CountRow[] {
  return ALERT_SEVERITY_ORDER.map((s) => ({ key: s, label: prettify(s), value: alerts.filter((a) => a.severity === s).length }));
}
export function alertStatusCounts(alerts: Pick<ListedAlert, "status">[]): CountRow[] {
  return ALERT_STATUS_ORDER.map((s) => ({ key: s, label: prettify(s), value: alerts.filter((a) => a.status === s).length }));
}

/** Alerts created per week for the last `weeks` weeks (oldest first), split by severity. */
export function alertsByWeek(alerts: Pick<ListedAlert, "created_at" | "severity">[], now: number, weeks = 8) {
  const WEEK = 7 * DAY;
  const out = Array.from({ length: weeks }, (_, i) => {
    const start = now - (weeks - i) * WEEK;
    const d = new Date(start);
    return { label: `${d.getUTCDate()}/${d.getUTCMonth() + 1}`, start, advisory: 0, warning: 0, critical: 0 };
  });
  for (const a of alerts) {
    const t = Date.parse(a.created_at);
    if (!Number.isFinite(t) || t > now) continue;
    const idx = Math.floor((t - (now - weeks * WEEK)) / WEEK);
    if (idx < 0 || idx >= weeks) continue;
    out[idx][a.severity as AlertSeverity]++;
  }
  return out.map(({ start: _s, ...rest }) => rest);
}

export function siteRequestStatusCounts(requests: Pick<SiteRequest, "status">[]): CountRow[] {
  const order: SiteRequest["status"][] = ["pending", "approved", "rejected", "cancelled"];
  return order.map((s) => ({ key: s, label: prettify(s), value: requests.filter((r) => r.status === s).length }));
}

/** County/position agreement of requested positions (migration 0070). Requests without a check count as unknown. */
export function sitePositionCheckCounts(requests: Pick<SiteRequest, "positionCheck">[]): CountRow[] {
  const labels: Record<string, string> = {
    match: "Position matches county", near: "Near the county border", mismatch: "Outside the chosen county", unknown: "Not checked",
  };
  return (["match", "near", "mismatch", "unknown"] as const).map((k) => ({
    key: k, label: labels[k], value: requests.filter((r) => (r.positionCheck ?? "unknown") === k).length,
  }));
}

export interface JsaLite { status: "draft" | "submitted" | "approved" | "rejected"; auto_approved?: boolean }

/** JSAs by review state, in workflow order. */
export function jsaStatusCounts(jsas: Pick<JsaLite, "status">[]): CountRow[] {
  const order: [JsaLite["status"], string][] = [["draft", "Draft"], ["submitted", "Awaiting review"], ["approved", "Approved"], ["rejected", "Rejected"]];
  return order.map(([k, label]) => ({ key: k, label, value: jsas.filter((j) => j.status === k).length }));
}

/** How approved JSAs were approved: reviewed by a different person, or automatically (site manager / safety officer, 0076). */
export function jsaApprovalRoute(jsas: JsaLite[]): CountRow[] {
  const approved = jsas.filter((j) => j.status === "approved");
  const auto = approved.filter((j) => j.auto_approved).length;
  return [
    { key: "reviewed", label: "Reviewed by another person", value: approved.length - auto },
    { key: "auto", label: "Approved automatically", value: auto },
  ];
}

/** One account type's reach (migration 0117). Not reachable = accounts - signedIn - signedOutOnly. */
export interface PushTypeCounts { accounts: number; signedIn: number; signedOutOnly: number }
export type PushAccountType = "ministry" | "company" | "public";
export type PushByType = Record<PushAccountType, PushTypeCounts>;
export const PUSH_ACCOUNT_TYPES: { key: PushAccountType; label: string }[] = [
  { key: "ministry", label: "Ministry staff" },
  { key: "company", label: "Company users" },
  { key: "public", label: "Public accounts" },
];

export interface PushAdoptionSummary {
  users: number;
  reachableUsers: number;
  signedInUsers: number;
  signedOutOnlyUsers: number;
  personalDevices: number;
  sharedDevices: number;
  /** Present once migration 0117 is applied; the screen falls back to the single all-accounts chart without it. */
  byType?: PushByType;
}
const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);

/** Parses the migration-0117 response; anything unexpected becomes undefined so the single chart is shown instead. */
export function parsePushByType(raw: unknown): PushByType | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const r = raw as Record<string, unknown>;
  const out = {} as PushByType;
  for (const { key } of PUSH_ACCOUNT_TYPES) {
    const t = r[key];
    if (!t || typeof t !== "object") return undefined;
    const c = t as Record<string, unknown>;
    if (typeof c.accounts !== "number") return undefined;
    const accounts = n(c.accounts);
    const signedIn = Math.min(n(c.signed_in), accounts);
    out[key] = { accounts, signedIn, signedOutOnly: Math.min(n(c.signed_out_only), accounts - signedIn) };
  }
  return out;
}

/** Parses the migration-0099 response; anything unexpected becomes null so no chart is drawn from guesswork. */
export function parsePushAdoption(raw: unknown): PushAdoptionSummary | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.users !== "number") return null;
  return {
    users: n(r.users), reachableUsers: n(r.reachable_users), signedInUsers: n(r.signed_in_users),
    signedOutOnlyUsers: n(r.signed_out_only_users), personalDevices: n(r.personal_devices), sharedDevices: n(r.shared_devices),
  };
}

/** All three types added together: the totals the donut shows once the split is available. */
export function pushTotalsFromTypes(t: PushByType): { users: number; signedIn: number; signedOutOnly: number } {
  let users = 0, signedIn = 0, signedOutOnly = 0;
  for (const { key } of PUSH_ACCOUNT_TYPES) { users += t[key].accounts; signedIn += t[key].signedIn; signedOutOnly += t[key].signedOutOnly; }
  return { users, signedIn, signedOutOnly };
}

/** One row per account type with the three reach counts; they add up to `accounts`. Types with no accounts are dropped. */
export function pushTypeRows(t: PushByType): { key: PushAccountType; label: string; accounts: number; signedIn: number; signedOutOnly: number; notReachable: number }[] {
  return PUSH_ACCOUNT_TYPES.filter(({ key }) => t[key].accounts > 0).map(({ key, label }) => {
    const c = t[key];
    return { key, label, accounts: c.accounts, signedIn: c.signedIn, signedOutOnly: c.signedOutOnly, notReachable: c.accounts - c.signedIn - c.signedOutOnly };
  });
}

/** The trust chart only helps when at least one device is shared; with none, it would be a single bar. */
export const showDeviceTrustChart = (s: Pick<PushAdoptionSummary, "sharedDevices">): boolean => s.sharedDevices > 0;

/** Everyone with an account, split by whether a notification can reach them. Parts add up to `users`. */
export function pushReachSlices(s: PushAdoptionSummary): CountRow[] {
  const signedIn = Math.min(s.signedInUsers, s.users);
  const signedOut = Math.min(s.signedOutOnlyUsers, Math.max(0, s.users - signedIn));
  return [
    { key: "signedIn", label: "Reachable, signed in", value: signedIn },
    { key: "signedOut", label: "Reachable, signed out only", value: signedOut },
    { key: "none", label: "Not reachable", value: Math.max(0, s.users - signedIn - signedOut) },
  ];
}

export interface NoticeReadRow { key: string; label: string; value: number; read: number; recipients: number }

/** Read rate (percent of recipients) for the most recent notices, newest first. Counts only; nobody is named. */
export function noticeReadRows(
  notices: { id: string; title: string; recipientCount: number; readCount: number; sentAt: number }[],
  limit = 8,
): NoticeReadRow[] {
  return [...notices]
    .filter((n) => n.recipientCount > 0)
    .sort((a, b) => b.sentAt - a.sentAt)
    .slice(0, limit)
    .map((n) => {
      const read = Math.max(0, Math.min(n.readCount, n.recipientCount));
      const title = n.title.length > 28 ? `${n.title.slice(0, 27)}…` : n.title;
      return { key: n.id, label: title, value: Math.round((read / n.recipientCount) * 100), read, recipients: n.recipientCount };
    });
}

export interface AlertCountsLite {
  audience: number; acknowledged_current: number; acknowledged_earlier_revision: number;
  push_service_accepted: number; push_queued: number; push_failed_or_expired: number;
  no_push_subscription: number; push_signed_out?: number;
}

/** Who has responded to the current version. The three parts always add up to the audience. */
export function alertResponseSlices(c: AlertCountsLite): CountRow[] {
  const audience = Math.max(0, c.audience);
  const current = Math.min(Math.max(0, c.acknowledged_current), audience);
  const earlier = Math.min(Math.max(0, c.acknowledged_earlier_revision), audience - current);
  return [
    { key: "current", label: "Acknowledged this version", value: current },
    { key: "earlier", label: "Acknowledged an earlier version", value: earlier },
    { key: "none", label: "Not yet acknowledged", value: audience - current - earlier },
  ];
}

/** Push delivery states as reported by the push service (accepted is not proof it reached the device). */
export function alertPushRows(c: AlertCountsLite): CountRow[] {
  return [
    { key: "accepted", label: "Accepted by push service", value: c.push_service_accepted },
    { key: "queued", label: "Waiting to send", value: c.push_queued },
    { key: "failed", label: "Failed or expired", value: c.push_failed_or_expired },
    { key: "signedOut", label: "Signed out (generic alert)", value: c.push_signed_out ?? 0 },
    { key: "none", label: "No push registration", value: c.no_push_subscription },
  ];
}

/** Audit entries per day for the last `days` days (oldest first), UTC days. */
export function auditByDay(entries: { createdAt: number }[], now: number, days = 14) {
  const start = Math.floor(now / DAY) * DAY - (days - 1) * DAY;
  const out = Array.from({ length: days }, (_, i) => {
    const d = new Date(start + i * DAY);
    return { label: `${d.getUTCDate()}/${d.getUTCMonth() + 1}`, entries: 0 };
  });
  for (const e of entries) {
    const idx = Math.floor((e.createdAt - start) / DAY);
    if (idx >= 0 && idx < days && e.createdAt <= now) out[idx].entries++;
  }
  return out;
}

/** The most frequent actions, most frequent first (ties by name). */
export function auditTopActions(entries: { action: string }[], limit = 6): CountRow[] {
  const m = new Map<string, number>();
  for (const e of entries) m.set(e.action, (m.get(e.action) ?? 0) + 1);
  return [...m.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([k, v]) => ({ key: k, label: k.replace(/[._]/g, " ").replace(/^./, (c) => c.toUpperCase()), value: v }));
}

export function companyStatusCounts(companies: { status: "pending_review" | "approved" | "suspended" | "deactivated" }[]): CountRow[] {
  const order: [string, string][] = [["pending_review", "Pending review"], ["approved", "Approved"], ["suspended", "Suspended"], ["deactivated", "Deactivated"]];
  return order.map(([k, label]) => ({ key: k, label, value: companies.filter((c) => c.status === k).length }));
}

export interface AuditActivity { total: number; days: { label: string; entries: number }[]; actions: CountRow[] }

const actionLabel = (a: string) => a.replace(/[._]/g, " ").replace(/^./, (c) => c.toUpperCase());

/** The same summary as mg_audit_activity, from entries already read. */
export function auditActivityFrom(entries: { createdAt: number; action: string }[], now: number): AuditActivity {
  const days = auditByDay(entries, now);
  const first = Math.floor(now / DAY) * DAY - 13 * DAY;
  const inWindow = entries.filter((e) => e.createdAt >= first && e.createdAt <= now);
  return { total: inWindow.length, days, actions: auditTopActions(inWindow) };
}

/** Parses the migration-0110 response; anything unexpected becomes null so nothing is drawn from guesswork. */
export function parseAuditActivity(raw: unknown): AuditActivity | null {
  const r = raw as { total?: unknown; days?: unknown; actions?: unknown } | null;
  if (!r || typeof r.total !== "number" || !Array.isArray(r.days) || !Array.isArray(r.actions)) return null;
  return {
    total: r.total,
    days: (r.days as { day: string; entries: number }[]).map((d) => ({ label: `${Number(d.day.slice(8, 10))}/${Number(d.day.slice(5, 7))}`, entries: d.entries })),
    actions: (r.actions as { action: string; n: number }[]).map((a) => ({ key: a.action, label: actionLabel(a.action), value: a.n })),
  };
}

// ---------------------------------------------------------------------------
// OPERATOR SAFETY ANALYTICS — pure aggregation over records the signed-in
// company administrator can already read (RLS-scoped incidents and JSAs).
// No new data path: nothing here can reveal another company's records.
// ---------------------------------------------------------------------------
import type { Incident } from "@/lib/types";
import { deathsOf } from "@/lib/incident-rules";

export const SEVERITY_ORDER = ["critical", "high", "medium", "low"] as const;
export const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export interface IncidentLite {
  severity: Incident["severity"];
  siteName?: string;
  /** Site id and code let two sites with the same name stay separate bars. */
  siteId?: string;
  siteCode?: string;
  type?: Incident["type"];
  status?: Incident["status"];
  fatalities?: number;
  injured?: number;
  occurredAt: number;
  reportedById: string;
}
export interface JsaLite {
  prepared_by: string;
  created_at: string;
  submitted_at: string | null;
}
export interface Member {
  userId: string;
  name: string | null;
}
export interface ReporterRow {
  userId: string;
  name: string;
  reports: number;
  jsas: number;
  lastActive: number;
}

export function bySeverity(incidents: IncidentLite[]) {
  return SEVERITY_ORDER.map((severity) => ({
    severity,
    count: incidents.filter((i) => i.severity === severity).length,
  }));
}

export function byLocation(incidents: IncidentLite[]) {
  const groups = new Map<string, { name: string; code?: string; count: number }>();
  for (const i of incidents) {
    const name = i.siteName?.trim() || "Unknown site";
    const key = i.siteId ?? `name:${name}`;
    const g = groups.get(key);
    if (g) g.count += 1;
    else groups.set(key, { name, code: i.siteCode, count: 1 });
  }
  // Two different sites can share a name; add the site code so their bars stay distinguishable.
  const nameUses = new Map<string, number>();
  for (const g of groups.values()) nameUses.set(g.name, (nameUses.get(g.name) ?? 0) + 1);
  return [...groups.values()]
    .map((g) => ({
      location: (nameUses.get(g.name) ?? 0) > 1 && g.code ? `${g.name} (${g.code})` : g.name,
      count: g.count,
    }))
    .sort((a, b) => b.count - a.count || a.location.localeCompare(b.location));
}

/** Incidents in the calendar month of `now`, counted per weekday (local time). */
export function byWeekdayThisMonth(incidents: IncidentLite[], now: number) {
  const ref = new Date(now);
  const counts = WEEKDAYS.map((day) => ({ day, count: 0 }));
  for (const i of incidents) {
    const d = new Date(i.occurredAt);
    if (d.getFullYear() === ref.getFullYear() && d.getMonth() === ref.getMonth()) {
      counts[d.getDay()].count += 1;
    }
  }
  return counts;
}

export function topReporters(
  incidents: IncidentLite[],
  jsas: JsaLite[],
  members: Member[],
  limit = 10,
): ReporterRow[] {
  const names = new Map(members.map((m) => [m.userId, m.name?.trim() || "Team member"]));
  const rows = new Map<string, ReporterRow>();
  const row = (id: string): ReporterRow => {
    let r = rows.get(id);
    if (!r) {
      r = { userId: id, name: names.get(id) ?? "Team member", reports: 0, jsas: 0, lastActive: 0 };
      rows.set(id, r);
    }
    return r;
  };
  for (const i of incidents) {
    const r = row(i.reportedById);
    r.reports += 1;
    r.lastActive = Math.max(r.lastActive, i.occurredAt);
  }
  for (const j of jsas) {
    const r = row(j.prepared_by);
    r.jsas += 1;
    const t = Date.parse(j.submitted_at ?? j.created_at);
    if (!Number.isNaN(t)) r.lastActive = Math.max(r.lastActive, t);
  }
  return [...rows.values()]
    .sort((a, b) => b.reports + b.jsas - (a.reports + a.jsas) || b.lastActive - a.lastActive)
    .slice(0, limit);
}

// ---------------------------------------------------------------------------
// PERIODS AND TIME BUCKETS — every time-based chart uses the same window, in the viewer's local
// time, with empty buckets kept (as zeros) so a quiet week shows as a quiet week, not a gap.
// ---------------------------------------------------------------------------
export const DAY_MS = 86_400_000;
export type PeriodKey = "30d" | "90d" | "12m" | "all";
export type Bucket = "day" | "week" | "month" | "year";
export const PERIODS: { key: PeriodKey; label: string }[] = [
  { key: "30d", label: "Last 30 days" },
  { key: "90d", label: "Last 90 days" },
  { key: "12m", label: "Last 12 months" },
  { key: "all", label: "All time" },
];
/** Past this many months, "All time" is grouped by year so nothing is left out. */
export const MAX_MONTH_BUCKETS = 36;
/** ...and the fewest it draws, so a young company does not get a one-bar chart. */
export const MIN_ALL_TIME_MONTHS = 6;

export const periodLabel = (key: PeriodKey) => PERIODS.find((p) => p.key === key)?.label ?? key;
export const bucketFor = (key: PeriodKey): Bucket => (key === "30d" ? "day" : key === "90d" ? "week" : "month");

/** Start of the window in ms, or null for "all time". */
export function periodStart(now: number, key: PeriodKey): number | null {
  if (key === "30d") return now - 30 * DAY_MS;
  if (key === "90d") return now - 90 * DAY_MS;
  if (key === "12m") return now - 365 * DAY_MS;
  return null;
}

export function inPeriod(t: number, now: number, key: PeriodKey): boolean {
  if (!Number.isFinite(t) || t > now) return false;
  const start = periodStart(now, key);
  return start === null || t >= start;
}

/** First instant (local time) of the bucket holding `t`. Weeks start on Monday. */
export function bucketStart(t: number, bucket: Bucket): number {
  const d = new Date(t);
  if (bucket === "year") return new Date(d.getFullYear(), 0, 1).getTime();
  if (bucket === "month") return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
  const day = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  if (bucket === "week") day.setDate(day.getDate() - ((day.getDay() + 6) % 7));
  return day.getTime();
}

function nextBucket(start: number, bucket: Bucket): number {
  const d = new Date(start);
  if (bucket === "year") return new Date(d.getFullYear() + 1, 0, 1).getTime();
  if (bucket === "month") return new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + (bucket === "week" ? 7 : 1)).getTime();
}

export function bucketLabel(start: number, bucket: Bucket): string {
  const d = new Date(start);
  if (bucket === "year") return String(d.getFullYear());
  if (bucket === "month") return d.toLocaleDateString(undefined, { month: "short", year: "2-digit" });
  return d.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

/** Every bucket start from the window's start (or `earliest` for all time) up to `now`. */
export function bucketStarts(now: number, key: PeriodKey, earliest?: number): { bucket: Bucket; starts: number[] } {
  let bucket = bucketFor(key);
  let from = periodStart(now, key) ?? earliest ?? now;
  if (key === "all") {
    const n = new Date(now);
    from = Math.min(from, new Date(n.getFullYear(), n.getMonth() - (MIN_ALL_TIME_MONTHS - 1), 1).getTime());
    const first = new Date(from);
    if ((n.getFullYear() - first.getFullYear()) * 12 + n.getMonth() - first.getMonth() + 1 > MAX_MONTH_BUCKETS) bucket = "year";
  }
  const starts: number[] = [];
  for (let s = bucketStart(Math.min(from, now), bucket); s <= now; s = nextBucket(s, bucket)) starts.push(s);
  return { bucket, starts };
}

/** Axis labels for a window: a first bucket that began before the window is marked as partial. */
function windowLabel(start: number, bucket: Bucket, now: number, key: PeriodKey): string {
  const from = periodStart(now, key);
  return from !== null && start < from ? `${bucketLabel(start, bucket)} (part)` : bucketLabel(start, bucket);
}

const prettify = (k: string) => (k ? k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : k);

// ---------------------------------------------------------------------------
// INCIDENTS
// ---------------------------------------------------------------------------
export function incidentsInPeriod<T extends { occurredAt: number }>(incidents: T[], now: number, key: PeriodKey): T[] {
  return incidents.filter((i) => inPeriod(i.occurredAt, now, key));
}

export interface IncidentPoint {
  t: number;
  label: string;
  /** Every incident, near misses included. */
  incidents: number;
  /** Near misses (nothing was harmed). */
  nearMisses: number;
  /** Everything else — what actually happened. */
  otherIncidents: number;
  fatalities: number;
  injured: number;
}

/** Incidents per time bucket, with near misses, fatalities and injuries, empty buckets kept. */
export function incidentsOverTime(incidents: IncidentLite[], now: number, key: PeriodKey) {
  const inWin = incidentsInPeriod(incidents, now, key);
  const earliest = inWin.reduce((m, i) => Math.min(m, i.occurredAt), now);
  const { bucket, starts } = bucketStarts(now, key, earliest);
  const points = new Map<number, IncidentPoint>(
    starts.map((t) => [t, { t, label: windowLabel(t, bucket, now, key), incidents: 0, nearMisses: 0, otherIncidents: 0, fatalities: 0, injured: 0 }]),
  );
  for (const i of inWin) {
    const p = points.get(bucketStart(i.occurredAt, bucket));
    if (!p) continue; // older than the 36-month window of "All time"
    p.incidents += 1;
    if (i.type === "near_miss") p.nearMisses += 1;
    else p.otherIncidents += 1;
    p.fatalities += deathsOf(i);
    p.injured += Math.max(0, Number(i.injured) || 0);
  }
  return { bucket, points: starts.map((t) => points.get(t)!) };
}

export interface IncidentTotals {
  incidents: number;
  nearMisses: number;
  otherIncidents: number;
  fatalities: number;
  injured: number;
  /** Near misses per other incident; null when there are no other incidents (a ratio would mislead). */
  nearMissRatio: number | null;
}
export function incidentTotals(incidents: IncidentLite[], now: number, key: PeriodKey): IncidentTotals {
  const inWin = incidentsInPeriod(incidents, now, key);
  const t: IncidentTotals = { incidents: inWin.length, nearMisses: 0, otherIncidents: 0, fatalities: 0, injured: 0, nearMissRatio: null };
  for (const i of inWin) {
    if (i.type === "near_miss") t.nearMisses += 1;
    else t.otherIncidents += 1;
    t.fatalities += deathsOf(i);
    t.injured += Math.max(0, Number(i.injured) || 0);
  }
  t.nearMissRatio = t.otherIncidents > 0 ? Math.round((t.nearMisses / t.otherIncidents) * 10) / 10 : null;
  return t;
}

export interface CountRow { key: string; label: string; value: number }

/** Incidents by type, largest first. */
export function byType(incidents: IncidentLite[]): CountRow[] {
  const m = new Map<string, number>();
  for (const i of incidents) m.set(i.type ?? "other", (m.get(i.type ?? "other") ?? 0) + 1);
  return [...m.entries()]
    .map(([key, value]) => ({ key, label: prettify(key), value }))
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
}

export const INCIDENT_STATUS_ORDER = ["reported", "investigating", "closed"] as const;
/** Incidents by investigation status in workflow order; zeros kept so the stages stay comparable. */
export function byStatus(incidents: IncidentLite[]): CountRow[] {
  const m = new Map<string, number>();
  for (const i of incidents) if (i.status) m.set(i.status, (m.get(i.status) ?? 0) + 1);
  return INCIDENT_STATUS_ORDER.map((key) => ({ key, label: prettify(key), value: m.get(key) ?? 0 }));
}

/** Incidents per weekday inside the selected window (local time). */
export function byWeekdayInPeriod(incidents: IncidentLite[], now: number, key: PeriodKey) {
  const counts = WEEKDAYS.map((day) => ({ day, count: 0 }));
  for (const i of incidentsInPeriod(incidents, now, key)) counts[new Date(i.occurredAt).getDay()].count += 1;
  return counts;
}

// ---------------------------------------------------------------------------
// SITES
// ---------------------------------------------------------------------------
export interface SiteLite { id: string; name: string; code?: string }
export interface SiteRow {
  siteId: string;
  label: string;
  incidents: number;
  /** Corrective actions not yet verified or closed; null when the viewer cannot see them. */
  outstandingActions: number | null;
}

/** One row per company site: incidents in the window and outstanding corrective actions, busiest first. */
export function siteComparison(
  incidents: IncidentLite[],
  sites: SiteLite[],
  actions: { siteId: string; status: CaStatus }[] | null,
  now: number,
  key: PeriodKey,
  limit = 10,
): { rows: SiteRow[]; actionRows: SiteRow[]; totalSites: number; incidentSites: number; actionSites: number } {
  const counts = new Map<string, number>();
  for (const i of incidentsInPeriod(incidents, now, key)) if (i.siteId) counts.set(i.siteId, (counts.get(i.siteId) ?? 0) + 1);
  const open = new Map<string, number>();
  for (const a of actions ?? []) if (isOutstandingStatus(a.status)) open.set(a.siteId, (open.get(a.siteId) ?? 0) + 1);
  const uses = new Map<string, number>();
  for (const s of sites) uses.set(s.name, (uses.get(s.name) ?? 0) + 1);
  const rows = sites
    .map((s) => ({
      siteId: s.id,
      label: (uses.get(s.name) ?? 0) > 1 && s.code ? `${s.name} (${s.code})` : s.name,
      incidents: counts.get(s.id) ?? 0,
      outstandingActions: actions === null ? null : open.get(s.id) ?? 0,
    }))
    .sort((a, b) => b.incidents - a.incidents || (b.outstandingActions ?? 0) - (a.outstandingActions ?? 0) || a.label.localeCompare(b.label));
  const actionRows = rows
    .filter((r) => (r.outstandingActions ?? 0) > 0)
    .sort((a, b) => (b.outstandingActions ?? 0) - (a.outstandingActions ?? 0) || a.label.localeCompare(b.label));
  return {
    rows: rows.slice(0, limit),
    actionRows: actionRows.slice(0, limit),
    totalSites: rows.length,
    incidentSites: rows.filter((r) => r.incidents > 0).length,
    actionSites: actionRows.length,
  };
}

// ---------------------------------------------------------------------------
// FINDINGS
// ---------------------------------------------------------------------------
export function findingsBySeverity(findings: { severity: Incident["severity"] }[]): CountRow[] {
  return SEVERITY_ORDER.map((key) => ({ key, label: prettify(key), value: findings.filter((f) => f.severity === key).length }));
}
export const FINDING_STATUS_ORDER = ["open", "acknowledged", "resolved", "verified"] as const;
export function findingsByStatus(findings: { status: string }[]): CountRow[] {
  return FINDING_STATUS_ORDER.map((key) => ({ key, label: prettify(key), value: findings.filter((f) => f.status === key).length }));
}

// ---------------------------------------------------------------------------
// CORRECTIVE ACTIONS
// ---------------------------------------------------------------------------
export type CaStatus = "open" | "in_progress" | "submitted" | "verified" | "closed" | "escalated";
export interface CaLite { siteId?: string; status: CaStatus; dueAt: number; createdAt: number; closedAt?: number }
const isOutstandingStatus = (s: CaStatus) => s !== "verified" && s !== "closed";

export const CA_AGEING_BANDS = [
  { key: "notDue", label: "Not yet due" },
  { key: "d1_7", label: "1–7 days overdue" },
  { key: "d8_30", label: "8–30 days overdue" },
  { key: "d31", label: "Over 30 days overdue" },
] as const;

/** Outstanding corrective actions grouped by how far past their deadline they are. */
export function caAgeing(list: CaLite[], now: number): CountRow[] {
  const c = { notDue: 0, d1_7: 0, d8_30: 0, d31: 0 };
  for (const a of list) {
    if (!isOutstandingStatus(a.status) || a.status === "submitted") continue;
    const late = Math.floor((now - a.dueAt) / DAY_MS);
    if (a.dueAt >= now || late < 1) c.notDue += 1;
    else if (late <= 7) c.d1_7 += 1;
    else if (late <= 30) c.d8_30 += 1;
    else c.d31 += 1;
  }
  return CA_AGEING_BANDS.map((b) => ({ key: b.key, label: b.label, value: c[b.key] }));
}

export interface CaTrendPoint { t: number; label: string; backlog: number; pastDeadline: number }

/**
 * Corrective-action backlog at the END of each bucket: created by then and not yet verified or
 * closed, and how many of those were already past their deadline. Rebuilt from creation, deadline
 * and closing dates, so a late response (submitted, awaiting verification) still counts as backlog.
 */
export function caBacklogOverTime(list: CaLite[], now: number, key: PeriodKey): { bucket: Bucket; points: CaTrendPoint[] } {
  const earliest = list.reduce((m, a) => Math.min(m, a.createdAt), now);
  const { bucket, starts } = bucketStarts(now, key, earliest);
  const points = starts.map((t) => {
    const end = Math.min(nextBucket(t, bucket) - 1, now);
    let backlog = 0;
    let pastDeadline = 0;
    for (const a of list) {
      if (a.createdAt > end) continue;
      if (a.closedAt !== undefined && a.closedAt <= end) continue;
      backlog += 1;
      // Submission history is not stored, so "awaiting review" can only be excluded from the present point.
      if (a.dueAt < end && !(end === now && a.status === "submitted")) pastDeadline += 1;
    }
    return { t, label: windowLabel(t, bucket, now, key), backlog, pastDeadline };
  });
  return { bucket, points };
}

export interface TimeToClose { closed: number; averageDays: number | null; medianDays: number | null }
/** How long corrective actions took from being opened to being verified or closed. */
export function caTimeToClose(list: CaLite[]): TimeToClose {
  const days = list
    .filter((a) => (a.status === "verified" || a.status === "closed") && a.closedAt !== undefined && a.closedAt >= a.createdAt)
    .map((a) => ((a.closedAt as number) - a.createdAt) / DAY_MS)
    .sort((a, b) => a - b);
  if (days.length === 0) return { closed: 0, averageDays: null, medianDays: null };
  const round = (n: number) => Math.round(n * 10) / 10;
  const mid = Math.floor(days.length / 2);
  const median = days.length % 2 ? days[mid] : (days[mid - 1] + days[mid]) / 2;
  return { closed: days.length, averageDays: round(days.reduce((n, d) => n + d, 0) / days.length), medianDays: round(median) };
}

// ---------------------------------------------------------------------------
// JOB SAFETY ANALYSES
// ---------------------------------------------------------------------------
export interface JsaStat {
  status: "draft" | "submitted" | "approved" | "rejected";
  created_at: string;
  submitted_at: string | null;
  hazards?: { risk_level: string }[];
}
const jsaTime = (j: JsaStat) => Date.parse(j.submitted_at ?? j.created_at);

export function jsasInPeriod<T extends JsaStat>(jsas: T[], now: number, key: PeriodKey): T[] {
  return jsas.filter((j) => inPeriod(jsaTime(j), now, key));
}

export interface JsaPoint { t: number; label: string; draft: number; submitted: number; approved: number; rejected: number }
/** JSAs per time bucket by status (dated by when they were submitted, or created if still a draft). */
export function jsaOverTime(jsas: JsaStat[], now: number, key: PeriodKey): { bucket: Bucket; points: JsaPoint[] } {
  const inWin = jsasInPeriod(jsas, now, key);
  const earliest = inWin.reduce((m, j) => Math.min(m, jsaTime(j)), now);
  const { bucket, starts } = bucketStarts(now, key, earliest);
  const points = new Map<number, JsaPoint>(starts.map((t) => [t, { t, label: windowLabel(t, bucket, now, key), draft: 0, submitted: 0, approved: 0, rejected: 0 }]));
  for (const j of inWin) {
    const p = points.get(bucketStart(jsaTime(j), bucket));
    if (p) p[j.status] += 1;
  }
  return { bucket, points: starts.map((t) => points.get(t)!) };
}

/** Each JSA counted once, at the highest risk level among its hazards. */
export function jsaHighestRisk(jsas: JsaStat[]): CountRow[] {
  const m = { low: 0, medium: 0, high: 0, critical: 0 };
  for (const j of jsas) {
    let top = -1;
    for (const h of j.hazards ?? []) top = Math.max(top, SEVERITY_ORDER.length - 1 - SEVERITY_ORDER.indexOf(h.risk_level as (typeof SEVERITY_ORDER)[number]));
    if (top < 0 || top > 3) continue;
    m[(["low", "medium", "high", "critical"] as const)[top]] += 1;
  }
  return SEVERITY_ORDER.map((key) => ({ key, label: prettify(key), value: m[key] }));
}

// ---------------------------------------------------------------------------
// CSV — escaped for spreadsheets; a cell that starts with = + - @ is defused so it cannot run as a formula.
// ---------------------------------------------------------------------------
export function csvCell(v: unknown): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
export function toCsv(header: string[], rows: unknown[][]): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");
}

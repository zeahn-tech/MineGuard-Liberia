// ---------------------------------------------------------------------------
// NAV ATTENTION COUNTS — the small red number on a menu row ("Site Requests 3").
//
// The server (migration 0092, mg_nav_attention_counts) answers with one object of counts scoped by the caller's own
// row-level security. This file is the pure client side: which count belongs to which menu row, and how a count is shown.
// A count says HOW MANY items are waiting, never WHAT — it carries no record content.
// ---------------------------------------------------------------------------

export const NAV_ATTENTION_KEYS = [
  "companies",
  "site_requests",
  "inspections",
  "corrective_actions",
  "incidents",
  "emergency",
  "community",
  "feedback",
  "voice_ministry",
] as const;

export type NavAttentionKey = (typeof NAV_ATTENTION_KEYS)[number];
export type NavAttentionCounts = Record<NavAttentionKey, number>;

/** Menu row (route) → the count shown on it. Rows not listed here never show a badge. */
export const NAV_ATTENTION_BY_ROUTE: Readonly<Record<string, NavAttentionKey>> = {
  "/portal/companies": "companies",
  "/portal/site-requests": "site_requests",
  "/portal/inspections": "inspections",
  "/portal/corrective-actions": "corrective_actions",
  "/portal/incidents": "incidents",
  "/portal/emergency": "emergency",
  "/portal/community": "community",
  "/portal/feedback": "feedback",
  "/portal/voice-ministry": "voice_ministry",
};

/** The menu item whose "last opened" mark clears the company Site requests badge (nav_seen, migration 0094). */
export const SEEN_SITE_REQUESTS = "operator_site_requests";

export const BADGE_CAP = 99;

export const EMPTY_NAV_ATTENTION: NavAttentionCounts = Object.freeze(
  Object.fromEntries(NAV_ATTENTION_KEYS.map((k) => [k, 0])),
) as NavAttentionCounts;

/** Whatever the server sent → a complete, safe set of counts (whole numbers, never negative; unknown keys dropped). */
export function parseNavAttention(raw: unknown): NavAttentionCounts {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out = { ...EMPTY_NAV_ATTENTION };
  for (const k of NAV_ATTENTION_KEYS) {
    const n = Number(src[k]);
    out[k] = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }
  return out;
}

/** The text in the pill: nothing at 0, the number up to 99, then "99+". */
export function formatBadge(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "";
  return n > BADGE_CAP ? `${BADGE_CAP}+` : String(Math.floor(n));
}

/** Screen-reader wording for a row's badge. */
export function badgeLabel(n: number): string {
  if (!Number.isFinite(n) || n <= 0) return "";
  const shown = n > BADGE_CAP ? `more than ${BADGE_CAP}` : String(Math.floor(n));
  return `${shown} waiting`;
}

/** The count for one menu row (0 when the row has none). */
export function countForRoute(counts: NavAttentionCounts | undefined, to: string): number {
  const key = NAV_ATTENTION_BY_ROUTE[to];
  return key && counts ? counts[key] : 0;
}

/** Total across the rows that are actually in the menu — used for the dot on the mobile menu button. */
export function totalForRoutes(counts: NavAttentionCounts | undefined, routes: readonly string[]): number {
  return routes.reduce((sum, to) => sum + countForRoute(counts, to), 0);
}

// ---------------------------------------------------------------------------
// COMPANY (operator) PORTAL — migration 0094, mg_operator_nav_attention_counts()
// ---------------------------------------------------------------------------

export const OPERATOR_ATTENTION_KEYS = [
  "team",
  "findings",
  "corrective_actions",
  "emergency",
  "voice_review",
  "site_requests",
  "ministry_requests",
] as const;

export type OperatorAttentionKey = (typeof OPERATOR_ATTENTION_KEYS)[number];
export type OperatorAttentionCounts = Record<OperatorAttentionKey, number>;

/** Company menu row (route) → the count shown on it. */
export const OPERATOR_ATTENTION_BY_ROUTE: Readonly<Record<string, OperatorAttentionKey>> = {
  "/operate/team": "team",
  "/operate/findings": "findings",
  "/operate/corrective-actions": "corrective_actions",
  "/operate/emergency": "emergency",
  "/operate/voice-review": "voice_review",
  "/operate/site-requests": "site_requests",
  "/operate/ministry-requests": "ministry_requests",
};

export const EMPTY_OPERATOR_ATTENTION: OperatorAttentionCounts = Object.freeze(
  Object.fromEntries(OPERATOR_ATTENTION_KEYS.map((k) => [k, 0])),
) as OperatorAttentionCounts;

export function parseOperatorAttention(raw: unknown): OperatorAttentionCounts {
  const src = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out = { ...EMPTY_OPERATOR_ATTENTION };
  for (const k of OPERATOR_ATTENTION_KEYS) {
    const n = Number(src[k]);
    out[k] = Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  }
  return out;
}

export function operatorCountForRoute(counts: OperatorAttentionCounts | undefined, to: string): number {
  const key = OPERATOR_ATTENTION_BY_ROUTE[to];
  return key && counts ? counts[key] : 0;
}

export function operatorTotalForRoutes(counts: OperatorAttentionCounts | undefined, routes: readonly string[]): number {
  return routes.reduce((sum, to) => sum + operatorCountForRoute(counts, to), 0);
}

// ---------------------------------------------------------------------------
// COMPANY MENU — in-app notification counts on the rows they belong to
//
// Rows that have a server count above (team, findings, corrective actions, emergency, voice review, site requests, Ministry
// requests) keep it: it already counts the same waiting items, so adding the bell's unread items would count them twice.
// Every OTHER row shows how many UNREAD in-app notifications (the bell) point at that page — e.g. Ministry notices — so a
// notification never sits in the bell without its menu row showing it, as in the Ministry menu. Like every count here it says
// HOW MANY, never WHAT.
// ---------------------------------------------------------------------------

/** Just the path of a notification link: no query, no hash, no trailing slash. */
function linkPath(linkTo: string): string {
  const p = String(linkTo ?? "").split(/[?#]/)[0] ?? "";
  return p.length > 1 ? p.replace(/\/+$/, "") : p;
}

/**
 * Unread notifications → count per menu row. A notification belongs to the row whose route equals its link path, or the
 * longest row route that contains it (/operate/notices/123 → /operate/notices). Rows listed in `skip`, and the overview row
 * (which would collect everything), are left out.
 */
export function notificationCountsByRoute(
  notifs: ReadonlyArray<{ linkTo?: string | null; read?: boolean }> | undefined,
  routes: readonly string[],
  skip: ReadonlySet<string> = new Set(),
): Record<string, number> {
  const out: Record<string, number> = {};
  if (!Array.isArray(notifs)) return out;
  const candidates = routes
    .filter((r) => r.split("/").filter(Boolean).length >= 2 && !skip.has(r))
    .sort((a, b) => b.length - a.length);
  for (const n of notifs) {
    if (!n || n.read) continue;
    const path = linkPath(n.linkTo ?? "");
    const row = candidates.find((r) => path === r || path.startsWith(`${r}/`));
    if (row) out[row] = (out[row] ?? 0) + 1;
  }
  return out;
}

/** What each company menu row shows: the server count where there is one, otherwise the unread notifications for that page. */
export function operatorRowCounts(
  server: OperatorAttentionCounts | undefined,
  notifs: ReadonlyArray<{ linkTo?: string | null; kind?: string | null; read?: boolean }> | undefined,
  routes: readonly string[],
): Record<string, number> {
  const withServerCount = new Set(Object.keys(OPERATOR_ATTENTION_BY_ROUTE));
  const fromNotifs = notificationCountsByRoute(notifs, routes, withServerCount);
  const out: Record<string, number> = {};
  for (const to of routes) {
    const n =
      to === PROBLEM_REPORT_ROUTE ? problemReportCount(notifs)
      : withServerCount.has(to) ? operatorCountForRoute(server, to)
      : (fromNotifs[to] ?? 0);
    if (n > 0) out[to] = n;
  }
  return out;
}

// ---------------------------------------------------------------------------
// "REPORT A PROBLEM" ROW — new problem reports waiting for a developer (migration 0108, notification kind 'help_ticket')
//
// Only developers are ever notified of a new report, so for everyone else this is 0. The row's page is the report form; the
// developer inbox it links to (/developer/help) clears the count by marking those notifications read when it is opened.
// ---------------------------------------------------------------------------

export const PROBLEM_REPORT_ROUTE = "/help/report";

/** Unread 'help_ticket' notifications. */
export function problemReportCount(
  notifs: ReadonlyArray<{ kind?: string | null; read?: boolean }> | undefined,
): number {
  if (!Array.isArray(notifs)) return 0;
  return notifs.reduce((n, x) => (x && !x.read && x.kind === "help_ticket" ? n + 1 : n), 0);
}

/** What each Ministry (staff) menu row shows: its server count, and new problem reports on "Report a problem". */
export function staffRowCounts(
  server: NavAttentionCounts | undefined,
  notifs: ReadonlyArray<{ kind?: string | null; read?: boolean }> | undefined,
  routes: readonly string[],
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const to of routes) {
    const n = to === PROBLEM_REPORT_ROUTE ? problemReportCount(notifs) : countForRoute(server, to);
    if (n > 0) out[to] = n;
  }
  return out;
}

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

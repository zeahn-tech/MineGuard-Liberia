// ---------------------------------------------------------------------------
// SERVICE RATINGS (migration 0075) — pure helpers, no network and no DOM.
//
// A rating measures the SERVICE a person received (the Ministry's answer, how a report was
// handled, the platform itself). It is never a statement about a company's conduct and is
// never used for risk, triage or enforcement. The database enforces who may rate what; this file
// only shapes inputs and outputs for the screens.
// ---------------------------------------------------------------------------

export type RatingKind = "feedback_response" | "report_outcome" | "app";
export type HelpfulPage = "help" | "safety" | "glossary" | "notices" | "about";

export const RATING_KINDS: readonly RatingKind[] = ["feedback_response", "report_outcome", "app"];
export const HELPFUL_PAGES: readonly HelpfulPage[] = ["help", "safety", "glossary", "notices", "about"];

export const RATING_KIND_LABEL: Record<RatingKind, string> = {
  feedback_response: "Answers to feedback and questions",
  report_outcome: "Handling of community reports",
  app: "The platform itself",
};

export const HELPFUL_PAGE_LABEL: Record<HelpfulPage, string> = {
  help: "Help",
  safety: "Safety information",
  glossary: "Glossary",
  notices: "Notices",
  about: "About",
};

export const STAR_LABELS = ["Poor", "Fair", "Good", "Very good", "Excellent"] as const;

export const COMMENT_MAX = 500;
/** Smallest group the Ministry summary will describe (mirrors the database rule, migration 0075). */
export const MIN_GROUP = 5;

/** A report is finished (and so can be rated) once triage reached one of these. */
export const RATABLE_REPORT_STATUSES: readonly string[] = ["verified", "dismissed", "referred"];
/** A feedback message can be rated once the Ministry has written an answer. */
export const RATABLE_FEEDBACK_STATUSES: readonly string[] = ["answered", "closed"];

export const isReportRatable = (status: string): boolean => RATABLE_REPORT_STATUSES.includes(status);
export const isFeedbackRatable = (status: string, response?: string): boolean =>
  RATABLE_FEEDBACK_STATUSES.includes(status) && !!response && response.trim().length > 0;

export interface MyRating {
  kind: RatingKind;
  targetId?: string;
  score: number;
  comment?: string;
  updatedAt: number;
}

export function commentProblem(comment: string): string | undefined {
  const c = comment.trim();
  if (c.length > COMMENT_MAX) return `Use at most ${COMMENT_MAX} characters.`;
  if ((c.toLowerCase().match(/https?:\/\//g) ?? []).length > 2) return "Include at most two web links.";
  return undefined;
}

export function scoreProblem(score: number | null | undefined): string | undefined {
  if (!score || !Number.isInteger(score) || score < 1 || score > 5) return "Choose a rating from 1 to 5.";
  return undefined;
}

/** Look up a person's own rating for one item (target omitted for the platform rating). */
export function findMyRating(list: MyRating[] | undefined, kind: RatingKind, targetId?: string): MyRating | undefined {
  return list?.find((r) => r.kind === kind && (kind === "app" ? true : r.targetId === targetId));
}

export function mapMyRatings(rows: Array<Record<string, unknown>>): MyRating[] {
  return rows
    .filter((r) => RATING_KINDS.includes(r.kind as RatingKind))
    .map((r) => ({
      kind: r.kind as RatingKind,
      targetId: (r.target_id as string | null) ?? undefined,
      score: Number(r.score),
      comment: (r.comment as string | null) ?? undefined,
      updatedAt: Date.parse(r.updated_at as string),
    }));
}

// ---------------------------------------------------------------------------
// Ministry summary (mg_ratings_summary)
// ---------------------------------------------------------------------------

export interface RatingGroup {
  kind: RatingKind;
  count: number;
  /** null when the group is too small to describe (fewer than MIN_GROUP ratings). */
  average: number | null;
  /** 1..5 -> number of ratings; null when suppressed. */
  distribution: Record<"1" | "2" | "3" | "4" | "5", number> | null;
  previousAverage: number | null;
  suppressed: boolean;
}
export interface RatingComment {
  kind: RatingKind;
  score: number;
  comment: string;
  at: number;
}
export interface HelpfulCount {
  page: HelpfulPage;
  helpful: number;
  notHelpful: number;
}
export interface RatingsSummary {
  periodDays: number;
  minGroup: number;
  groups: RatingGroup[];
  comments: RatingComment[];
  helpful: HelpfulCount[];
}

type Json = Record<string, unknown>;
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export function mapRatingsSummary(raw: unknown): RatingsSummary {
  const d = (raw ?? {}) as Json;
  const kinds = (d.kinds ?? {}) as Record<string, Json>;
  const groups: RatingGroup[] = RATING_KINDS.map((kind) => {
    const g = kinds[kind] ?? {};
    return {
      kind,
      count: num(g.count) ?? 0,
      average: num(g.average),
      distribution: (g.distribution as RatingGroup["distribution"]) ?? null,
      previousAverage: num(g.previous_average),
      suppressed: g.suppressed !== false,
    };
  });
  const comments = ((d.comments ?? []) as Json[])
    .filter((c) => RATING_KINDS.includes(c.kind as RatingKind) && typeof c.comment === "string")
    .map((c) => ({
      kind: c.kind as RatingKind,
      score: Number(c.score),
      comment: c.comment as string,
      at: Date.parse(c.at as string),
    }))
    .sort((a, b) => b.at - a.at);
  const helpful = ((d.helpful ?? []) as Json[])
    .filter((h) => HELPFUL_PAGES.includes(h.page as HelpfulPage))
    .map((h) => ({ page: h.page as HelpfulPage, helpful: num(h.helpful) ?? 0, notHelpful: num(h.not_helpful) ?? 0 }));
  return {
    periodDays: num(d.period_days) ?? 90,
    minGroup: num(d.min_group) ?? MIN_GROUP,
    groups,
    comments,
    helpful,
  };
}

/** "Up 0.4" / "Down 0.2" / "No change" against the previous period, or undefined when there is nothing to compare. */
export function changeSincePrevious(g: RatingGroup): string | undefined {
  if (g.average === null || g.previousAverage === null) return undefined;
  const diff = Math.round((g.average - g.previousAverage) * 10) / 10;
  if (diff === 0) return "No change since the previous period";
  return `${diff > 0 ? "Up" : "Down"} ${Math.abs(diff).toFixed(1)} since the previous period`;
}

/** Share of helpful votes, or null when nobody has voted. */
export function helpfulShare(h: HelpfulCount): number | null {
  const total = h.helpful + h.notHelpful;
  return total === 0 ? null : Math.round((100 * h.helpful) / total);
}

// ---------------------------------------------------------------------------
// "Was this helpful?" — one vote per page per day per device. This is a courtesy to the visitor and
// keeps accidental double-taps out; it is NOT a security control (the server rate limits and the
// Ministry screen calls these figures indicative). Storage failures never break the page.
// ---------------------------------------------------------------------------

export interface KeyValueStore {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}
const helpfulKey = (page: HelpfulPage) => `mg.helpful.${page}`;
export const dayStamp = (now: number = Date.now()): string => new Date(now).toISOString().slice(0, 10);

export function hasVotedToday(page: HelpfulPage, store: KeyValueStore | null, now?: number): boolean {
  try {
    return store?.getItem(helpfulKey(page)) === dayStamp(now);
  } catch {
    return false;
  }
}
export function markVotedToday(page: HelpfulPage, store: KeyValueStore | null, now?: number): void {
  try {
    store?.setItem(helpfulKey(page), dayStamp(now));
  } catch {
    /* storage unavailable (private mode, quota): the vote still counts */
  }
}

/** The server's own sentence, without its machine prefix ("RATE_LIMITED: …"), for the toast. */
export function serverSentence(err: unknown, fallback: string): string {
  const msg = err instanceof Error ? err.message : "";
  const m = msg.match(/^[A-Z_]{4,}:\s*(.+)$/s);
  return m ? m[1].trim() : fallback;
}

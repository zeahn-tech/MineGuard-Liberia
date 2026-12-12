// ---------------------------------------------------------------------------
// MINISTRY NOTICES — pure helpers shared by the Ministry composer and the company inbox (migration 0095).
// The database is the authority on every rule below (it re-checks all of them); this file only lets the screen
// tell the person what is wrong BEFORE they press send, in plain words, and keeps the wording in one place.
// ---------------------------------------------------------------------------
import { COUNTIES } from "./counties";
import type { NoticeSeverity } from "./backend";

/** Must equal the CHECK constraints on public.ministry_notices (a test compares them with the migration). */
export const NOTICE_LIMITS = {
  titleMin: 3,
  titleMax: 150,
  bodyMin: 10,
  bodyMax: 1000,
  /** notices one sender may send per hour (enforced by the database) */
  perHour: 10,
} as const;

export const NOTICE_SEVERITIES: readonly { id: NoticeSeverity; label: string; help: string }[] = [
  { id: "info", label: "Information", help: "General information. No action needed from the company." },
  { id: "warning", label: "Important", help: "Companies should read it and act soon." },
  { id: "urgent", label: "Urgent", help: "Needs attention now. Use sparingly so it keeps its weight." },
];

export function severityLabel(s: string | null | undefined): string {
  return NOTICE_SEVERITIES.find((x) => x.id === s)?.label ?? "Information";
}

/** Maps a notice urgency onto the app-wide level colours (src/lib/severity.ts): Urgent red, Important amber, Information neutral. */
export function severityLevel(s: string | null | undefined): "critical" | "medium" | "low" {
  return s === "urgent" ? "critical" : s === "warning" ? "medium" : "low";
}

export interface NoticeDraft {
  title: string;
  body: string;
  severity: NoticeSeverity;
  /** empty = every county */
  counties: string[];
}

export type NoticeProblems = Partial<Record<"title" | "body" | "counties", string>>;

/** Everything wrong with a draft, in plain words. An empty object means it can be reviewed and sent. */
export function validateNotice(d: NoticeDraft): NoticeProblems {
  const out: NoticeProblems = {};
  const title = d.title.trim();
  const body = d.body.trim();
  if (title.length < NOTICE_LIMITS.titleMin) out.title = `Write a title of at least ${NOTICE_LIMITS.titleMin} characters.`;
  else if (title.length > NOTICE_LIMITS.titleMax) out.title = `The title can be at most ${NOTICE_LIMITS.titleMax} characters.`;
  if (body.length < NOTICE_LIMITS.bodyMin) out.body = `Write a message of at least ${NOTICE_LIMITS.bodyMin} characters.`;
  else if (body.length > NOTICE_LIMITS.bodyMax) out.body = `The message can be at most ${NOTICE_LIMITS.bodyMax} characters.`;
  if (d.counties.some((c) => !COUNTIES.includes(c))) out.counties = "Choose counties from the list.";
  return out;
}

/** "All counties" or "Bong, Nimba" / "Bong, Nimba and 2 more counties". */
export function audienceLabel(counties: readonly string[] | undefined | null): string {
  if (!counties || counties.length === 0 || counties.length === COUNTIES.length) return "All counties";
  if (counties.length <= 3) return counties.join(", ");
  return `${counties.slice(0, 2).join(", ")} and ${counties.length - 2} more counties`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** "12 administrators in 9 companies". */
export function reachLabel(companies: number, recipients: number): string {
  return `${plural(recipients, "administrator", "administrators")} in ${plural(companies, "company", "companies")}`;
}

/** "14 of 15 have read it". Counts only: the Ministry never sees who read a notice. */
export function readLabel(read: number, recipients: number): string {
  if (recipients <= 0) return "";
  const r = Math.max(0, Math.min(read, recipients));
  return `${r} of ${recipients} ${r === 1 && recipients === 1 ? "has" : "have"} read it`;
}

/** Plain-language explanation for a refusal from the database (messages begin with a fixed code). */
export function describeNoticeError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  if (/UNAUTHENTICATED/.test(raw)) return "Your session has ended. Sign in again, then send the notice.";
  if (/RATE_LIMITED/.test(raw)) return `You have reached the limit of ${NOTICE_LIMITS.perHour} notices an hour. Please wait and try again.`;
  if (/NO_RECIPIENTS/.test(raw)) return "No company administrator matches this audience, so nothing was sent.";
  if (/FORBIDDEN/.test(raw)) return "Only a Ministry administrator can send notices to companies.";
  if (/INVALID_INPUT: unknown county/.test(raw)) return "One of the selected counties is not recognised. Choose counties from the list.";
  if (/INVALID_INPUT/.test(raw)) return "The notice is not valid. Check the title and message and try again.";
  if (/DELIVERY_MISMATCH/.test(raw)) return "The notice could not be delivered to everyone, so nothing was sent. Please try again.";
  return "The notice could not be sent and nothing was delivered. Check your connection and try again.";
}

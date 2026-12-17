// ---------------------------------------------------------------------------
// LICENCE EXPIRY (migration 0111) — pure helpers, no React, no network. The database is the authority: this file only
// mirrors its rules for instant feedback and wording. The expiry date is the LAST day the licence is valid (inclusive).
// ---------------------------------------------------------------------------
import { format } from "date-fns";

/** Mirrors public.mg_licence_warn_days() (30). The warning window opens this many days before the last valid day. */
export const LICENCE_WARN_DAYS = 30;
/** Mirrors the date window in mg_set_licence_expiry: within the last 5 years and the next 20 years. */
export const EXPIRY_PAST_DAYS = 1825;
export const EXPIRY_FUTURE_DAYS = 7300;
export const EXPIRY_MIN_REASON = 5;
export const EXPIRY_MAX_REASON = 300;

export type ExpiryState = "none" | "valid" | "expiring_soon" | "expired";

const MS_DAY = 24 * 60 * 60 * 1000;
const parse = (iso: string): Date => { const [y, m, d] = iso.split("-").map(Number); return new Date(Date.UTC(y, m - 1, d)); };
const todayUtc = (now: Date): Date => new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));

/** Whole days from today to the date (negative = already past). Calendar days, never shifted by time zone. */
export function daysUntil(iso: string, now: Date): number {
  return Math.round((parse(iso).getTime() - todayUtc(now).getTime()) / MS_DAY);
}

export function expiryState(expiresOn: string | null | undefined, now: Date): ExpiryState {
  if (!expiresOn) return "none";
  const d = daysUntil(expiresOn, now);
  if (d < 0) return "expired";
  return d <= LICENCE_WARN_DAYS ? "expiring_soon" : "valid";
}

/** "2027-01-31" -> "31 January 2027" */
export function formatExpiry(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return format(new Date(y, m - 1, d), "d MMMM yyyy");
}

/** Short status text for a list row, e.g. "Expires in 12 days", "Expired 3 days ago". */
export function expiryLabel(expiresOn: string | null | undefined, now: Date): string {
  const s = expiryState(expiresOn, now);
  if (s === "none" || !expiresOn) return "Not recorded";
  const d = daysUntil(expiresOn, now);
  if (s === "expired") return d === -1 ? "Expired yesterday" : `Expired ${-d} days ago`;
  if (d === 0) return "Last valid day is today";
  if (d === 1) return "Expires tomorrow";
  return s === "expiring_soon" ? `Expires in ${d} days` : `Valid until ${formatExpiry(expiresOn)}`;
}

/** What is wrong with a date a person typed, or undefined when it may be sent (the database re-checks). */
export function expiryDateProblem(iso: string, now: Date): string | undefined {
  const p = parse(iso);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso) || Number.isNaN(p.getTime()) || p.toISOString().slice(0, 10) !== iso) return "Choose a date.";
  const d = daysUntil(iso, now);
  if (d < -EXPIRY_PAST_DAYS) return "The date is more than 5 years in the past.";
  if (d > EXPIRY_FUTURE_DAYS) return "The date is more than 20 years ahead.";
  return undefined;
}

export function expiryReasonProblem(reason: string, required: boolean): string | undefined {
  const n = reason.trim().length;
  if (!required && n === 0) return undefined;
  if (n < EXPIRY_MIN_REASON) return `Give a reason of at least ${EXPIRY_MIN_REASON} characters. It is recorded in the audit log.`;
  if (n > EXPIRY_MAX_REASON) return `Keep the reason to ${EXPIRY_MAX_REASON} characters or fewer.`;
  return undefined;
}

export interface ExpiryNotice { tone: "ok" | "warning" | "blocked"; title: string; message: string }

/** The company administrator's view. null = nothing to say (no date recorded, or a comfortable distance away). */
export function companyExpiryNotice(
  status: { organizationName: string; expiresOn: string | null; expiryState: ExpiryState; expiryDaysLeft: number | null },
): ExpiryNotice | null {
  if (!status.expiresOn) return null;
  const when = formatExpiry(status.expiresOn);
  if (status.expiryState === "expired") {
    return {
      tone: "blocked",
      title: "Your licence has expired",
      message: `The licence on record for ${status.organizationName} expired on ${when}. Contact the Ministry registrar to renew it and have the new date recorded.`,
    };
  }
  if (status.expiryState === "expiring_soon") {
    const left = status.expiryDaysLeft;
    const lead = left === 0 ? "today is the last valid day" : left === 1 ? "it is valid until tomorrow" : `${left} days remain`;
    return {
      tone: "warning",
      title: "Your licence expires soon",
      message: `The licence on record for ${status.organizationName} is valid until ${when} (${lead}). Renew it with the Ministry before then and ask the registrar to record the new date.`,
    };
  }
  return { tone: "ok", title: `Licence valid until ${when}`, message: "The Ministry has this expiry date on record. You will be reminded 30 days before it." };
}

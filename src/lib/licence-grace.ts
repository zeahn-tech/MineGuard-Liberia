// Pure helpers for the Ministry licence grace period card (migration 0067). No React, no network: unit-testable.
import { format } from "date-fns";

export const GRACE_MAX_DAYS = 365; // mirrors c_max_grace_days in migration 0067; the database is the real limit
export const GRACE_MIN_REASON = 5;
export const GRACE_MAX_REASON = 300;

/** "2027-01-31" -> "31 January 2027" (parsed as a calendar date, never shifted by time zone) */
export function formatGraceDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return format(new Date(y, m - 1, d), "d MMMM yyyy");
}

export function graceReasonProblem(reason: string): string | undefined {
  const n = reason.trim().length;
  if (n < GRACE_MIN_REASON) return `Give a reason of at least ${GRACE_MIN_REASON} characters. It is recorded in the audit log.`;
  if (n > GRACE_MAX_REASON) return `Keep the reason to ${GRACE_MAX_REASON} characters or fewer.`;
  return undefined;
}

export function graceConfirmText(untilIso: string): string {
  return `Companies without a licence number can request new sites until ${formatGraceDate(untilIso)}. After that they cannot until a licence number is recorded. Existing sites are not affected.`;
}

export const GRACE_OFF_CONFIRM_TEXT =
  "Companies without a licence number will no longer be able to request new sites until a licence number is recorded. Existing sites are not affected.";


export const GRACE_URGENT_DAYS = 14; // at or below this many days left the company notice turns into a warning

export interface CompanyLicenceNotice {
  tone: "ok" | "info" | "warning" | "blocked";
  title: string;
  message: string;
}

/** What a company administrator is told about their company's licence number (pure; the data comes from mg_company_licence_status). */
export function companyLicenceNotice(s: {
  state: "licensed" | "grace_active" | "grace_ended";
  licenceNumber: string | null;
  until: string | null;
  daysLeft: number | null;
}): CompanyLicenceNotice {
  if (s.state === "licensed") {
    return { tone: "ok", title: "Licence number on record", message: `Your Ministry licence number ${s.licenceNumber ?? ""} is recorded. You can request new sites.`.replace("  ", " ") };
  }
  if (s.state === "grace_active" && s.until) {
    const n = s.daysLeft ?? 0;
    const left = n === 0 ? "today is the last day" : n === 1 ? "1 day left" : `${n} days left`;
    return {
      tone: n <= GRACE_URGENT_DAYS ? "warning" : "info",
      title: "Your company has no licence number on record",
      message: `You can request new sites until ${formatGraceDate(s.until)} (${left}). Ask the Ministry registrar to record your licence number before then. Your existing sites are not affected.`,
    };
  }
  return {
    tone: "blocked",
    title: "Your company has no licence number on record",
    message: "You cannot request new sites until the Ministry registrar records your licence number. Ask the registrar to add it now. Your existing sites are not affected.",
  };
}

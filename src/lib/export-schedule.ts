// ---------------------------------------------------------------------------
// SCHEDULED EXPORTS (migration 0112) — wording only: no React, no network. Runs happen at 06:00 UTC (Liberia time) weekly on a
// chosen weekday, or monthly on a chosen day (1-28). The database is the authority on who may schedule which report.
// ---------------------------------------------------------------------------
import type { ExportReport, ExportSchedule } from "@/lib/backend";
import { format } from "date-fns";

export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;

export const REPORT_OPTIONS: { id: ExportReport; label: string; note: string }[] = [
  { id: "company_oversight", label: "Company oversight", note: "Each company's sites, open and overdue actions, incidents in 30 days and last inspection. Administrators only." },
  { id: "licence_expiry", label: "Licence expiry register", note: "Each company's licence number, last valid day and expiry state." },
];

/** Which reports a Ministry role may schedule (the database re-checks). */
export function reportsFor(role: string | undefined): ExportReport[] {
  if (role === "admin") return ["company_oversight", "licence_expiry"];
  if (role === "supervisor" || role === "registrar") return ["licence_expiry"];
  return [];
}

export const reportLabel = (r: ExportReport): string => REPORT_OPTIONS.find((o) => o.id === r)?.label ?? r;

const ordinal = (n: number): string => {
  const v = n % 100;
  if (v >= 11 && v <= 13) return `${n}th`;
  return `${n}${["th", "st", "nd", "rd"][n % 10 > 3 ? 0 : n % 10] ?? "th"}`;
};

/** "Every Monday at 06:00" / "On the 5th of each month at 06:00" (06:00 UTC = Liberia time). */
export function frequencyLabel(s: Pick<ExportSchedule, "frequency" | "weekday" | "monthDay">): string {
  return s.frequency === "weekly"
    ? `Every ${WEEKDAYS[(s.weekday ?? 1) - 1]} at 06:00`
    : `On the ${ordinal(s.monthDay ?? 1)} of each month at 06:00`;
}

export function nextRunLabel(ms: number): string {
  const d = new Date(ms);
  return format(new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()), "EEE d MMM yyyy") + " at 06:00";
}

/** What the last run did, in plain words. */
export function lastRunLabel(s: Pick<ExportSchedule, "lastStatus" | "lastRunAt" | "lastError">): string {
  switch (s.lastStatus) {
    case "sent": return "Last email sent.";
    case "sending": return "Sending now.";
    case "blocked": return s.lastError ?? "Switched off: you can no longer receive this report.";
    case "failed": return `Last email failed: ${s.lastError ?? "it could not be sent."}`;
    default: return "Not sent yet.";
  }
}

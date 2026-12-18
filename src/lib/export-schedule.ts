// ---------------------------------------------------------------------------
// SCHEDULED EXPORTS (migrations 0112 + 0113) — wording and file building only: no React, no network. Runs happen at 06:00 UTC (Liberia time) weekly on a
// chosen weekday, or monthly on a chosen day (1-28). The database is the authority on who may schedule which report.
// ---------------------------------------------------------------------------
import type { ExportDelivery, ExportFile, ExportReport, ExportSchedule } from "@/lib/backend";
import { chartCsv } from "@/lib/export-csv";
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

export const DELIVERY_OPTIONS: { id: ExportDelivery; label: string; note: string }[] = [
  { id: "in_app", label: "In the app", note: "A notification (and a push message, if you allow them) tells you it is ready. Open Scheduled exports and download it. Nothing is emailed or stored." },
  { id: "email", label: "By email", note: "The CSV is emailed to the address you sign in with. Only works once the Ministry has set up the mail service." },
];

/** Email delivery needs a mail provider with a verified domain (docs/32). Until the Ministry has set that up, "By email" is hidden so
 *  nobody schedules an email that would silently never arrive. Turn it on at build time with VITE_EXPORT_EMAIL_ENABLED=true. */
export const isEmailDeliveryEnabled = (flag: string | undefined = import.meta.env.VITE_EXPORT_EMAIL_ENABLED): boolean =>
  (flag ?? "").trim().toLowerCase() === "true";

/** The delivery choices a person may pick when creating a schedule. */
export const deliveryOptions = (emailEnabled: boolean = isEmailDeliveryEnabled()) =>
  emailEnabled ? DELIVERY_OPTIONS : DELIVERY_OPTIONS.filter((o) => o.id === "in_app");

export const deliveryLabel = (d: ExportDelivery): string => (d === "in_app" ? "In the app" : "By email");

/** What the last run did, in plain words. */
export function lastRunLabel(s: Pick<ExportSchedule, "lastStatus" | "lastRunAt" | "lastError" | "delivery">): string {
  const app = s.delivery === "in_app";
  switch (s.lastStatus) {
    case "sent": return app ? "Last notification sent. Download it below." : "Last email sent.";
    case "sending": return app ? "Notifying you now." : "Sending now.";
    case "blocked": return s.lastError ?? "Switched off: you can no longer receive this report.";
    case "failed": return app ? `Last notification failed: ${s.lastError ?? "it could not be created."}` : `Last email failed: ${s.lastError ?? "it could not be sent."}`;
    default: return app ? "No notification yet." : "Not sent yet.";
  }
}

/** The downloaded file: the database's columns and rows as CSV. A cell a spreadsheet could run as a formula (= + - @) is defused. */
export function exportCsvFile(report: ExportReport, built: ExportFile): File {
  return chartCsv(report === "company_oversight" ? "company-oversight" : "licence-expiry", built.columns, built.rows.map((r) => r.map((c) => c ?? "")));
}

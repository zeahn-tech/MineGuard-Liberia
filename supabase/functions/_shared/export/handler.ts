// ---------------------------------------------------------------------------
// Scheduled export delivery (migration 0112). Pure logic with injected dependencies so it is unit-tested without Deno,
// the network or a mail provider. The Edge Function (export-email/index.ts) wires the real service-role client and the
// real mail sender in.
//
// The cycle: claim due schedules -> for each: build the file (server-side, as the schedule's owner) -> email it to the
// owner's OWN sign-in address -> record the outcome. A schedule whose owner lost the right is blocked by the database
// and simply skipped here. Nothing in this file ever chooses a recipient: the address comes back from the claim.
// ---------------------------------------------------------------------------

export interface ClaimedExport { schedule_id: string; owner_id: string; email: string | null; report: string }
export interface BuiltExport {
  blocked: boolean;
  reason?: string;
  filename?: string;
  columns?: string[];
  rows?: (string | number | boolean | null)[][];
}
export interface MailMessage {
  to: string;
  subject: string;
  text: string;
  attachment: { filename: string; contentBase64: string };
  idempotencyKey: string;
}
export type MailSender = (m: MailMessage) => Promise<{ ok: boolean; error?: string }>;

export interface ExportService {
  claim(limit: number): Promise<ClaimedExport[]>;
  build(scheduleId: string): Promise<BuiltExport>;
  report(scheduleId: string, ok: boolean, error?: string): Promise<void>;
}

export const REPORT_LABEL: Record<string, string> = {
  company_oversight: "Company oversight",
  licence_expiry: "Licence expiry register",
};

const BOM = "\uFEFF";
const EOL = "\r\n";

/** One CSV cell: quoted when needed, and neutralised against spreadsheet formula injection (=, +, -, @, tab, CR) because the
 *  file leaves the app by email and company names are typed by company users. */
export function csvCell(raw: string | number | boolean | null | undefined): string {
  if (raw === null || raw === undefined) return "";
  let s = String(raw);
  if (typeof raw === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function buildCsv(columns: readonly string[], rows: readonly (readonly (string | number | boolean | null)[])[]): string {
  return BOM + [columns.map(csvCell).join(","), ...rows.map((r) => r.map(csvCell).join(","))].join(EOL) + EOL;
}

export function toBase64(text: string): string {
  // btoa needs a binary string; encode UTF-8 first
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

export interface SweepResult { claimed: number; sent: number; failed: number; blocked: number }

export async function handleExportSweep(deps: { service: ExportService; send: MailSender; now?: () => Date; limit?: number }): Promise<SweepResult> {
  const now = deps.now ?? (() => new Date());
  const out: SweepResult = { claimed: 0, sent: 0, failed: 0, blocked: 0 };
  const due = await deps.service.claim(deps.limit ?? 20);
  out.claimed = due.length;
  for (const job of due) {
    try {
      const built = await deps.service.build(job.schedule_id);
      if (built.blocked) { out.blocked += 1; continue; } // the database already switched the schedule off and said why
      if (!job.email) {
        out.failed += 1;
        await deps.service.report(job.schedule_id, false, "Your account has no email address to send the export to.");
        continue;
      }
      const csv = buildCsv(built.columns ?? [], built.rows ?? []);
      const label = REPORT_LABEL[job.report] ?? "Export";
      const res = await deps.send({
        to: job.email,
        subject: `MineGuard Liberia: ${label} (scheduled export)`,
        text:
          `Your scheduled export is attached: ${built.filename}.\r\n\r\n` +
          `It contains ${built.rows?.length ?? 0} row(s) and is for your use only. ` +
          `To stop or change these emails, open Scheduled exports in MineGuard Liberia. ` +
          `This message was sent automatically to the address you sign in with.`,
        attachment: { filename: built.filename ?? "export.csv", contentBase64: toBase64(csv) },
        idempotencyKey: `${job.schedule_id}:${now().toISOString().slice(0, 13)}`,
      });
      if (res.ok) { out.sent += 1; await deps.service.report(job.schedule_id, true); }
      else { out.failed += 1; await deps.service.report(job.schedule_id, false, res.error ?? "The email could not be sent."); }
    } catch (e) {
      out.failed += 1;
      try { await deps.service.report(job.schedule_id, false, e instanceof Error ? e.message : "The export could not be prepared."); } catch { /* the next claim cycle records state */ }
    }
  }
  return out;
}

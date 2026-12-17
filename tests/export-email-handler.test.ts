import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildCsv, csvCell, handleExportSweep, toBase64,
  type BuiltExport, type ClaimedExport, type ExportService, type MailMessage,
} from "../supabase/functions/_shared/export/handler";

const read = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8");

function fakeService(jobs: ClaimedExport[], build: (id: string) => BuiltExport) {
  const reports: { id: string; ok: boolean; error?: string }[] = [];
  const service: ExportService = {
    claim: async () => jobs,
    build: async (id) => build(id),
    report: async (id, ok, error) => { reports.push({ id, ok, error }); },
  };
  return { service, reports };
}
const job = (id: string, email: string | null = "owner@example.org", report = "company_oversight"): ClaimedExport => ({ schedule_id: id, owner_id: "u1", email, report });
const good = (): BuiltExport => ({ blocked: false, filename: "company-oversight-2026-12-17.csv", columns: ["Company", "Sites"], rows: [["AgriLib, Mining", 2], ["=HYPERLINK(\"x\")", 0]] });

describe("the CSV that leaves by email", () => {
  test("quotes commas and quotes, keeps the BOM and CRLF, and neutralises spreadsheet formulas", () => {
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell("=1+1")).toBe("'=1+1");
    expect(csvCell("+44 7")).toBe("'+44 7");
    expect(csvCell(-3)).toBe("-3"); // a real number is not text and is left alone
    expect(csvCell(null)).toBe("");
    const csv = buildCsv(["Company", "Sites"], [["Acme", 2]]);
    expect(csv.startsWith("\uFEFFCompany,Sites\r\nAcme,2\r\n")).toBe(true);
  });

  test("base64 round-trips UTF-8", () => {
    expect(Buffer.from(toBase64("Mélange ✓"), "base64").toString("utf8")).toBe("Mélange ✓");
  });
});

describe("the delivery cycle", () => {
  test("sends each file only to the address the claim returned, with the CSV attached and no data in the body", async () => {
    const { service, reports } = fakeService([job("s1"), job("s2", "second@example.org", "licence_expiry")], good);
    const sent: MailMessage[] = [];
    const r = await handleExportSweep({ service, send: async (m) => { sent.push(m); return { ok: true }; }, now: () => new Date("2026-12-17T06:00:00Z") });
    expect(r).toEqual({ claimed: 2, sent: 2, failed: 0, blocked: 0 });
    expect(sent.map((m) => m.to)).toEqual(["owner@example.org", "second@example.org"]);
    expect(sent[0].subject).toContain("Company oversight");
    expect(sent[1].subject).toContain("Licence expiry register");
    expect(sent[0].text).not.toContain("AgriLib");
    expect(Buffer.from(sent[0].attachment.contentBase64, "base64").toString("utf8")).toContain("\"AgriLib, Mining\",2");
    expect(sent[0].idempotencyKey).toBe("s1:2026-12-17T06");
    expect(reports).toEqual([{ id: "s1", ok: true, error: undefined }, { id: "s2", ok: true, error: undefined }]);
  });

  test("a provider failure is recorded for that schedule and does not stop the others", async () => {
    const { service, reports } = fakeService([job("s1"), job("s2")], good);
    let n = 0;
    const r = await handleExportSweep({ service, send: async () => (++n === 1 ? { ok: false, error: "refused (HTTP 403)" } : { ok: true }) });
    expect(r).toEqual({ claimed: 2, sent: 1, failed: 1, blocked: 0 });
    expect(reports[0]).toEqual({ id: "s1", ok: false, error: "refused (HTTP 403)" });
    expect(reports[1].ok).toBe(true);
  });

  test("a blocked schedule is skipped without mail, and an account with no email is reported", async () => {
    const { service, reports } = fakeService([job("s1"), job("s2", null)], (id) => (id === "s1" ? { blocked: true, reason: "no longer allowed" } : good()));
    let sent = 0;
    const r = await handleExportSweep({ service, send: async () => { sent += 1; return { ok: true }; } });
    expect(sent).toBe(0);
    expect(r).toEqual({ claimed: 2, sent: 0, failed: 1, blocked: 1 });
    expect(reports).toEqual([{ id: "s2", ok: false, error: "Your account has no email address to send the export to." }]);
  });

  test("an exception while building is contained and recorded", async () => {
    const { service, reports } = fakeService([job("s1")], () => { throw new Error("database timeout"); });
    const r = await handleExportSweep({ service, send: async () => ({ ok: true }) });
    expect(r.failed).toBe(1);
    expect(reports[0]).toEqual({ id: "s1", ok: false, error: "database timeout" });
  });
});

describe("the Edge Function wiring", () => {
  const src = read("supabase/functions/export-email/index.ts");
  test("it is reachable only with the shared secret and claims nothing until mail is configured", () => {
    expect(src).toContain("secretsMatch(presented, expected)");
    expect(src.indexOf("RESEND_API_KEY")).toBeLessThan(src.indexOf("mg_export_claim_due"));
    expect(src).toContain("configured: false");
  });
  test("the recipient is never taken from the request, and provider bodies are never logged or stored", () => {
    expect(src).toContain("to: [m.to]");
    expect(src).not.toMatch(/req\.(json|text)\(/);
    expect(src).not.toMatch(/await r\.(text|json)\(\)/);
  });
  test("the cron sample uses its own secret and the 15-minute tick", () => {
    const cron = read("supabase/cron/export-email-sweep.sql");
    expect(cron).toContain("EXPORT_EMAIL_SECRET");
    expect(cron).toContain("*/15 * * * *");
  });
});

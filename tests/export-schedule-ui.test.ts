import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DELIVERY_OPTIONS, REPORT_OPTIONS, deliveryOptions, isEmailDeliveryEnabled, WEEKDAYS, deliveryLabel, exportCsvFile, frequencyLabel, lastRunLabel, nextRunLabel, reportLabel, reportsFor } from "../src/lib/export-schedule";

const read = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8");

describe("who is offered which report (the database is the boundary; this only keeps the form honest)", () => {
  test("administrators both; supervisors and registrars the licence register; everyone else nothing", () => {
    expect(reportsFor("admin")).toEqual(["company_oversight", "licence_expiry"]);
    expect(reportsFor("supervisor")).toEqual(["licence_expiry"]);
    expect(reportsFor("registrar")).toEqual(["licence_expiry"]);
    expect(reportsFor("inspector")).toEqual([]);
    expect(reportsFor(undefined)).toEqual([]);
  });
  test("the options match the two reports the database accepts", () => {
    expect(REPORT_OPTIONS.map((o) => o.id).sort()).toEqual(["company_oversight", "licence_expiry"]);
    const sql = read("supabase/migrations/0112_export_schedules.sql");
    for (const o of REPORT_OPTIONS) expect(sql).toContain(`'${o.id}'`);
    expect(reportLabel("licence_expiry")).toBe("Licence expiry register");
  });
});

describe("wording", () => {
  test("frequency and run labels", () => {
    expect(WEEKDAYS.length).toBe(7);
    expect(frequencyLabel({ frequency: "weekly", weekday: 1, monthDay: null })).toBe("Every Monday at 06:00");
    expect(frequencyLabel({ frequency: "weekly", weekday: 7, monthDay: null })).toBe("Every Sunday at 06:00");
    expect(frequencyLabel({ frequency: "monthly", weekday: null, monthDay: 1 })).toBe("On the 1st of each month at 06:00");
    expect(frequencyLabel({ frequency: "monthly", weekday: null, monthDay: 2 })).toBe("On the 2nd of each month at 06:00");
    expect(frequencyLabel({ frequency: "monthly", weekday: null, monthDay: 11 })).toBe("On the 11th of each month at 06:00");
    expect(frequencyLabel({ frequency: "monthly", weekday: null, monthDay: 23 })).toBe("On the 23rd of each month at 06:00");
  });
  test("the next run is shown as the UTC calendar day, whatever the viewer's time zone", () => {
    expect(nextRunLabel(Date.UTC(2026, 11, 21, 6, 0))).toBe("Mon 21 Dec 2026 at 06:00");
  });
  test("last-run wording is plain, and failures say why", () => {
    const e = "email" as const;
    expect(lastRunLabel({ lastStatus: null, lastRunAt: null, lastError: null, delivery: e })).toBe("Not sent yet.");
    expect(lastRunLabel({ lastStatus: "sent", lastRunAt: 1, lastError: null, delivery: e })).toBe("Last email sent.");
    expect(lastRunLabel({ lastStatus: "failed", lastRunAt: 1, lastError: "refused (HTTP 403)", delivery: e })).toContain("refused (HTTP 403)");
    expect(lastRunLabel({ lastStatus: "blocked", lastRunAt: 1, lastError: "The owner is no longer allowed to receive this report.", delivery: e })).toContain("no longer allowed");
  });
  test("in-app wording says notification, never email", () => {
    const a = "in_app" as const;
    expect(deliveryLabel("in_app")).toBe("In the app");
    expect(deliveryLabel("email")).toBe("By email");
    expect(lastRunLabel({ lastStatus: null, lastRunAt: null, lastError: null, delivery: a })).toBe("No notification yet.");
    expect(lastRunLabel({ lastStatus: "sent", lastRunAt: 1, lastError: null, delivery: a })).toContain("notification sent");
    expect(lastRunLabel({ lastStatus: "failed", lastRunAt: 1, lastError: "x", delivery: a })).toContain("notification failed");
    for (const st of ["sent", "sending", "failed"] as const) expect(lastRunLabel({ lastStatus: st, lastRunAt: 1, lastError: null, delivery: a })).not.toMatch(/email/i);
  });
  test("the delivery options match the two channels the database accepts", () => {
    expect(DELIVERY_OPTIONS.map((o) => o.id).sort()).toEqual(["email", "in_app"]);
    const sql = read("supabase/migrations/0113_export_in_app_delivery.sql");
    for (const o of DELIVERY_OPTIONS) expect(sql).toContain(`'${o.id}'`);
  });
});

describe("email delivery stays hidden until the mail service is set up", () => {
  test("the flag is off unless it is exactly 'true'", () => {
    for (const v of [undefined, "", "false", "0", "yes", "1"]) expect(isEmailDeliveryEnabled(v)).toBe(false);
    for (const v of ["true", "TRUE", " true "]) expect(isEmailDeliveryEnabled(v)).toBe(true);
  });
  test("only the in-app choice is offered by default; both once enabled", () => {
    expect(deliveryOptions(false).map((o) => o.id)).toEqual(["in_app"]);
    expect(deliveryOptions(true).map((o) => o.id).sort()).toEqual(["email", "in_app"]);
  });
  test("the page builds its choices from deliveryOptions (never the full list), and the flag is documented", () => {
    const page = read("src/pages/ScheduledExports.tsx");
    expect(page).toContain("deliveryOptions()");
    expect(page).not.toContain("DELIVERY_OPTIONS");
    expect(read("src/vite-env.d.ts")).toContain("VITE_EXPORT_EMAIL_ENABLED");
    expect(read(".env.example")).toContain("VITE_EXPORT_EMAIL_ENABLED");
  });
});

describe("the downloaded file", () => {
  test("is a CSV of the database's columns and rows, and a cell a spreadsheet could run as a formula is defused", async () => {
    const f = exportCsvFile("company_oversight", { filename: "ignored.csv", columns: ["Company", "Sites"], rows: [["=HYPERLINK(\"http://evil\")", 2], ["Plain Mining, Ltd", null], ["+cmd", "@x"]] });
    expect(f.name).toMatch(/^company-oversight-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(f.type).toContain("text/csv");
    const text = (await f.text()).replace(/^\uFEFF/, "");
    const lines = text.split(/\r\n/).filter(Boolean);
    expect(lines[0]).toBe("Company,Sites");
    expect(lines[1].startsWith("\"'=HYPERLINK") || lines[1].startsWith("'=HYPERLINK")).toBe(true);
    expect(lines[2]).toBe('"Plain Mining, Ltd",');
    expect(lines[3]).toBe("'+cmd,'@x");
    expect(exportCsvFile("licence_expiry", { filename: "x", columns: ["A"], rows: [] }).name).toMatch(/^licence-expiry-/);
  });
});

describe("the screen", () => {
  const page = read("src/pages/ScheduledExports.tsx");
  test("there is no recipient field anywhere: the address is the person's own sign-in address", () => {
    const code = page.split("\n").filter((l) => !l.trim().startsWith("//")).join("\n"); // the header comment explains the rule in words
    expect(code).not.toMatch(/type="email"|recipient|Send to/i);
    expect(read("src/lib/backend.ts")).not.toMatch(/mg_export_schedule_save[\s\S]{0,300}p_email/);
    expect(page).toContain("address you sign in with");
  });
  test("it is routed in the Ministry portal and the registrar workspace and linked in both", () => {
    expect(read("src/routes/staffRoutes.tsx")).toContain('path="exports" element={<ScheduledExports />}');
    expect(read("src/main.tsx")).toContain('path="exports" element={<ScheduledExports />}');
    expect(read("src/pages/PortalLayout.tsx")).toMatch(/to: "\/portal\/exports", label: "Scheduled Exports"[^}]*reviewerOnly: true/);
    expect(read("src/pages/RegistryLayout.tsx")).toContain('to: "/registry/exports", label: "Scheduled Exports"');
  });
  test("it works only through the five database functions", () => {
    const api = read("src/lib/backend.ts");
    for (const fn of ["mg_export_schedules_mine", "mg_export_schedule_save", "mg_export_schedule_set_enabled", "mg_export_schedule_delete", "mg_export_download"]) expect(api).toContain(`supabase.rpc("${fn}"`);
    expect(page).not.toMatch(/\.from\("export_schedules"\)|\.insert\(|\.update\(/);
  });
});

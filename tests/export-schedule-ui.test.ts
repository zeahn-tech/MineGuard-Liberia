import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { REPORT_OPTIONS, WEEKDAYS, frequencyLabel, lastRunLabel, nextRunLabel, reportLabel, reportsFor } from "../src/lib/export-schedule";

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
    expect(lastRunLabel({ lastStatus: null, lastRunAt: null, lastError: null })).toBe("Not sent yet.");
    expect(lastRunLabel({ lastStatus: "sent", lastRunAt: 1, lastError: null })).toBe("Last email sent.");
    expect(lastRunLabel({ lastStatus: "failed", lastRunAt: 1, lastError: "refused (HTTP 403)" })).toContain("refused (HTTP 403)");
    expect(lastRunLabel({ lastStatus: "blocked", lastRunAt: 1, lastError: "The owner is no longer allowed to receive this report." })).toContain("no longer allowed");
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
  test("it writes only through the four database functions", () => {
    const api = read("src/lib/backend.ts");
    for (const fn of ["mg_export_schedules_mine", "mg_export_schedule_save", "mg_export_schedule_set_enabled", "mg_export_schedule_delete"]) expect(api).toContain(`supabase.rpc("${fn}"`);
    expect(page).not.toMatch(/\.from\("export_schedules"\)|\.insert\(|\.update\(/);
  });
});

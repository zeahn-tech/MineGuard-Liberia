import { describe, expect, test } from "bun:test";
import { canSeeMinistryVoice, voiceByCompany } from "../src/lib/oversight-voice";
import { DEFAULT_OVERSIGHT_FILTER, filterOversight, oversightExportColumns, sortOversight, type OversightRow } from "../src/lib/oversight-table";
import { toCsv } from "../src/lib/export-csv";

describe("who sees worker-report counts", () => {
  test("only Ministry administrators and national supervisors, as the database allows", () => {
    expect(canSeeMinistryVoice({ role: "admin" })).toBe(true);
    expect(canSeeMinistryVoice({ role: "supervisor", scope: "national" })).toBe(true);
    expect(canSeeMinistryVoice({ role: "supervisor", scope: "county" })).toBe(false);
    expect(canSeeMinistryVoice({ role: "inspector", scope: "national" })).toBe(false);
    expect(canSeeMinistryVoice({ role: "operator" })).toBe(false);
    expect(canSeeMinistryVoice(null)).toBe(false);
  });
});

describe("worker reports per company", () => {
  const m = voiceByCompany([
    { organization_id: "A", name: "Alpha", total: 5, open: 3, serious_open: 2 },
    { organization_id: "B", name: "Beta", total: 1, open: 0, serious_open: 0 },
  ]);
  test("maps counts by company and tolerates a missing list", () => {
    expect(m.get("A")).toEqual({ total: 5, open: 3, seriousOpen: 2 });
    expect(voiceByCompany(undefined).size).toBe(0);
  });
  const base = { status: "approved" as const, sites: 1, openActions: 0, overdueActions: 0, incidents30d: 0 };
  const rows: OversightRow[] = [
    { ...base, organizationId: "A", name: "Alpha", voiceOpen: 3, voiceSerious: 2 },
    { ...base, organizationId: "B", name: "Beta", voiceOpen: 0, voiceSerious: 0 },
    { ...base, organizationId: "C", name: "Gamma" },
  ];
  test("serious-only filter keeps companies with a serious open report", () => {
    expect(filterOversight(rows, { ...DEFAULT_OVERSIGHT_FILTER, seriousVoice: true }).map((r) => r.name)).toEqual(["Alpha"]);
  });
  test("sorts by open reports, rows without counts last", () => {
    expect(sortOversight(rows, "voiceOpen", "asc").map((r) => r.name)).toEqual(["Beta", "Alpha", "Gamma"]);
    expect(sortOversight(rows, "voiceSerious", "desc").map((r) => r.name)).toEqual(["Alpha", "Beta", "Gamma"]);
  });
  test("export adds the worker-report columns only for reviewers", () => {
    const plain = toCsv([rows[0]], oversightExportColumns(false)).split("\r\n")[0];
    const withVoice = toCsv([rows[0]], oversightExportColumns(true)).split("\r\n");
    expect(plain).not.toContain("worker reports");
    expect(withVoice[0]).toContain("Open worker reports,Serious open worker reports,Last inspection");
    expect(withVoice[1]).toBe("Alpha,approved,1,0,0,0,,,3,2,");
  });
});

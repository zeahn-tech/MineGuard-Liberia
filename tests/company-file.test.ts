import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { summariseCompanyFile, type CompanyFileAction, type CompanyFileIncident } from "../src/lib/company-file";

const NOW = Date.UTC(2026, 11, 16);
const D = 24 * 60 * 60 * 1000;
const act = (id: string, siteId: string, status: CompanyFileAction["status"], dueDays: number): CompanyFileAction =>
  ({ _id: id, siteId, description: id, status, dueAt: NOW + dueDays * D });
const inc = (id: string, siteId: string, status: CompanyFileIncident["status"], agoDays: number): CompanyFileIncident =>
  ({ _id: id, siteId, type: "injury", severity: "high", status, occurredAt: NOW - agoDays * D });
const mine = new Set(["s1", "s2"]);

describe("company file snapshot", () => {
  test("counts only this company's sites, and only work that is still open", () => {
    const r = summariseCompanyFile(mine, [
      act("a1", "s1", "open", -3), act("a2", "s2", "in_progress", 5), act("a3", "s1", "closed", -9),
      act("a4", "s1", "verified", -1), act("a5", "other", "open", -30),
    ], [], NOW);
    expect(r.openActions).toBe(2);
    expect(r.overdueActions).toBe(1);
  });

  test("an action waiting for the Ministry's review is not 'overdue' for the company; an escalated one is open", () => {
    const r = summariseCompanyFile(mine, [act("a1", "s1", "submitted", -4), act("a2", "s1", "escalated", -2)], [], NOW);
    expect(r.openActions).toBe(2);
    expect(r.overdueActions).toBe(1);
    expect(r.escalatedActions).toBe(1);
  });

  test("attention list: most overdue first, capped", () => {
    const many = Array.from({ length: 8 }, (_, i) => act(`a${i}`, "s1", "open", i - 6));
    const r = summariseCompanyFile(mine, many, [], NOW, 3);
    expect(r.attention.map((a) => a._id)).toEqual(["a0", "a1", "a2"]);
  });

  test("incidents: open ones and the last 90 days, this company only", () => {
    const r = summariseCompanyFile(mine, [], [
      inc("i1", "s1", "reported", 10), inc("i2", "s2", "closed", 40), inc("i3", "s1", "closed", 120), inc("i4", "other", "reported", 1),
    ], NOW);
    expect(r.openIncidents).toBe(1);
    expect(r.incidentsLast90Days).toBe(2);
  });

  test("the page only reads data the Ministry administrator already has; it adds no write or new endpoint", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src/pages/CompanyDetail.tsx"), "utf8");
    expect(src).toContain("api.inspections.listMyCorrectiveActions");
    expect(src).toContain("api.records.listIncidents");
    expect(src).not.toMatch(/useMutation|supabase\.rpc|\.insert\(|\.update\(/);
    expect(src).toContain('user.role !== "admin"');
  });
});

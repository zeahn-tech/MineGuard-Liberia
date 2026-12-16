import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildActionPack } from "../src/lib/action-pack";
import type { ComplianceListRow } from "../src/lib/backend";
import { appSource } from "./helpers/app-source";

const read = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8");
const NOW = Date.UTC(2026, 11, 16);
const D = 24 * 60 * 60 * 1000;
const row = (id: string, siteId: string, status: ComplianceListRow["status"], dueDays: number, extra: Partial<ComplianceListRow> = {}): ComplianceListRow =>
  ({
    _id: id, findingId: "f", siteId, description: id, status, dueAt: NOW + dueDays * D, openedById: "u", createdAt: NOW - 30 * D,
    findingTitle: `Finding ${id}`, findingSeverity: "high", siteCode: "S1", siteName: "Pit", county: "Nimba", ...extra,
  }) as ComplianceListRow;

describe("corrective-action pack ordering and counts", () => {
  test("only this site; open work first with the most overdue at the top, then closed newest first", () => {
    const pack = buildActionPack([
      row("late", "s1", "open", -10), row("soon", "s1", "in_progress", 3), row("done-old", "s1", "closed", -40, { closedAt: NOW - 20 * D }),
      row("done-new", "s1", "verified", -5, { closedAt: NOW - 2 * D }), row("elsewhere", "s2", "open", -99),
    ], "s1", NOW);
    expect(pack.rows.map((r) => r._id)).toEqual(["late", "soon", "done-new", "done-old"]);
    expect(pack.total).toBe(4);
    expect(pack.open).toBe(2);
    expect(pack.closed).toBe(2);
    expect(pack.overdue).toBe(1);
  });

  test("an action submitted for review is open but not overdue; escalated is counted", () => {
    const pack = buildActionPack([row("a", "s1", "submitted", -7), row("b", "s1", "escalated", -1)], "s1", NOW);
    expect(pack.open).toBe(2);
    expect(pack.overdue).toBe(1);
    expect(pack.escalated).toBe(1);
  });

  test("an empty site gives an empty pack, not an error", () => {
    expect(buildActionPack([], "s1", NOW)).toEqual({ total: 0, open: 0, overdue: 0, escalated: 0, closed: 0, rows: [] });
  });
});

describe("one shared page, reachable from both shells, read-only", () => {
  test("routes exist in the Ministry and company shells, each linked from its own site page", () => {
    const main = appSource();
    expect(main.match(/sites\/:siteId\/action-pack/g)?.length).toBe(2);
    expect(read("src/pages/SiteDetail.tsx")).toContain("/portal/sites/${site._id}/action-pack");
    expect(read("src/pages/operate/OperatorSites.tsx")).toContain("/operate/sites/${siteQ._id}/action-pack");
  });

  test("it reads the caller's own feed and writes nothing; controls are hidden when printing", () => {
    const src = read("src/pages/SiteActionPack.tsx");
    expect(src).toContain("api.inspections.listMyCorrectiveActions");
    expect(src).not.toMatch(/useMutation|supabase\.rpc|\.insert\(|\.update\(/);
    expect(src).toContain("print:hidden");
    expect(src).toContain("p-4 md:p-6"); // company shell gutter (app-shell parity)
  });
});

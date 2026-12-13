import { describe, expect, test } from "bun:test";
import { assignmentsByCompany, pendingRequestsByCompany } from "../src/lib/oversight-workflow";

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 12);
const sites = [{ _id: "s1", organizationId: "o1" }, { _id: "s2", organizationId: "o1" }, { _id: "s3", organizationId: "o2" }, { _id: "s4" }];
const names = new Map([["o1", "Alpha Mining"], ["o2", "Beta Gold"]]);

describe("assignmentsByCompany", () => {
  const a = (siteId: string, status: "open" | "completed" | "cancelled", dueAt: number) => ({ siteId, status, dueAt });
  test("rolls assignments up to the company that owns the site", () => {
    const rows = assignmentsByCompany(
      [a("s1", "open", NOW - DAY), a("s2", "open", NOW - DAY), a("s2", "open", NOW + DAY), a("s3", "completed", NOW - DAY), a("s3", "open", NOW - 2 * DAY)],
      sites, names, NOW,
    );
    expect(rows.map((r) => [r.name, r.overdue, r.open, r.completed])).toEqual([
      ["Alpha Mining", 2, 1, 0],
      ["Beta Gold", 1, 0, 1],
    ]);
  });
  test("cancelled assignments and sites without a company are left out", () => {
    const rows = assignmentsByCompany([a("s1", "cancelled", NOW - DAY), a("s4", "open", NOW - DAY), a("nope", "open", NOW - DAY)], sites, names, NOW);
    expect(rows).toEqual([]);
  });
  test("a company with only on-time work ranks after one with overdue work", () => {
    const rows = assignmentsByCompany([a("s1", "open", NOW + DAY), a("s3", "open", NOW - DAY)], sites, names, NOW);
    expect(rows.map((r) => r.name)).toEqual(["Beta Gold", "Alpha Mining"]);
  });
  test("an unknown company name falls back instead of failing", () => {
    expect(assignmentsByCompany([a("s1", "open", NOW)], sites, new Map(), NOW)[0].name).toBe("Company");
  });
});

describe("pendingRequestsByCompany", () => {
  const r = (organizationId: string, companyName: string, status: "pending" | "approved" | "rejected" | "cancelled", positionCheck?: "match" | "mismatch") =>
    ({ organizationId, companyName, status, positionCheck });
  test("counts only pending requests, most first, with position mismatches", () => {
    const rows = pendingRequestsByCompany([
      r("o1", "Alpha Mining", "pending", "mismatch"), r("o1", "Alpha Mining", "pending", "match"), r("o2", "Beta Gold", "pending"),
      r("o2", "Beta Gold", "approved"), r("o3", "Gamma", "rejected"),
    ]);
    expect(rows.map((x) => [x.name, x.pending, x.mismatch])).toEqual([["Alpha Mining", 2, 1], ["Beta Gold", 1, 0]]);
  });
  test("nothing pending gives an empty list", () => {
    expect(pendingRequestsByCompany([r("o1", "A", "approved")])).toEqual([]);
  });
});

import { activeAlertsByCompany, jsaReviewByCompany } from "../src/lib/oversight-workflow";
describe("activeAlertsByCompany", () => {
  const al = (site_id: string, status: string, severity: string) => ({ site_id, status, severity });
  test("counts only active alerts, critical companies first", () => {
    const rows = activeAlertsByCompany(
      [al("s1", "active", "warning"), al("s2", "active", "warning"), al("s3", "active", "critical"), al("s3", "resolved", "critical"), al("s1", "draft", "critical"), al("s4", "active", "critical")],
      sites, names,
    );
    expect(rows.map((r) => [r.name, r.active, r.critical])).toEqual([["Beta Gold", 1, 1], ["Alpha Mining", 2, 0]]);
  });
  test("sites with no company are left out", () => {
    expect(activeAlertsByCompany([al("s4", "active", "critical"), al("zz", "active", "warning")], sites, names)).toEqual([]);
  });
});
describe("jsaReviewByCompany", () => {
  const j = (site_id: string, status: string) => ({ site_id, status });
  test("awaiting and rejected per company, most waiting first; approved and drafts ignored", () => {
    const rows = jsaReviewByCompany([j("s1", "submitted"), j("s2", "submitted"), j("s3", "rejected"), j("s3", "submitted"), j("s1", "approved"), j("s1", "draft")], sites, names);
    expect(rows.map((r) => [r.name, r.awaiting, r.rejected])).toEqual([["Alpha Mining", 2, 0], ["Beta Gold", 1, 1]]);
  });
  test("a company with only rejections still appears, after those with waiting work", () => {
    const rows = jsaReviewByCompany([j("s1", "rejected"), j("s3", "submitted")], sites, names);
    expect(rows.map((r) => r.name)).toEqual(["Beta Gold", "Alpha Mining"]);
  });
});

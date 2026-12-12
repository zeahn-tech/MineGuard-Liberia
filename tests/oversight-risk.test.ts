import { describe, expect, test } from "bun:test";
import { companyRiskRollup, riskChartRows } from "../src/lib/oversight-risk";
import { sortOversight, OVERSIGHT_EXPORT_COLUMNS, type OversightRow } from "../src/lib/oversight-table";
import { toCsv } from "../src/lib/export-csv";

const sites = [
  { _id: "s1", organizationId: "A" }, { _id: "s2", organizationId: "A" },
  { _id: "s3", organizationId: "B" }, { _id: "s4", organizationId: "C" }, // s4 has no score (outside scope)
  { _id: "s5" },                                                          // no company
];
const scores = { s1: { score: 10 }, s2: { score: 25 }, s3: { score: 7 }, s5: { score: 99 } };

describe("company risk roll-up", () => {
  const m = companyRiskRollup(sites, scores);
  test("takes the highest and mean of server-computed site scores", () => {
    expect(m.get("A")).toEqual({ top: 25, avg: 17.5, scoredSites: 2, topSiteId: "s2" });
    expect(m.get("B")?.top).toBe(7);
  });
  test("companies without a scored site, and sites without a company, are left out", () => {
    expect(m.has("C")).toBe(false);
    expect([...m.keys()].sort()).toEqual(["A", "B"]);
  });
  test("ignores non-finite scores", () => {
    expect(companyRiskRollup([{ _id: "x", organizationId: "Z" }], { x: { score: NaN } }).size).toBe(0);
  });
  test("chart rows: highest first, unscored omitted, limited", () => {
    const rows = [{ organizationId: "A", name: "Alpha" }, { organizationId: "B", name: "Beta" }, { organizationId: "C", name: "Gamma" }];
    expect(riskChartRows(rows, m)).toEqual([{ name: "Alpha", top: 25 }, { name: "Beta", top: 7 }]);
    expect(riskChartRows(rows, m, 1)).toHaveLength(1);
  });
  test("sort by risk puts unscored companies last both ways; CSV leaves them blank", () => {
    const base = { status: "approved" as const, sites: 1, openActions: 0, overdueActions: 0, incidents30d: 0 };
    const data: OversightRow[] = [
      { ...base, organizationId: "C", name: "Gamma" },
      { ...base, organizationId: "B", name: "Beta", topRisk: 7, avgRisk: 7 },
      { ...base, organizationId: "A", name: "Alpha", topRisk: 25, avgRisk: 17.5 },
    ];
    expect(sortOversight(data, "topRisk", "desc").map((r) => r.name)).toEqual(["Alpha", "Beta", "Gamma"]);
    expect(sortOversight(data, "topRisk", "asc").map((r) => r.name)).toEqual(["Beta", "Alpha", "Gamma"]);
    const line = toCsv([data[0]], OVERSIGHT_EXPORT_COLUMNS).split("\r\n")[1];
    expect(line).toBe("Gamma,approved,1,0,0,0,,,");
  });
});

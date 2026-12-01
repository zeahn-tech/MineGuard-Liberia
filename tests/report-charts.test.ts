import { describe, expect, test } from "bun:test";
import { countyChartRows, monthStackRows, riskBarRows } from "../src/lib/report-charts";

const county = (name: string, incidents: number, criticalFindings: number, overdue: number) => ({
  county: name, sites: 1, incidents, fatalities: 0, criticalFindings, overdueCorrectiveActions: overdue,
});

describe("report chart data", () => {
  test("county rows hide empty counties and sort busiest first", () => {
    const r = countyChartRows([county("Bomi", 0, 0, 0), county("Nimba", 2, 1, 0), county("Grand Gedeh", 5, 0, 1)]);
    expect(r.map((x) => x.county)).toEqual(["Grand Gedeh", "Nimba"]);
    expect(r[0]).toEqual({ county: "Grand Gedeh", incidents: 5, criticalFindings: 0, overdueActions: 1 });
  });

  test("county rows break ties by name and respect the limit", () => {
    const r = countyChartRows([county("B", 1, 0, 0), county("A", 1, 0, 0), county("C", 1, 0, 0)], 2);
    expect(r.map((x) => x.county)).toEqual(["A", "B"]);
    expect(countyChartRows([county("A", 1, 0, 0)], 0)).toEqual([]);
  });

  test("risk rows sort by score descending and label with code and name", () => {
    const site = (code: string, score: number) => ({ siteId: code, code, name: `Mine ${code}`, county: "Nimba", score, configVersion: 1 });
    const r = riskBarRows([site("S2", 10), site("S1", 30), site("S3", 10)]);
    expect(r.map((x) => x.value)).toEqual([30, 10, 10]);
    expect(r.map((x) => x.label)).toEqual(["S1 Mine S1", "S2 Mine S2", "S3 Mine S3"]);
    expect(riskBarRows([site("S1", 1), site("S2", 2)], 1)).toHaveLength(1);
  });

  test("month rows keep order and clamp bad numbers to zero", () => {
    const r = monthStackRows([
      { month: "2026-09", total: 4, safety: 2, labour: 1, conduct: 1, other: 0 },
      { month: "2026-10", total: Number.NaN, safety: -3, labour: 0, conduct: 0, other: 0 },
    ]);
    expect(r.map((x) => x.month)).toEqual(["2026-09", "2026-10"]);
    expect(r[1]).toEqual({ month: "2026-10", safety: 0, labour: 0, conduct: 0, other: 0, total: 0 });
  });
});

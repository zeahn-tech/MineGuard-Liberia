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

import { caStatusBars, companyChartRows, groupSliceRows, ministryCompanyRows, positionSplitRows, riskFactorRows } from "../src/lib/report-charts";

describe("more chart data", () => {
  test("position split treats overdue as part of open and active as part of sites", () => {
    const r = positionSplitRows({ sites: 10, activeSites: 7, openCorrectiveActions: 5, overdueCorrectiveActions: 2 });
    expect(r).toEqual([{ label: "Sites", a: 7, b: 3 }, { label: "Corrective actions", a: 2, b: 3 }]);
    expect(positionSplitRows({ sites: 2, activeSites: 9, openCorrectiveActions: 1, overdueCorrectiveActions: 4 })[0]).toEqual({ label: "Sites", a: 2, b: 0 });
    expect(positionSplitRows({})[1]).toEqual({ label: "Corrective actions", a: 0, b: 0 });
  });

  test("risk factors drop zero points and sort by points", () => {
    const r = riskFactorRows([{ label: "b", points: 5 }, { label: "z", points: 0 }, { label: "a", points: 5 }, { label: "c", points: 9 }]);
    expect(r.map((x) => x.label)).toEqual(["c", "a", "b"]);
  });

  test("company rows hide quiet companies and sort by overdue", () => {
    const r = companyChartRows([
      { name: "Quiet", openActions: 0, overdueActions: 0, incidents30d: 0 },
      { name: "A", openActions: 4, overdueActions: 1, incidents30d: 0 },
      { name: "B", openActions: 3, overdueActions: 3, incidents30d: 2 },
    ]);
    expect(r.map((x) => x.name)).toEqual(["B", "A"]);
    expect(r[0]).toEqual({ name: "B", overdue: 3, withinDeadline: 0, incidents30d: 2 });
  });

  test("corrective-action bars keep a fixed order and the given counts", () => {
    const r = caStatusBars({ needsResponse: 4, awaitingVerification: 1, overdue: 2, escalated: 0, closed: 7 });
    expect(r.map((x) => x.key)).toEqual(["needsResponse", "overdue", "escalated", "awaitingVerification", "closed"]);
    expect(r.map((x) => x.value)).toEqual([4, 2, 0, 1, 7]);
  });

  test("ministry company rows split total into serious open, other open and closed", () => {
    const r = ministryCompanyRows([
      { name: "A", total: 10, open: 4, serious_open: 1 },
      { name: "B", total: 3, open: 3, serious_open: 3 },
      { name: "C", total: 2, open: 9, serious_open: 9 },
    ]);
    expect(r.map((x) => x.name)).toEqual(["B", "C", "A"]);
    expect(r[2]).toEqual({ name: "A", seriousOpen: 1, otherOpen: 3, closed: 6, total: 10 });
    expect(r[1].closed).toBe(0);
  });

  test("group slices drop zeros, label, and sort largest first", () => {
    const r = groupSliceRows({ safety: 2, labour: 5, conduct: 0 }, { safety: "Unsafe", labour: "Labour" });
    expect(r.map((x) => x.label)).toEqual(["Labour", "Unsafe"]);
  });
});

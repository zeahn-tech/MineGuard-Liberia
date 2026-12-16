import { describe, expect, test } from "bun:test";

// ---------------------------------------------------------------------------
// Period charts, type/status breakdowns, corrective-action analytics, JSA, sites, CSV
// ---------------------------------------------------------------------------
import {
  DAY_MS,
  byStatus,
  byType,
  byWeekdayInPeriod,
  bucketStart,
  caAgeing,
  caBacklogOverTime,
  caTimeToClose,
  csvCell,
  findingsBySeverity,
  findingsByStatus,
  incidentTotals,
  incidentsOverTime,
  inPeriod,
  jsaHighestRisk,
  jsaOverTime,
  siteComparison,
  toCsv,
  byLocation,
  type IncidentLite as Lite,
} from "../src/lib/operator-analytics";

const at = (y: number, m: number, d: number, h = 12) => new Date(y, m - 1, d, h).getTime();
const NOW = at(2026, 12, 4);
const inc = (over: Partial<Lite> & { occurredAt: number }): Lite => ({ severity: "low", reportedById: "u1", ...over });

describe("periods", () => {
  test("windows include the boundary day and exclude the future", () => {
    expect(inPeriod(NOW - 29 * DAY_MS, NOW, "30d")).toBe(true);
    expect(inPeriod(NOW - 31 * DAY_MS, NOW, "30d")).toBe(false);
    expect(inPeriod(NOW + DAY_MS, NOW, "all")).toBe(false);
    expect(inPeriod(0, NOW, "all")).toBe(true);
    expect(inPeriod(Number.NaN, NOW, "all")).toBe(false);
  });
  test("weeks start on Monday", () => {
    // 4 Dec 2026 is a Friday; its week starts Monday 30 Nov.
    expect(new Date(bucketStart(NOW, "week")).getDate()).toBe(30);
    expect(new Date(bucketStart(NOW, "month")).getDate()).toBe(1);
  });
});

describe("incidentsOverTime", () => {
  test("zero-fills quiet buckets and splits near misses from other incidents", () => {
    const list = [
      inc({ occurredAt: at(2026, 12, 4), type: "near_miss" }),
      inc({ occurredAt: at(2026, 12, 4), type: "injury", injured: 2 }),
      inc({ occurredAt: at(2026, 12, 1), type: "fatality", fatalities: 1 }),
      inc({ occurredAt: at(2026, 5, 1), type: "injury" }), // outside 30 days
    ];
    const { bucket, points } = incidentsOverTime(list, NOW, "30d");
    expect(bucket).toBe("day");
    expect(points.length).toBeGreaterThanOrEqual(30);
    expect(points.reduce((n, p) => n + p.incidents, 0)).toBe(3);
    const last = points[points.length - 1];
    expect(last).toMatchObject({ incidents: 2, nearMisses: 1, otherIncidents: 1, injured: 2 });
    expect(points.reduce((n, p) => n + p.fatalities, 0)).toBe(1);
    expect(points.some((p) => p.incidents === 0)).toBe(true);
  });
  test("all time switches to years past 36 months, so nothing is left out", () => {
    const { bucket, points } = incidentsOverTime([inc({ occurredAt: at(2015, 1, 1) })], NOW, "all");
    expect(bucket).toBe("year");
    expect(points.length).toBe(new Date(NOW).getFullYear() - 2015 + 1);
    expect(points.reduce((n, p) => n + p.incidents, 0)).toBe(1);
  });
  test("all time never draws fewer than six months, so a young company still gets a timeline", () => {
    const one = incidentsOverTime([inc({ occurredAt: at(2026, 11, 20) })], NOW, "all");
    expect(one.bucket).toBe("month");
    expect(one.points.length).toBe(6);
    // July..December: the November incident is the fifth bucket, every other bucket is empty
    expect(one.points.map((p) => p.incidents)).toEqual([0, 0, 0, 0, 1, 0]);
    expect(incidentsOverTime([], NOW, "all").points.length).toBe(6);
    expect(jsaOverTime([], NOW, "all").points.length).toBe(6);
    expect(caBacklogOverTime([], NOW, "all").points.length).toBe(6);
  });
  test("an empty list still returns a readable axis", () => {
    expect(incidentsOverTime([], NOW, "90d").points.length).toBeGreaterThan(10);
  });
});

describe("incidentTotals", () => {
  test("near-miss ratio is null without other incidents", () => {
    const only = incidentTotals([inc({ occurredAt: NOW, type: "near_miss" })], NOW, "30d");
    expect(only.nearMissRatio).toBeNull();
    const mixed = incidentTotals(
      [
        inc({ occurredAt: NOW, type: "near_miss" }),
        inc({ occurredAt: NOW, type: "near_miss" }),
        inc({ occurredAt: NOW, type: "near_miss" }),
        inc({ occurredAt: NOW, type: "injury", injured: 1 }),
        inc({ occurredAt: NOW, type: "injury", injured: 3 }),
      ],
      NOW,
      "30d",
    );
    expect(mixed).toMatchObject({ incidents: 5, nearMisses: 3, otherIncidents: 2, injured: 4, nearMissRatio: 1.5 });
  });
  test("ignores negative or non-numeric casualty counts", () => {
    const t = incidentTotals([inc({ occurredAt: NOW, type: "injury", injured: -5, fatalities: Number.NaN })], NOW, "30d");
    expect(t.injured).toBe(0);
    expect(t.fatalities).toBe(0);
  });
});

describe("type, status and weekday breakdowns", () => {
  test("byType sorts largest first and prettifies", () => {
    const rows = byType([inc({ occurredAt: NOW, type: "near_miss" }), inc({ occurredAt: NOW, type: "near_miss" }), inc({ occurredAt: NOW, type: "fire" })]);
    expect(rows[0]).toMatchObject({ key: "near_miss", label: "Near miss", value: 2 });
    expect(rows[1].value).toBe(1);
  });
  test("byStatus keeps workflow order and zeros", () => {
    const rows = byStatus([inc({ occurredAt: NOW, status: "closed" })]);
    expect(rows.map((r) => r.key)).toEqual(["reported", "investigating", "closed"]);
    expect(rows.map((r) => r.value)).toEqual([0, 0, 1]);
  });
  test("weekday counts follow the selected window, not the calendar month", () => {
    const fri = at(2026, 11, 20); // a Friday in the previous month
    const rows = byWeekdayInPeriod([inc({ occurredAt: fri })], NOW, "90d");
    expect(rows.find((r) => r.day === "Fri")?.count).toBe(1);
    expect(byWeekdayInPeriod([inc({ occurredAt: fri })], NOW, "30d").find((r) => r.day === "Fri")?.count).toBe(1);
    expect(byWeekdayInPeriod([inc({ occurredAt: at(2026, 1, 2) })], NOW, "30d").every((r) => r.count === 0)).toBe(true);
  });
});

describe("byLocation grouping", () => {
  test("two sites that share a name stay separate and get their codes", () => {
    const rows = byLocation([
      inc({ occurredAt: NOW, siteId: "a", siteName: "North Pit", siteCode: "N1" }),
      inc({ occurredAt: NOW, siteId: "b", siteName: "North Pit", siteCode: "N2" }),
      inc({ occurredAt: NOW, siteId: "b", siteName: "North Pit", siteCode: "N2" }),
    ]);
    expect(rows).toEqual([
      { location: "North Pit (N2)", count: 2 },
      { location: "North Pit (N1)", count: 1 },
    ]);
  });
  test("without ids it still groups by name (older callers)", () => {
    expect(byLocation([inc({ occurredAt: NOW, siteName: "A" }), inc({ occurredAt: NOW, siteName: "A" })])).toEqual([{ location: "A", count: 2 }]);
  });
});

describe("siteComparison", () => {
  const sites = [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }, { id: "c", name: "Gamma" }];
  test("lists every site, busiest first, with outstanding actions", () => {
    const res = siteComparison(
      [inc({ occurredAt: NOW, siteId: "b" }), inc({ occurredAt: NOW, siteId: "b" }), inc({ occurredAt: NOW, siteId: "a" })],
      sites,
      [{ siteId: "c", status: "open" }, { siteId: "c", status: "escalated" }, { siteId: "a", status: "closed" }],
      NOW,
      "30d",
    );
    expect(res.rows.map((r) => [r.label, r.incidents, r.outstandingActions])).toEqual([["Beta", 2, 0], ["Alpha", 1, 0], ["Gamma", 0, 2]]);
    expect(res.totalSites).toBe(3);
  });
  test("actions are null when the viewer may not see them, and the list is capped", () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ id: `s${i}`, name: `S${i}` }));
    const res = siteComparison([], many, null, NOW, "30d", 10);
    expect(res.rows.length).toBe(10);
    expect(res.totalSites).toBe(12);
    expect(res.rows[0].outstandingActions).toBeNull();
  });
});

describe("findings breakdowns", () => {
  test("severity is critical-first and status is workflow-ordered with zeros kept", () => {
    expect(findingsBySeverity([{ severity: "high" }, { severity: "high" }]).map((r) => r.value)).toEqual([0, 2, 0, 0]);
    expect(findingsByStatus([{ status: "verified" }]).map((r) => r.key)).toEqual(["open", "acknowledged", "resolved", "verified"]);
  });
});

describe("corrective-action analytics", () => {
  const ca = (over: object) => ({ status: "open" as const, dueAt: NOW + DAY_MS, createdAt: NOW - 40 * DAY_MS, ...over });
  test("ageing bands count every action not yet verified or closed", () => {
    const rows = caAgeing(
      [
        ca({}),
        ca({ dueAt: NOW - 3 * DAY_MS }),
        ca({ dueAt: NOW - 20 * DAY_MS, status: "escalated" }),
        ca({ dueAt: NOW - 90 * DAY_MS, status: "in_progress" }),
        ca({ dueAt: NOW - 90 * DAY_MS, status: "closed", closedAt: NOW }),
        ca({ dueAt: NOW - 90 * DAY_MS, status: "submitted" }),
      ],
      NOW,
    );
    expect(rows.map((r) => r.value)).toEqual([1, 1, 1, 2]);
  });
  test("backlog is rebuilt from creation and closing dates", () => {
    const list = [
      ca({ createdAt: at(2026, 10, 1), dueAt: at(2026, 10, 20), status: "closed", closedAt: at(2026, 11, 10) }),
      ca({ createdAt: at(2026, 11, 5), dueAt: at(2026, 12, 20) }),
    ];
    const { points } = caBacklogOverTime(list, NOW, "12m");
    const byLabel = (m: number) => points.find((p) => p.t === new Date(2026, m - 1, 1).getTime())!;
    expect(byLabel(10)).toMatchObject({ backlog: 1, pastDeadline: 1 });
    expect(byLabel(11)).toMatchObject({ backlog: 1, pastDeadline: 0 }); // first closed on 10 Nov, second opened 5 Nov
    expect(points[points.length - 1].backlog).toBe(1);
  });
  test("time to close: average and median, ignoring open or malformed rows", () => {
    const t = caTimeToClose([
      ca({ status: "closed", createdAt: NOW - 10 * DAY_MS, closedAt: NOW }),
      ca({ status: "verified", createdAt: NOW - 20 * DAY_MS, closedAt: NOW }),
      ca({ status: "closed", createdAt: NOW, closedAt: NOW - DAY_MS }), // closed before created: ignored
      ca({}),
    ]);
    expect(t).toEqual({ closed: 2, averageDays: 15, medianDays: 15 });
    expect(caTimeToClose([])).toEqual({ closed: 0, averageDays: null, medianDays: null });
  });
});

describe("JSA analytics", () => {
  const jsa = (over: object) => ({ status: "approved" as const, created_at: new Date(NOW - DAY_MS).toISOString(), submitted_at: null, hazards: [], ...over });
  test("highest risk counts each JSA once and skips JSAs without hazards", () => {
    const rows = jsaHighestRisk([
      jsa({ hazards: [{ risk_level: "low" }, { risk_level: "critical" }] }),
      jsa({ hazards: [{ risk_level: "medium" }] }),
      jsa({ hazards: [] }),
    ]);
    expect(Object.fromEntries(rows.map((r) => [r.key, r.value]))).toEqual({ critical: 1, high: 0, medium: 1, low: 0 });
  });
  test("status per bucket, dated by submission when there is one", () => {
    const { points } = jsaOverTime(
      [jsa({}), jsa({ status: "rejected" }), jsa({ status: "submitted", submitted_at: new Date(NOW).toISOString() })],
      NOW,
      "30d",
    );
    const sum = (k: "approved" | "rejected" | "submitted" | "draft") => points.reduce((n, p) => n + p[k], 0);
    expect([sum("approved"), sum("rejected"), sum("submitted"), sum("draft")]).toEqual([1, 1, 1, 0]);
  });
});

describe("CSV export", () => {
  test("quotes commas, quotes and newlines", () => {
    expect(csvCell('a,"b"\nc')).toBe('"a,""b""\nc"');
    expect(csvCell(null)).toBe("");
  });
  test("defuses spreadsheet formulas", () => {
    for (const bad of ["=1+1", "+SUM(A1)", "-2", "@cmd", "\tx"]) expect(csvCell(bad).startsWith("'") || csvCell(bad).startsWith(`"'`)).toBe(true);
  });
  test("joins rows with CRLF and keeps numbers", () => {
    expect(toCsv(["a", "b"], [[1, "x"], [2, "y"]])).toBe("a,b\r\n1,x\r\n2,y");
  });
});

import { benchmarkDays, parseBenchmark } from "../src/lib/benchmark";

describe("benchmark client", () => {
  test("parses an available answer", () => {
    const b = parseBenchmark({ available: true, period_days: 90, you: { incidents_per_site: 1, injured_per_site: 0, near_miss_share: null }, national_median: { incidents_per_site: 2.5, injured_per_site: 0.5, near_miss_share: 33.3 } });
    expect(b).toEqual({ available: true, periodDays: 90, you: { incidentsPerSite: 1, injuredPerSite: 0, nearMissShare: null }, national: { incidentsPerSite: 2.5, injuredPerSite: 0.5, nearMissShare: 33.3 } });
  });
  test("keeps the reason when nothing may be shown, and never throws on odd input", () => {
    expect(parseBenchmark({ available: false, reason: "cohort_too_small", min_companies: 5 })).toEqual({ available: false, reason: "cohort_too_small", minCompanies: 5 });
    expect(parseBenchmark({ available: false, reason: "no_sites" }).available).toBe(false);
    for (const odd of [null, undefined, 7, "x", [], { available: "yes" }, { available: true, you: 3 }]) expect(() => parseBenchmark(odd)).not.toThrow();
    expect(parseBenchmark({ available: false, reason: "something new" })).toMatchObject({ available: false, reason: "error" });
  });
  test("maps analytics periods to days, with all time capped at two years", () => {
    expect(["30d", "90d", "12m", "all"].map((k) => benchmarkDays(k as "30d"))).toEqual([30, 90, 365, 730]);
  });
});

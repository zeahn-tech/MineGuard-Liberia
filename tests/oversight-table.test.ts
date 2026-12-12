import { describe, expect, test } from "bun:test";
import type { CompanyOversightRow } from "../src/lib/types";
import { DEFAULT_OVERSIGHT_FILTER, OVERSIGHT_EXPORT_COLUMNS, filterOversight, sortOversight } from "../src/lib/oversight-table";
import { toCsv } from "../src/lib/export-csv";

const row = (o: Partial<CompanyOversightRow> & { name: string }): CompanyOversightRow => ({
  organizationId: o.name, status: "approved", sites: 1, openActions: 0, overdueActions: 0, incidents30d: 0, ...o,
});
const rows = [
  row({ name: "Bomi Gold", sites: 3, overdueActions: 2, lastInspection: Date.UTC(2026, 10, 1) }),
  row({ name: "Atlantic Iron", sites: 5, status: "suspended" }),
  row({ name: "Cape Quarry", sites: 1, overdueActions: 0, lastInspection: Date.UTC(2026, 11, 1) }),
];

describe("oversight table tools", () => {
  test("default filter keeps every row", () => {
    expect(filterOversight(rows, DEFAULT_OVERSIGHT_FILTER)).toHaveLength(3);
  });
  test("search is case-insensitive on company name", () => {
    expect(filterOversight(rows, { ...DEFAULT_OVERSIGHT_FILTER, query: " IRON " }).map((r) => r.name)).toEqual(["Atlantic Iron"]);
  });
  test("status and overdue filters combine", () => {
    expect(filterOversight(rows, { ...DEFAULT_OVERSIGHT_FILTER, status: "needs_attention" }).map((r) => r.name)).toEqual(["Atlantic Iron"]);
    expect(filterOversight(rows, { ...DEFAULT_OVERSIGHT_FILTER, onlyOverdue: true }).map((r) => r.name)).toEqual(["Bomi Gold"]);
    expect(filterOversight(rows, { query: "", status: "needs_attention", onlyOverdue: true })).toHaveLength(0);
  });
  test("sorts numbers both ways and does not mutate the input", () => {
    const before = rows.map((r) => r.name);
    expect(sortOversight(rows, "sites", "desc").map((r) => r.name)).toEqual(["Atlantic Iron", "Bomi Gold", "Cape Quarry"]);
    expect(sortOversight(rows, "sites", "asc")[0].name).toBe("Cape Quarry");
    expect(rows.map((r) => r.name)).toEqual(before);
  });
  test("never-inspected companies sort last in both directions", () => {
    expect(sortOversight(rows, "lastInspection", "desc").map((r) => r.name)).toEqual(["Cape Quarry", "Bomi Gold", "Atlantic Iron"]);
    expect(sortOversight(rows, "lastInspection", "asc").map((r) => r.name)).toEqual(["Bomi Gold", "Cape Quarry", "Atlantic Iron"]);
  });
  test("CSV carries the filtered rows with an ISO inspection date and a blank for none", () => {
    const csv = toCsv(sortOversight(rows, "name", "asc"), OVERSIGHT_EXPORT_COLUMNS).split("\r\n");
    expect(csv[0].replace("\uFEFF", "")).toBe("Company,Status,Sites,Open actions,Overdue actions,Incidents (30 days),Highest site risk score,Average site risk score,Last inspection");
    expect(csv[1]).toBe("Atlantic Iron,suspended,5,0,0,0,,,");
    expect(csv[2]).toBe("Bomi Gold,approved,3,0,2,0,,,2026-11-01");
  });
});

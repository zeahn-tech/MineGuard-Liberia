// Company oversight table tools: search, filter, sort and CSV export.
// Pure functions over the rows mg_company_oversight already returned, which the database has
// scoped to the caller. Nothing here widens what a person can see.
import type { CompanyOversightRow } from "@/lib/types";
import type { ExportColumn } from "@/lib/export-csv";

/** The oversight row plus the risk roll-up the page attaches (undefined when no site is scored). */
export type OversightRow = CompanyOversightRow & { topRisk?: number; avgRisk?: number };

export type OversightSortKey =
  | "name" | "sites" | "openActions" | "overdueActions" | "incidents30d" | "lastInspection" | "topRisk" | "avgRisk";
export type SortDir = "asc" | "desc";
export type OversightStatusFilter = "all" | "approved" | "needs_attention";

export interface OversightFilter {
  query: string;
  status: OversightStatusFilter;
  onlyOverdue: boolean;
}

export const DEFAULT_OVERSIGHT_FILTER: OversightFilter = { query: "", status: "all", onlyOverdue: false };

/** Keep rows matching the search text (company name), status group and overdue switch. */
export function filterOversight(rows: readonly OversightRow[], f: OversightFilter): OversightRow[] {
  const q = f.query.trim().toLowerCase();
  return rows.filter((r) => {
    if (q && !r.name.toLowerCase().includes(q)) return false;
    if (f.status === "approved" && r.status !== "approved") return false;
    if (f.status === "needs_attention" && r.status === "approved") return false;
    if (f.onlyOverdue && r.overdueActions <= 0) return false;
    return true;
  });
}

/** Stable sort. Companies never inspected sort last in both directions; ties fall back to name. */
export function sortOversight(
  rows: readonly OversightRow[],
  key: OversightSortKey,
  dir: SortDir,
): OversightRow[] {
  const sign = dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (key === "name") return sign * a.name.localeCompare(b.name);
    if (key === "lastInspection") {
      const av = a.lastInspection;
      const bv = b.lastInspection;
      if (av === undefined && bv === undefined) return a.name.localeCompare(b.name);
      if (av === undefined) return 1;
      if (bv === undefined) return -1;
      return sign * (av - bv) || a.name.localeCompare(b.name);
    }
    if (key === "topRisk" || key === "avgRisk") {
      const av = a[key];
      const bv = b[key];
      if (av === undefined && bv === undefined) return a.name.localeCompare(b.name);
      if (av === undefined) return 1; // unscored companies sort last in both directions
      if (bv === undefined) return -1;
      return sign * (av - bv) || a.name.localeCompare(b.name);
    }
    return sign * (a[key] - b[key]) || a.name.localeCompare(b.name);
  });
}

export const OVERSIGHT_EXPORT_COLUMNS: ExportColumn<OversightRow>[] = [
  { header: "Company", value: (r) => r.name },
  { header: "Status", value: (r) => r.status },
  { header: "Sites", value: (r) => r.sites },
  { header: "Open actions", value: (r) => r.openActions },
  { header: "Overdue actions", value: (r) => r.overdueActions },
  { header: "Incidents (30 days)", value: (r) => r.incidents30d },
  { header: "Highest site risk score", value: (r) => r.topRisk },
  { header: "Average site risk score", value: (r) => r.avgRisk },
  { header: "Last inspection", value: (r) => (r.lastInspection ? new Date(r.lastInspection).toISOString().slice(0, 10) : "") },
];

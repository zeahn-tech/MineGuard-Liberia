// Company oversight table tools: search, filter, sort and CSV export.
// Pure functions over the rows mg_company_oversight already returned, which the database has
// scoped to the caller. Nothing here widens what a person can see.
import type { CompanyOversightRow } from "@/lib/types";
import type { ExportColumn } from "@/lib/export-csv";

/** The oversight row plus the risk roll-up the page attaches (undefined when no site is scored). */
export type OversightRow = CompanyOversightRow & {
  topRisk?: number;
  avgRisk?: number;
  /** Open and serious-open Worker Voice reports to the Ministry; undefined for people who may not see them. */
  voiceOpen?: number;
  voiceSerious?: number;
};

export type OversightSortKey =
  | "name" | "sites" | "openActions" | "overdueActions" | "incidents30d" | "lastInspection" | "topRisk" | "avgRisk" | "voiceOpen" | "voiceSerious";
export type SortDir = "asc" | "desc";
export type OversightStatusFilter = "all" | "approved" | "needs_attention";

export interface OversightFilter {
  query: string;
  status: OversightStatusFilter;
  onlyOverdue: boolean;
  /** Only companies with at least one open serious Worker Voice report. */
  seriousVoice: boolean;
}

export const DEFAULT_OVERSIGHT_FILTER: OversightFilter = { query: "", status: "all", onlyOverdue: false, seriousVoice: false };

/** Keep rows matching the search text (company name), status group and overdue switch. */
export function filterOversight(rows: readonly OversightRow[], f: OversightFilter): OversightRow[] {
  const q = f.query.trim().toLowerCase();
  return rows.filter((r) => {
    if (q && !r.name.toLowerCase().includes(q)) return false;
    if (f.status === "approved" && r.status !== "approved") return false;
    if (f.status === "needs_attention" && r.status === "approved") return false;
    if (f.onlyOverdue && r.overdueActions <= 0) return false;
    if (f.seriousVoice && !((r.voiceSerious ?? 0) > 0)) return false;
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
    if (key === "topRisk" || key === "avgRisk" || key === "voiceOpen" || key === "voiceSerious") {
      const av = a[key];
      const bv = b[key];
      if (av === undefined && bv === undefined) return a.name.localeCompare(b.name);
      if (av === undefined) return 1; // companies with no value sort last in both directions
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

const VOICE_EXPORT_COLUMNS: ExportColumn<OversightRow>[] = [
  { header: "Open worker reports", value: (r) => r.voiceOpen },
  { header: "Serious open worker reports", value: (r) => r.voiceSerious },
];

/** Export columns; the worker-report columns are added only for people who may see those counts. */
export function oversightExportColumns(withVoice: boolean): ExportColumn<OversightRow>[] {
  if (!withVoice) return OVERSIGHT_EXPORT_COLUMNS;
  const at = OVERSIGHT_EXPORT_COLUMNS.findIndex((c) => c.header === "Last inspection");
  return [...OVERSIGHT_EXPORT_COLUMNS.slice(0, at), ...VOICE_EXPORT_COLUMNS, ...OVERSIGHT_EXPORT_COLUMNS.slice(at)];
}

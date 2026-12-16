// ---------------------------------------------------------------------------
// REPORT / MINISTRY-VOICE CHART DATA — pure reshaping of figures the screens
// already hold (summary report, Ministry worker-report trends). Nothing here
// reads anything new, so scope / RLS is unchanged.
// ---------------------------------------------------------------------------
import type { SummaryReport } from "./reporting";
import type { MinistryTrends } from "./ministry-voice-review";

export interface CountyChartRow {
  county: string;
  incidents: number;
  criticalFindings: number;
  overdueActions: number;
}

/**
 * Counties for the grouped bar chart: only counties with something to show,
 * busiest first (incidents + critical findings + overdue actions), top `limit`.
 * Fatalities and site counts stay in the table beside the chart.
 */
export function countyChartRows(byCounty: SummaryReport["byCounty"], limit = 8): CountyChartRow[] {
  return byCounty
    .map((c) => ({
      county: c.county,
      incidents: c.incidents,
      criticalFindings: c.criticalFindings,
      overdueActions: c.overdueCorrectiveActions,
    }))
    .filter((c) => c.incidents + c.criticalFindings + c.overdueActions > 0)
    .sort(
      (a, b) =>
        b.incidents + b.criticalFindings + b.overdueActions - (a.incidents + a.criticalFindings + a.overdueActions) ||
        a.county.localeCompare(b.county),
    )
    .slice(0, Math.max(0, limit));
}

export interface RiskBarRow {
  label: string;
  county: string;
  value: number;
}

/** Highest-risk sites for the horizontal bar chart, highest score first. */
export function riskBarRows(top: SummaryReport["topRiskSites"], limit = 10): RiskBarRow[] {
  return [...top]
    .sort((a, b) => b.score - a.score || a.code.localeCompare(b.code))
    .slice(0, Math.max(0, limit))
    .map((s) => ({ label: [s.code, s.name].filter(Boolean).join(" "), county: s.county, value: s.score }));
}

export interface MonthStackRow {
  month: string;
  safety: number;
  labour: number;
  conduct: number;
  other: number;
  total: number;
}

/** Months in the order given (oldest to newest), negatives and NaN clamped to 0. */
export function monthStackRows(months: MinistryTrends["months"]): MonthStackRow[] {
  const n = (v: number) => (Number.isFinite(v) && v > 0 ? v : 0);
  return months.map((m) => ({
    month: m.month,
    safety: n(m.safety),
    labour: n(m.labour),
    conduct: n(m.conduct),
    other: n(m.other),
    total: n(m.total),
  }));
}

// ---- Summary report: position ----------------------------------------------

export interface SplitRow {
  label: string;
  a: number;
  b: number;
}

/** Two stacked bars from the report's "position" figures: sites (active / not active) and
 *  corrective actions (overdue / open within deadline). Overdue is a subset of open. */
export function positionSplitRows(position: Record<string, number>): SplitRow[] {
  const n = (v: number | undefined) => (typeof v === "number" && Number.isFinite(v) && v > 0 ? v : 0);
  const sites = n(position.sites);
  const active = Math.min(n(position.activeSites), sites);
  const open = n(position.openCorrectiveActions);
  const overdue = Math.min(n(position.overdueCorrectiveActions), open);
  return [
    { label: "Sites", a: active, b: sites - active },
    { label: "Corrective actions", a: overdue, b: open - overdue },
  ];
}

// ---- Site risk breakdown ----------------------------------------------------

export interface FactorRow { label: string; points: number }

/** Risk factors, most points first (ties by label); zero-point factors are dropped. */
export function riskFactorRows(factors: { label: string; points: number }[]): FactorRow[] {
  return factors
    .filter((f) => Number.isFinite(f.points) && f.points > 0)
    .map((f) => ({ label: f.label, points: f.points }))
    .sort((a, b) => b.points - a.points || a.label.localeCompare(b.label));
}

// ---- Company oversight ------------------------------------------------------

export interface CompanyActionRow {
  name: string;
  overdue: number;
  withinDeadline: number;
  incidents30d: number;
}

/** Companies with open actions or recent incidents, most overdue first, top `limit`. */
export function companyChartRows(
  rows: { name: string; openActions: number; overdueActions: number; incidents30d: number }[],
  limit = 10,
): CompanyActionRow[] {
  return rows
    .map((r) => {
      const overdue = Math.min(Math.max(0, r.overdueActions), Math.max(0, r.openActions));
      return { name: r.name, overdue, withinDeadline: Math.max(0, r.openActions) - overdue, incidents30d: Math.max(0, r.incidents30d) };
    })
    .filter((r) => r.overdue + r.withinDeadline + r.incidents30d > 0)
    .sort((a, b) => b.overdue - a.overdue || b.withinDeadline - a.withinDeadline || b.incidents30d - a.incidents30d || a.name.localeCompare(b.name))
    .slice(0, Math.max(0, limit));
}

/** Companies with incidents in the last 30 days, ranked by incidents (not by overdue actions). */
export function companyIncidentRows(rows: { name: string; incidents30d: number }[], limit = 10) {
  return rows
    .filter((r) => r.incidents30d > 0)
    .map((r) => ({ name: r.name, incidents30d: r.incidents30d }))
    .sort((a, b) => b.incidents30d - a.incidents30d || a.name.localeCompare(b.name))
    .slice(0, Math.max(0, limit));
}

// ---- Corrective actions page --------------------------------------------------

export interface CountBar { key: string; label: string; value: number }

/** Not mutually exclusive (an overdue action is also waiting on the company), so shown as
 *  separate bars rather than as parts of a whole. */
export function caStatusBars(c: { needsResponse: number; awaitingVerification: number; overdue: number; escalated: number; closed: number }): CountBar[] {
  return [
    { key: "needsResponse", label: "Waiting on the company", value: c.needsResponse },
    { key: "overdue", label: "Overdue", value: c.overdue },
    { key: "escalated", label: "Escalated", value: c.escalated },
    { key: "awaitingVerification", label: "Awaiting verification", value: c.awaitingVerification },
    { key: "closed", label: "Verified or closed", value: c.closed },
  ];
}

// ---- Ministry worker-report overview ------------------------------------------

export interface MinistryCompanyRow { name: string; seriousOpen: number; otherOpen: number; closed: number; total: number }

/** Companies by open reports: serious open, other open, and the rest (closed). Counts of what
 *  workers reported, never findings; top `limit` by serious open then open. */
export function ministryCompanyRows(
  by: { name: string; total: number; open: number; serious_open: number }[],
  limit = 8,
): MinistryCompanyRow[] {
  return by
    .map((c) => {
      const total = Math.max(0, c.total);
      const open = Math.min(Math.max(0, c.open), total);
      const seriousOpen = Math.min(Math.max(0, c.serious_open), open);
      return { name: c.name, seriousOpen, otherOpen: open - seriousOpen, closed: total - open, total };
    })
    .sort((a, b) => b.seriousOpen - a.seriousOpen || b.seriousOpen + b.otherOpen - (a.seriousOpen + a.otherOpen) || b.total - a.total || a.name.localeCompare(b.name))
    .slice(0, Math.max(0, limit));
}

/** Report groups for the donut, largest first, zero groups dropped. */
export function groupSliceRows(byGroup: Record<string, number>, labels: Record<string, string>): { key: string; label: string; value: number }[] {
  return Object.entries(byGroup)
    .filter(([, v]) => Number.isFinite(v) && v > 0)
    .map(([key, value]) => ({ key, label: labels[key] ?? key, value }))
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
}

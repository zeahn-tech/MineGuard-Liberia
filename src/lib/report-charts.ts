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

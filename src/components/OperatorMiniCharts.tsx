// ---------------------------------------------------------------------------
// Small company charts that sit above the lists on the Overview, Incidents, Findings, Corrective
// actions and Sites pages. They reuse the aggregation in lib/operator-analytics.ts, so a figure
// here always matches the Safety analytics page. Each hides itself when there is nothing to show.
// ---------------------------------------------------------------------------
import { Link } from "react-router";
import { ChartCard } from "@/components/BarList";
import { HBars, type HBarRow } from "@/components/HBars";
import { KeyedColumns } from "@/components/OperatorCharts";
import {
  byStatus,
  byType,
  caAgeing,
  findingsBySeverity,
  findingsByStatus,
  siteComparison,
  type CaLite,
  type IncidentLite,
  type SiteLite,
} from "@/lib/operator-analytics";

const SEV_COLORS = { critical: "red", high: "orange", medium: "amber", low: "teal" } as const;
const STATUS_COLORS = { reported: "amber", investigating: "navy", closed: "green", open: "amber", acknowledged: "navy", resolved: "teal", verified: "green" } as const;
const AGEING_COLORS = { notDue: "teal", d1_7: "amber", d8_30: "orange", d31: "red" } as const;
const grid = "grid min-w-0 gap-3 md:grid-cols-2";

/** Incidents page: what kinds of incident, and where they stand with the oversight staff. */
export function IncidentBreakdownCharts({ incidents }: { incidents: IncidentLite[] }) {
  const types: HBarRow[] = byType(incidents).map((r) => ({ key: r.key, label: r.label, value: r.value }));
  return (
    <section aria-label="Incident charts" className={grid}>
      <ChartCard title="By type" note="All incidents your company has reported.">
        {types.length === 0 ? <p className="py-6 text-center text-sm text-muted-foreground">No incidents reported yet.</p> : <HBars rows={types} ariaLabel="Incidents by type" showShare />}
      </ChartCard>
      <ChartCard title="By investigation status" note="Kept up to date by your company administrator.">
        <KeyedColumns rows={byStatus(incidents)} colors={STATUS_COLORS} title="Incidents by investigation status" height={180} emptyText="No incidents reported yet." />
      </ChartCard>
    </section>
  );
}

/** Findings page and Overview: how serious the findings are and how far along they are. */
export function FindingsCharts({ findings }: { findings: { severity: "critical" | "high" | "medium" | "low"; status: string }[] }) {
  return (
    <section aria-label="Findings charts" className={grid}>
      <ChartCard title="Findings by severity">
        <KeyedColumns rows={findingsBySeverity(findings)} colors={SEV_COLORS} title="Findings by severity" height={180} emptyText="No findings recorded yet." />
      </ChartCard>
      <ChartCard title="Findings by status">
        <KeyedColumns rows={findingsByStatus(findings)} colors={STATUS_COLORS} title="Findings by status" height={180} emptyText="No findings recorded yet." />
      </ChartCard>
    </section>
  );
}

/** Corrective actions page: how overdue the outstanding actions are. */
export function CaAgeingChart({ actions, now }: { actions: CaLite[]; now: number }) {
  const rows = caAgeing(actions, now);
  return (
    <ChartCard title="Outstanding actions by days overdue" note="Actions that still need your response, by days past their deadline.">
      <KeyedColumns rows={rows} colors={AGEING_COLORS} title="Outstanding corrective actions by days overdue" height={180} emptyText="No outstanding corrective actions." />
    </ChartCard>
  );
}

/** Sites page: incidents in the last 90 days and outstanding corrective actions, side by side. */
export function SiteComparisonCharts({
  incidents,
  sites,
  actions,
  now,
}: {
  incidents: IncidentLite[];
  sites: SiteLite[];
  actions: { siteId: string; status: CaLite["status"] }[] | null;
  now: number;
}) {
  if (sites.length === 0) return null; // the Sites page has its own empty state
  const { rows, totalSites } = siteComparison(incidents, sites, actions, now, "90d", 10);
  const inc: HBarRow[] = rows.filter((r) => r.incidents > 0).map((r) => ({ key: r.siteId, label: r.label, value: r.incidents }));
  const open: HBarRow[] = rows
    .filter((r) => (r.outstandingActions ?? 0) > 0)
    .sort((a, b) => (b.outstandingActions ?? 0) - (a.outstandingActions ?? 0))
    .map((r) => ({ key: r.siteId, label: r.label, value: r.outstandingActions ?? 0 }));
  const cap = totalSites > 10 ? ` Showing the 10 busiest of ${totalSites} sites.` : "";
  return (
    <section aria-label="Site comparison charts" className={grid}>
      <ChartCard title="Incidents by site, last 90 days" note={`Counts, not rates: a larger site will normally report more.${cap}`}>
        {inc.length === 0 ? <p className="text-xs text-muted-foreground">No incidents at your sites in the last 90 days.</p> : <HBars rows={inc} color="navy" ariaLabel="Incidents by site, last 90 days" />}
      </ChartCard>
      {actions !== null && (
        <ChartCard title="Outstanding corrective actions by site" note="Open, in progress or escalated.">
          {open.length === 0 ? <p className="text-xs text-muted-foreground">No outstanding corrective actions.</p> : <HBars rows={open} color="amber" ariaLabel="Outstanding corrective actions by site" />}
        </ChartCard>
      )}
      <p className="text-xs text-muted-foreground md:col-span-2">
        More detail, with a time period and export, is on the <Link to="/operate/analytics" className="text-primary underline-offset-4 hover:underline">Safety analytics</Link> page.
      </p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// BENCHMARK — your company next to the national median. Medians only: the database returns
// nothing unless at least 5 companies are in the comparison, and never a company or a ranking.
// ---------------------------------------------------------------------------
import type { Benchmark } from "@/lib/benchmark";

const METRICS = [
  { key: "incidentsPerSite", label: "Incidents per site", unit: "" },
  { key: "injuredPerSite", label: "People injured per site", unit: "" },
  { key: "nearMissShare", label: "Near misses as a share of incidents", unit: "%" },
] as const;

export function BenchmarkChart({ benchmark }: { benchmark: Benchmark }) {
  if (!benchmark.available) {
    if (benchmark.reason === "cohort_too_small") {
      return (
        <p className="text-sm text-muted-foreground">
          The comparison appears once at least {benchmark.minCompanies ?? 5} approved companies have registered sites, so no single company can be picked out of the figures.
        </p>
      );
    }
    if (benchmark.reason === "no_sites") return <p className="text-sm text-muted-foreground">Register a site to see how your company compares.</p>;
    return null;
  }
  const rows = METRICS.map((m) => ({ ...m, you: benchmark.you[m.key], national: benchmark.national[m.key] })).filter((r) => r.you !== null || r.national !== null);
  const summary = rows
    .map((r) => `${r.label}: your company ${r.you ?? "no data"}${r.unit}, national median ${r.national ?? "not shown"}${r.unit}`)
    .join("; ");
  return (
    <div role="img" aria-label={`Your company compared with the national median. ${summary}`} className="space-y-4">
      {rows.map((r) => {
        const max = Math.max(r.you ?? 0, r.national ?? 0, 0.1);
        const bar = (v: number | null, tone: string) => (
          <div className="flex items-center gap-2">
            <div className="h-3 min-w-0 flex-1 bg-muted/40">
              <div className={`h-full ${tone}`} style={{ width: `${v === null ? 0 : Math.max(2, (v / max) * 100)}%` }} />
            </div>
            <span className="w-14 shrink-0 text-right text-xs tabular-nums">{v === null ? "—" : `${v}${r.unit}`}</span>
          </div>
        );
        return (
          <div key={r.key} className="min-w-0">
            <p className="text-xs text-muted-foreground">{r.label}</p>
            <div className="mt-1 space-y-1">
              <div className="flex items-center gap-2"><span className="w-24 shrink-0 text-xs">Your company</span><div className="min-w-0 flex-1">{bar(r.you, "bg-[#013f72] dark:bg-[#5b9bd5]")}</div></div>
              <div className="flex items-center gap-2"><span className="w-24 shrink-0 text-xs">National median</span><div className="min-w-0 flex-1">{bar(r.national, "bg-muted-foreground/60")}</div></div>
            </div>
          </div>
        );
      })}
    </div>
  );
}

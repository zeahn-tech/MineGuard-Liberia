// RISK MONITORING for Ministry staff, over exactly the JSAs the register is showing (same scope, same filters).
// Every figure is a COUNT OF JSAs, at each JSA's highest-rated hazard. These are not incident rates or safety-performance
// measures: there is no hours-worked or workforce denominator, and a company with more sites or more JSAs will count more.
// A "share" is only ever the share of the JSAs in that same row.
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { levelChipClass } from "@/lib/severity";
import type { RegisterFilters } from "@/lib/jsa-register";
import { fetchRiskReport, type RiskGroup, type RiskReport } from "@/lib/jsa-integration";

const SEG: Record<"critical" | "high" | "medium" | "low", string> = { critical: "bg-red-700", high: "bg-orange-500", medium: "bg-amber-500", low: "bg-teal-600" };
const day = (v: string) => new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const period = (v: string, grain: "week" | "month") => new Date(`${v}T00:00:00Z`).toLocaleDateString("en-GB", grain === "month" ? { month: "short", year: "numeric", timeZone: "UTC" } : { day: "numeric", month: "short", timeZone: "UTC" });
const rangeText = (f: RegisterFilters) => (f.from && f.to ? `Submitted ${day(f.from)} – ${day(f.to)}` : f.from ? `Submitted from ${day(f.from)}` : f.to ? `Submitted up to ${day(f.to)}` : "All submission dates");

function Stat({ label, value, onClick, hint }: { label: string; value: number; onClick?: () => void; hint?: string }) {
  const body = (<><span className="block text-xs uppercase tracking-wide text-muted-foreground">{label}</span><span className="stat-figure block text-2xl tabular-nums">{value.toLocaleString()}</span>{hint && <span className="block text-xs text-muted-foreground">{hint}</span>}</>);
  return onClick
    ? <button type="button" onClick={onClick} className="min-w-0 border border-border p-3 text-left hover:bg-muted/50 focus-visible:outline focus-visible:outline-2">{body}</button>
    : <div className="min-w-0 border border-border p-3">{body}</div>;
}

function Groups({ title, rows, onPick, empty }: { title: string; rows: RiskGroup[]; onPick: (g: RiskGroup) => void; empty: string }) {
  const max = Math.max(1, ...rows.map((r) => r.total));
  return (
    <div className="min-w-0 space-y-1">
      <h4 className="text-sm font-medium">{title}</h4>
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">{empty}</p> : (
        <ul className="space-y-2">
          {rows.map((r) => (
            <li key={r.key} className="min-w-0">
              <div className="flex items-baseline justify-between gap-2 text-sm">
                <button type="button" onClick={() => onPick(r)} className="min-w-0 truncate text-left underline underline-offset-2" title={`Open these JSAs in the register`}>{r.label}</button>
                <span className="shrink-0 tabular-nums text-muted-foreground">{r.total.toLocaleString()} JSA{r.total === 1 ? "" : "s"}</span>
              </div>
              {r.sub && <p className="truncate text-xs text-muted-foreground">{r.sub}</p>}
              <div role="img" aria-label={`${r.label}: ${r.total} JSAs. ${r.critical} critical, ${r.high} high, ${r.medium} medium, ${r.low} low.`} className="mt-1 flex h-2.5 overflow-hidden bg-muted" style={{ width: `${Math.max(4, (r.total / max) * 100)}%` }}>
                {(["critical", "high", "medium", "low"] as const).map((k) => r[k] > 0 && <span key={k} className={SEG[k]} style={{ width: `${(r[k] / r.total) * 100}%` }} />)}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">{r.critical} critical · {r.high} high · {r.medium} medium · {r.low} low</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function JsaRiskMonitor({ filters, onPick }: { filters: RegisterFilters; onPick: (patch: Partial<RegisterFilters>) => void }) {
  const key = JSON.stringify(filters);
  const [state, setState] = useState<{ key: string; report: RiskReport | "error" } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let live = true;
    fetchRiskReport(filters).then((r) => live && setState({ key, report: r }), () => live && setState({ key, report: "error" }));
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);
  const current = state?.key === key ? state.report : null;
  const failed = current === "error";
  const previous = state && state.report !== "error" ? state.report : null;   // keep the previous figures on screen while new ones load
  const shown: RiskReport | null = current && current !== "error" ? current : previous;
  const stale = current === null && shown !== null;

  return (
    <div className="min-w-0 space-y-4" aria-busy={current === null}>
      <p className="text-sm text-muted-foreground">{rangeText(filters)}. Counts of JSAs by their highest-rated hazard, for the JSAs shown in the register. Not incident rates or safety-performance figures: there is no hours-worked denominator.</p>
      {failed ? (
        <div role="alert" className="space-y-2 text-sm"><p>The risk figures could not be loaded.</p><Button size="sm" variant="outline" onClick={() => setTick((t) => t + 1)}>Try again</Button></div>
      ) : shown === null ? (
        <div role="status" aria-label="Loading risk figures" className="grid gap-3 sm:grid-cols-4"><Skeleton className="h-20" /><Skeleton className="h-20" /><Skeleton className="h-20" /><Skeleton className="h-20" /></div>
      ) : shown.total === 0 ? (
        <p className="text-sm text-muted-foreground">No submitted JSAs match these filters within your scope, so there is nothing to chart. Widen the dates or clear a filter.</p>
      ) : (
        <div className={`space-y-5 ${stale ? "opacity-60" : ""}`}>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <Stat label="JSAs" value={shown.total} hint="submitted, in this view" />
            <Stat label="High or critical" value={shown.highCritical.total} onClick={() => onPick({ risk: ["high", "critical"] })} hint="highest hazard rating" />
            <Stat label="Approved" value={shown.highCritical.approved} hint="of high or critical" onClick={() => onPick({ risk: ["high", "critical"], status: ["approved"] })} />
            <Stat label="Awaiting review" value={shown.highCritical.pending} onClick={() => onPick({ risk: ["high", "critical"], status: ["submitted"] })} hint={shown.highCritical.returned > 0 ? `of high or critical · ${shown.highCritical.returned} returned for changes` : "of high or critical"} />
          </div>

          <div className="grid gap-5 md:grid-cols-3">
            <Groups title="By county" rows={shown.byCounty} empty="No counties." onPick={(g) => onPick({ county: g.label })} />
            <Groups title="By mining company" rows={shown.byCompany} empty="No companies." onPick={(g) => onPick({ company: g.key })} />
            <Groups title="By mining site" rows={shown.bySite} empty="No sites." onPick={(g) => onPick({ site: g.key })} />
          </div>
          <p className="text-xs text-muted-foreground">Each bar is split by the highest-rated hazard of the JSAs in that row; compare rows by what share of their own JSAs are high or critical, not by length alone. The top 15 are shown.</p>

          <div className="min-w-0 space-y-1">
            <h4 className="text-sm font-medium">Over time ({shown.trend.grain === "week" ? "by week" : "by month"} of submission)</h4>
            <ul className="space-y-1">
              {(() => { const max = Math.max(1, ...shown.trend.points.map((p) => p.total)); return shown.trend.points.map((p) => (
                <li key={p.period} className="grid grid-cols-[6rem_1fr_auto] items-center gap-2 text-sm">
                  <span className="text-muted-foreground">{period(p.period, shown.trend.grain)}</span>
                  <div role="img" aria-label={`${period(p.period, shown.trend.grain)}: ${p.total} JSAs, ${p.highCritical} high or critical`} className="relative h-2.5 bg-muted">
                    <span className="absolute inset-y-0 left-0 bg-primary/40" style={{ width: `${(p.total / max) * 100}%` }} />
                    <span className="absolute inset-y-0 left-0 bg-red-700" style={{ width: `${(p.highCritical / max) * 100}%` }} />
                  </div>
                  <span className="tabular-nums text-muted-foreground">{p.total} · {p.highCritical} high/critical</span>
                </li>)); })()}
            </ul>
          </div>

          <div className="min-w-0 space-y-1">
            <h4 className="text-sm font-medium">Hazards that recur across JSAs</h4>
            {shown.recurring.length === 0 ? <p className="text-sm text-muted-foreground">No hazard appears in two or more JSAs in this view.</p> : (
              <ul className="space-y-1 text-sm">
                {shown.recurring.map((h) => (
                  <li key={h.hazard} className="break-words">
                    {h.topRisk && <span className={`mr-2 rounded border px-1.5 py-0.5 text-xs uppercase tracking-wide ${levelChipClass(h.topRisk)}`}>{h.topRisk}</span>}
                    <button type="button" onClick={() => onPick({ q: h.hazard })} className="underline underline-offset-2">{h.hazard}</button>
                    <span className="text-muted-foreground"> · {h.jsas} JSAs · {h.sites} site{h.sites === 1 ? "" : "s"} · {h.companies} compan{h.companies === 1 ? "y" : "ies"}</span>
                  </li>
                ))}
              </ul>
            )}
            <p className="text-xs text-muted-foreground">Matched on the hazard wording entered (ignoring case and extra spaces). The same hazard worded differently is counted separately, and the company's own description is used.</p>
          </div>
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// COMMAND-CENTER TRENDS (§19, Session 9) — time-series and geographic trends.
//
// Every number comes from SQL (api.stats.trendSeries / trendGeo →
// mg_trend_series / mg_trend_geo, SECURITY INVOKER): the panel can only show
// what the signed-in account's RLS lets it read. The chart has a text
// equivalent (a table) so the same figures are available without sight.
// ---------------------------------------------------------------------------

import { compactTick } from "@/lib/chart-labels";
import { ChartCsv } from "@/components/ChartCsv";
import { useState } from "react";
import { Bar, BarChart, CartesianGrid, Cell, Line, LineChart, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { BAR_SIZE, COLORS, rowsHeight } from "@/lib/chart-theme";
import { ArrowDownRight, ArrowUpRight, Minus } from "lucide-react";
import { useQuery } from "@/lib/backend-react";
import { api } from "@/lib/backend";
import { TREND_METRICS, trendMetricLabel, type TrendBucket, type TrendMetric } from "@/lib/reporting";
import { Skeleton } from "@/components/ui/skeleton";

const BUCKETS: { key: TrendBucket; label: string }[] = [
  { key: "day", label: "Daily" },
  { key: "week", label: "Weekly" },
  { key: "month", label: "Monthly" },
];

function bucketLabel(iso: string, bucket: TrendBucket): string {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  return bucket === "month"
    ? d.toLocaleDateString(undefined, { month: "short", year: "2-digit", timeZone: "UTC" })
    : d.toLocaleDateString(undefined, { day: "numeric", month: "short", timeZone: "UTC" });
}

export default function TrendsPanel() {
  const [metric, setMetric] = useState<TrendMetric>("incidents");
  const [bucket, setBucket] = useState<TrendBucket>("month");

  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  // Both dates, in order, or the default window.
  const range = from && to && from <= to ? { from, to } : {};
  const series = useQuery(api.stats.trendSeries, { metric, bucket, ...range });
  // The geographic view compares the SAME window with the one before it.
  const geo = useQuery(
    api.stats.trendGeo,
    series ? { metric, from: series.from, to: series.to } : "skip",
  );

  const label = trendMetricLabel(metric);
  const data = (series?.points ?? []).map((p) => ({ name: bucketLabel(p.bucket, bucket), value: p.value }));

  return (
    <section aria-labelledby="trends-heading" className="min-w-0 space-y-4 border border-border bg-card p-4">
      <div className="flex flex-wrap items-end justify-between gap-3 border-b border-border pb-3">
        <div className="min-w-0">
          <p className="kicker">Trends</p>
          <h2 id="trends-heading" className="display text-xl break-words">{label} over time</h2>
        </div>
        <div className="flex min-w-0 flex-wrap gap-3">
          <label className="flex min-w-0 items-center text-xs text-muted-foreground">
            Measure
            <select
              className="ml-2 min-w-0 max-w-full rounded-sm border border-border bg-background px-2 py-1 text-sm text-foreground"
              value={metric}
              onChange={(e) => setMetric(e.target.value as TrendMetric)}
            >
              {TREND_METRICS.map((m) => (
                <option key={m.key} value={m.key}>{m.label}</option>
              ))}
            </select>
          </label>
          <label className="flex min-w-0 items-center text-xs text-muted-foreground">
            Period
            <select
              className="ml-2 min-w-0 max-w-full rounded-sm border border-border bg-background px-2 py-1 text-sm text-foreground"
              value={bucket}
              onChange={(e) => setBucket(e.target.value as TrendBucket)}
            >
              {BUCKETS.map((b) => (
                <option key={b.key} value={b.key}>{b.label}</option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <div className="flex flex-wrap items-end gap-3 text-xs text-muted-foreground">
        {([["From", from, setFrom], ["To", to, setTo]] as const).map(([name, value, set]) => (
          <label key={name} className="flex items-center gap-2">
            {name}
            <input type="date" value={value} onChange={(e) => set(e.target.value)} className="min-h-8 rounded-sm border border-border bg-background px-2 text-sm text-foreground" />
          </label>
        ))}
        {(from || to) && (
          <button type="button" className="min-h-8 underline underline-offset-2" onClick={() => { setFrom(""); setTo(""); }}>
            Reset dates
          </button>
        )}
        <p>{from && to && from > to ? "“From” must be before “To”." : "Without dates: the last 30 days, 12 weeks or 12 months."}</p>
      </div>

      {series === undefined ? (
        <div role="status" aria-busy="true" className="space-y-2 py-4">
          <span className="sr-only">Loading trend…</span>
          <Skeleton className="h-4 w-1/3 motion-reduce:animate-none" aria-hidden="true" />
          <Skeleton className="h-40 w-full motion-reduce:animate-none" aria-hidden="true" />
        </div>
      ) : series === null ? (
        <p className="py-6 text-sm text-muted-foreground">No trend data for this account.</p>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            {series.total.toLocaleString()} in total, {series.from} to {series.to} (UTC). Only records
            visible to your account are counted.
          </p>
          <div className="h-48 w-full" role="img" aria-label={`${label} per ${bucket}, ${series.from} to ${series.to}`}>
            <ChartContainer config={{ value: { label, theme: COLORS.navy } } satisfies ChartConfig} className="aspect-auto h-full w-full">
              {bucket === "month" ? (
                <BarChart data={data} barSize={BAR_SIZE} margin={{ top: 4, right: 4, bottom: 0, left: -20 }}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="name" tickLine={false} axisLine={false} tick={{ fontSize: 10 }} interval="preserveStartEnd" />
                  <YAxis tickFormatter={compactTick} allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Bar dataKey="value" fill="var(--color-value)" radius={[2, 2, 0, 0]} isAnimationActive={false} />
                </BarChart>
              ) : (
                <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: -20 }}>
                  <CartesianGrid vertical={false} />
                  <XAxis dataKey="name" tickLine={false} axisLine={false} tick={{ fontSize: 10 }} interval="preserveStartEnd" />
                  <YAxis tickFormatter={compactTick} allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
                  <ChartTooltip content={<ChartTooltipContent />} />
                  <Line type="monotone" dataKey="value" stroke="var(--color-value)" strokeWidth={2} dot={{ r: 2.5 }} activeDot={{ r: 5 }} isAnimationActive={false} />
                </LineChart>
              )}
            </ChartContainer>
          </div>
          <ChartCsv name={`${label} per ${bucket}`} headers={["Period starting", label]} rows={series.points.map((p) => [p.bucket, p.value])} />
          <details className="text-xs">
            <summary className="cursor-pointer text-muted-foreground">Show as table</summary>
            <div className="mt-2 overflow-x-auto"><table className="w-full">
              <caption className="sr-only">{label} per {bucket}</caption>
              <thead>
                <tr className="text-left text-muted-foreground">
                  <th scope="col" className="py-1 pr-4 font-normal">Period starting</th>
                  <th scope="col" className="py-1 text-right font-normal">{label}</th>
                </tr>
              </thead>
              <tbody>
                {series.points.map((p) => (
                  <tr key={p.bucket} className="border-t border-border/60">
                    <td className="py-1 pr-4">{p.bucket}</td>
                    <td className="py-1 text-right tabular-nums">{p.value.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          </details>
        </>
      )}

      <div className="min-w-0">
        <h3 className="kicker mb-2 break-words">By county — latest window vs the one before</h3>
        {geo === undefined || geo === null ? (
          <p className="text-sm text-muted-foreground">{series === null ? "—" : "Loading…"}</p>
        ) : geo.rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">Nothing recorded in either window.</p>
        ) : (
          <>
          <CountyChangeChart rows={geo.rows} label={label} />
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <caption className="sr-only">
              {label} by county, {geo.from} to {geo.to}, compared with {geo.previousFrom} to {geo.previousTo}
            </caption>
            <thead>
              <tr className="text-left text-xs text-muted-foreground">
                <th scope="col" className="py-1 font-normal">County</th>
                <th scope="col" className="py-1 text-right font-normal">Now</th>
                <th scope="col" className="py-1 text-right font-normal">Before</th>
                <th scope="col" className="py-1 text-right font-normal">Change</th>
              </tr>
            </thead>
            <tbody>
              {geo.rows.map((r) => {
                const Icon = r.delta > 0 ? ArrowUpRight : r.delta < 0 ? ArrowDownRight : Minus;
                return (
                  <tr key={r.county} className="border-t border-border/60">
                    <th scope="row" className="py-1.5 text-left font-normal">{r.county}</th>
                    <td className="py-1.5 text-right tabular-nums">{r.value.toLocaleString()}</td>
                    <td className="py-1.5 text-right tabular-nums text-muted-foreground">{r.previous.toLocaleString()}</td>
                    <td className="py-1.5 text-right tabular-nums">
                      <span className="inline-flex items-center justify-end gap-1">
                        <Icon className="size-3" aria-hidden="true" />
                        {r.delta > 0 ? "+" : ""}{r.delta.toLocaleString()}
                        {r.changePct !== null ? ` (${r.changePct > 0 ? "+" : ""}${r.changePct}%)` : " (new)"}
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table></div>
          </>
        )}
      </div>
    </section>
  );
}

/** Change per county versus the previous window: up bars (navy) and down bars (teal) around zero.
 *  Direction is also written in the table below, so colour is never the only cue. */
function CountyChangeChart({ rows, label }: { rows: { county: string; delta: number }[]; label: string }) {
  const data = rows.filter((r) => r.delta !== 0).sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta) || a.county.localeCompare(b.county)).slice(0, 10);
  if (data.length === 0) return null;
  const summary = data.map((r) => `${r.county}: ${r.delta > 0 ? "+" : ""}${r.delta}`).join("; ");
  return (
    <div role="img" aria-label={`Change in ${label} by county. ${summary}`} className="mb-3 min-w-0">
      <ChartContainer
        config={{ delta: { label: "Change", theme: COLORS.navy }, up: { label: "Up", theme: COLORS.navy }, down: { label: "Down", theme: COLORS.teal } } satisfies ChartConfig}
        className="aspect-auto w-full"
        style={{ height: rowsHeight(data.length) }}
      >
        <BarChart data={data} layout="vertical" barSize={BAR_SIZE} margin={{ top: 0, right: 16, bottom: 0, left: 0 }}>
          <CartesianGrid horizontal={false} />
          <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
          <YAxis type="category" dataKey="county" width={90} tickLine={false} axisLine={false} interval={0} tick={{ fontSize: 10 }} />
          <ChartTooltip content={<ChartTooltipContent hideLabel />} />
          <Bar dataKey="delta" radius={2} isAnimationActive={false}>
            {data.map((r) => <Cell key={r.county} fill={r.delta > 0 ? "var(--color-up)" : "var(--color-down)"} />)}
          </Bar>
        </BarChart>
      </ChartContainer>
    </div>
  );
}

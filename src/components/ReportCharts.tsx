// ---------------------------------------------------------------------------
// SUMMARY-REPORT CHARTS — a visual companion to the report's county table and
// risk list. Both reuse figures the report already holds; the table and list
// stay on the page (and in print) as the exact, accessible numbers, so each
// chart is a role="img" summary rather than the only source of a figure.
// Colours are fixed hex pairs (light / dark) so they print the same everywhere.
// ---------------------------------------------------------------------------
import { shortLabel, compactTick } from "@/lib/chart-labels";
import { segmentLabel } from "@/components/segment-label";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, XAxis, YAxis } from "recharts";
import { WrappedTick } from "@/components/chart-ticks";
import { MIN_CATEGORY_PX, TICK_AREA_HEIGHT } from "@/lib/chart-labels";
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart";
import type { SummaryReport } from "@/lib/reporting";
import { BAR_SIZE, COLORS, rowsHeight } from "@/lib/chart-theme";
import { countyChartRows, positionSplitRows, riskBarRows } from "@/lib/report-charts";

const COUNTY_CONFIG = {
  incidents: { label: "Incidents", theme: { light: "#013f72", dark: "#5b9bd5" } },
  criticalFindings: { label: "Critical findings", theme: { light: "#b91c1c", dark: "#f87171" } },
  overdueActions: { label: "Overdue actions (today)", theme: { light: "#b45309", dark: "#f59e0b" } },
} satisfies ChartConfig;

const RISK_CONFIG = {
  value: { label: "Risk indicator", theme: { light: "#b45309", dark: "#f59e0b" } },
} satisfies ChartConfig;

/** Grouped columns per county: incidents, critical findings, overdue actions. */
export function CountyReportChart({ byCounty }: { byCounty: SummaryReport["byCounty"] }) {
  const rows = countyChartRows(byCounty);
  if (rows.length === 0) return null;
  const summary = rows
    .map((r) => `${r.county}: ${r.incidents} incidents, ${r.criticalFindings} critical findings, ${r.overdueActions} overdue actions`)
    .join("; ");
  return (
    <figure className="mb-3 min-w-0 print:break-inside-avoid">
      <figcaption className="mb-1 text-xs text-muted-foreground">
        Counties with the most activity (top {rows.length}). Incidents and findings cover the chosen dates; overdue actions are as of today. Fatalities and site counts are in the table below.
      </figcaption>
      <div className="max-w-full overflow-x-auto">
        <div role="img" aria-label={`Counties compared. ${summary}`} style={{ minWidth: Math.max(448, rows.length * Math.max(3 * BAR_SIZE + 20, MIN_CATEGORY_PX) + 40) }}>
          <ChartContainer config={COUNTY_CONFIG} className="aspect-auto h-60 w-full">
            <BarChart data={rows} barSize={BAR_SIZE} barGap={2} barCategoryGap={16} margin={{ top: 16, right: 4, bottom: 0, left: -16 }}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="county" tickLine={false} axisLine={false} interval={0} height={TICK_AREA_HEIGHT} tick={<WrappedTick />} />
              <YAxis tickFormatter={compactTick} allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
              <ChartTooltip content={<ChartTooltipContent />} />
              <ChartLegend content={<ChartLegendContent className="flex-wrap gap-x-4 gap-y-1" />} />
              {(["incidents", "criticalFindings", "overdueActions"] as const).map((k) => (
                <Bar key={k} dataKey={k} fill={`var(--color-${k})`} radius={[2, 2, 0, 0]} isAnimationActive={false}>
                  <LabelList dataKey={k} position="top" fontSize={10} formatter={(v: number) => (v > 0 ? v : "")} />
                </Bar>
              ))}
            </BarChart>
          </ChartContainer>
        </div>
      </div>
    </figure>
  );
}

/** Horizontal bars of the highest risk indicators; every bar carries its score. */
export function RiskSitesChart({ topRiskSites }: { topRiskSites: SummaryReport["topRiskSites"] }) {
  const rows = riskBarRows(topRiskSites);
  if (rows.length === 0) return null;
  const summary = rows.map((r) => `${r.label}, ${r.county}: ${r.value}`).join("; ");
  return (
    <div
      role="img"
      aria-label={`Highest risk indicators. ${summary}`}
      className="mb-3 min-w-0 print:break-inside-avoid"
    >
      <ChartContainer config={RISK_CONFIG} className="aspect-auto w-full" style={{ height: rowsHeight(rows.length) }}>
        <BarChart data={rows} layout="vertical" barSize={BAR_SIZE} margin={{ top: 0, right: 28, bottom: 0, left: 0 }}>
          <CartesianGrid horizontal={false} />
          <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
          <YAxis
            type="category"
            dataKey="label"
            width={120}
            tickLine={false}
            axisLine={false}
            interval={0}
            tick={{ fontSize: 10 }}
            tickFormatter={(v: string) => shortLabel(v, 22)}
          />
          <ChartTooltip content={<ChartTooltipContent hideLabel />} />
          <Bar dataKey="value" fill="var(--color-value)" radius={[0, 2, 2, 0]} isAnimationActive={false}>
            <LabelList dataKey="value" position="right" fontSize={10} />
          </Bar>
        </BarChart>
      </ChartContainer>
      <p className="text-xs text-muted-foreground">Decision-support indicator, not a verdict on any site.</p>
    </div>
  );
}


/** Stacked horizontal bars for the report's position figures: sites (active vs not) and
 *  corrective actions (overdue vs open within deadline). The tiles above keep every number. */
export function PositionReportChart({ position }: { position: Record<string, number> }) {
  const rows = positionSplitRows(position);
  if (rows.every((r) => r.a + r.b === 0)) return null;
  const summary = [
    `Sites: ${rows[0].a} active, ${rows[0].b} not active`,
    `Corrective actions: ${rows[1].a} overdue, ${rows[1].b} open within deadline`,
  ].join("; ");
  // Each bar's two parts mean different things, so each has its own colour and legend entry.
  const config = {
    a: { label: "First part", theme: COLORS.navy },
    b: { label: "Second part", theme: COLORS.gray },
    active: { label: "Active sites", theme: COLORS.teal },
    other: { label: "Other sites", theme: COLORS.gray },
    overdue: { label: "Overdue actions", theme: COLORS.red },
    within: { label: "Actions within deadline", theme: COLORS.navy },
  } satisfies ChartConfig;
  const fills = { a: ["active", "overdue"], b: ["other", "within"] } as const;
  const legend = ["active", "other", "overdue", "within"] as const;
  return (
    <div role="img" aria-label={`Position. ${summary}`} className="mb-3 min-w-0 print:break-inside-avoid">
      <ChartContainer config={config} className="aspect-auto w-full" style={{ height: rowsHeight(rows.length) + 24 }}>
        <BarChart data={rows} layout="vertical" barSize={BAR_SIZE} margin={{ top: 0, right: 16, bottom: 0, left: 0 }}>
          <CartesianGrid horizontal={false} />
          <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
          <YAxis type="category" dataKey="label" width={110} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
                    <Bar dataKey="a" stackId="p" isAnimationActive={false}>
            {rows.map((r, i) => <Cell key={r.label} fill={`var(--color-${fills.a[i]})`} />)}
            <LabelList dataKey="a" content={segmentLabel} />
          </Bar>
          <Bar dataKey="b" stackId="p" radius={[0, 2, 2, 0]} isAnimationActive={false}>
            {rows.map((r, i) => <Cell key={r.label} fill={`var(--color-${fills.b[i]})`} />)}
            <LabelList dataKey="b" content={segmentLabel} />
          </Bar>
        </BarChart>
      </ChartContainer>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
        {legend.map((k) => (
          <li key={k} className="flex items-center gap-1.5">
            <span aria-hidden className="inline-block size-2.5 rounded-sm bg-[var(--l)] dark:bg-[var(--d)]" style={{ "--l": config[k].theme.light, "--d": config[k].theme.dark } as React.CSSProperties} />
            {config[k].label}
          </li>
        ))}
      </ul>
    </div>
  );
}

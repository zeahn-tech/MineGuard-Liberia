// Company oversight: open corrective actions per company (overdue vs within deadline) and
// incidents in the last 30 days. Same rows the table below shows; the table keeps every figure.
import { Bar, BarChart, CartesianGrid, LabelList, XAxis, YAxis } from "recharts";
import {
  ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig,
} from "@/components/ui/chart";
import { BAR_SIZE, COLORS, rowsHeight } from "@/lib/chart-theme";
import { companyChartRows } from "@/lib/report-charts";

const ACTIONS = {
  overdue: { label: "Overdue", theme: COLORS.red },
  withinDeadline: { label: "Open, within deadline", theme: COLORS.navy },
} satisfies ChartConfig;
const RISK = { top: { label: "Highest site risk score", theme: COLORS.red } } satisfies ChartConfig;
const INCIDENTS = { incidents30d: { label: "Incidents (30 days)", theme: COLORS.amber } } satisfies ChartConfig;

const clip = (v: string) => (v.length > 20 ? `${v.slice(0, 19)}…` : v);

export function OversightCharts({
  rows,
  riskRows = [],
}: {
  rows: { name: string; openActions: number; overdueActions: number; incidents30d: number }[];
  /** Highest site risk score per company, already sorted (lib/oversight-risk). */
  riskRows?: { name: string; top: number }[];
}) {
  const data = companyChartRows(rows);
  if (data.length === 0) return null;
  const withActions = data.filter((d) => d.overdue + d.withinDeadline > 0);
  const withIncidents = [...data].filter((d) => d.incidents30d > 0).sort((a, b) => b.incidents30d - a.incidents30d || a.name.localeCompare(b.name));
  const aSummary = withActions.map((d) => `${d.name}: ${d.overdue} overdue, ${d.withinDeadline} within deadline`).join("; ");
  const iSummary = withIncidents.map((d) => `${d.name}: ${d.incidents30d}`).join("; ");
  return (
    <section aria-label="Company oversight charts" className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
      {withActions.length > 0 && (
        <figure className="min-w-0 border border-border bg-card p-4">
          <figcaption className="kicker">Open corrective actions by company</figcaption>
          <div role="img" aria-label={`Open corrective actions by company. ${aSummary}`} className="mt-2">
            <ChartContainer config={ACTIONS} className="aspect-auto w-full" style={{ height: rowsHeight(withActions.length) + 24 }}>
              <BarChart data={withActions} layout="vertical" barSize={BAR_SIZE} margin={{ top: 0, right: 16, bottom: 0, left: 0 }}>
                <CartesianGrid horizontal={false} />
                <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
                <YAxis type="category" dataKey="name" width={110} tickLine={false} axisLine={false} interval={0} tick={{ fontSize: 10 }} tickFormatter={clip} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <ChartLegend content={<ChartLegendContent className="flex-wrap gap-x-4 gap-y-1" />} />
                <Bar dataKey="overdue" stackId="a" fill="var(--color-overdue)" isAnimationActive={false}>
                  <LabelList dataKey="overdue" position="insideLeft" fontSize={10} fill="#fff" formatter={(v: number) => (v > 0 ? v : "")} />
                </Bar>
                <Bar dataKey="withinDeadline" stackId="a" fill="var(--color-withinDeadline)" radius={[0, 2, 2, 0]} isAnimationActive={false}>
                  <LabelList dataKey="withinDeadline" position="insideLeft" fontSize={10} fill="#fff" formatter={(v: number) => (v > 0 ? v : "")} />
                </Bar>
              </BarChart>
            </ChartContainer>
          </div>
        </figure>
      )}
      {withIncidents.length > 0 && (
        <figure className="min-w-0 border border-border bg-card p-4">
          <figcaption className="kicker">Incidents in the last 30 days</figcaption>
          <div role="img" aria-label={`Incidents in the last 30 days by company. ${iSummary}`} className="mt-2">
            <ChartContainer config={INCIDENTS} className="aspect-auto w-full" style={{ height: rowsHeight(withIncidents.length) }}>
              <BarChart data={withIncidents} layout="vertical" barSize={BAR_SIZE} margin={{ top: 0, right: 28, bottom: 0, left: 0 }}>
                <CartesianGrid horizontal={false} />
                <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
                <YAxis type="category" dataKey="name" width={110} tickLine={false} axisLine={false} interval={0} tick={{ fontSize: 10 }} tickFormatter={clip} />
                <ChartTooltip content={<ChartTooltipContent hideLabel />} />
                <Bar dataKey="incidents30d" fill="var(--color-incidents30d)" radius={[0, 2, 2, 0]} isAnimationActive={false}>
                  <LabelList dataKey="incidents30d" position="right" fontSize={10} />
                </Bar>
              </BarChart>
            </ChartContainer>
          </div>
        </figure>
      )}
      {riskRows.length > 0 && (
        <figure className="min-w-0 border border-border bg-card p-4">
          <figcaption className="kicker">Highest site risk score by company</figcaption>
          <div
            role="img"
            aria-label={`Highest site risk score by company. ${riskRows.map((d) => `${d.name}: ${d.top}`).join("; ")}`}
            className="mt-2"
          >
            <ChartContainer config={RISK} className="aspect-auto w-full" style={{ height: rowsHeight(riskRows.length) }}>
              <BarChart data={riskRows} layout="vertical" barSize={BAR_SIZE} margin={{ top: 0, right: 28, bottom: 0, left: 0 }}>
                <CartesianGrid horizontal={false} />
                <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
                <YAxis type="category" dataKey="name" width={110} tickLine={false} axisLine={false} interval={0} tick={{ fontSize: 10 }} tickFormatter={clip} />
                <ChartTooltip content={<ChartTooltipContent hideLabel />} />
                <Bar dataKey="top" fill="var(--color-top)" radius={[0, 2, 2, 0]} isAnimationActive={false}>
                  <LabelList dataKey="top" position="right" fontSize={10} />
                </Bar>
              </BarChart>
            </ChartContainer>
          </div>
        </figure>
      )}
    </section>
  );
}

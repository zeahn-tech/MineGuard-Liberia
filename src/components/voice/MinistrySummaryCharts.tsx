// Ministry worker reports → Overview: a donut of reports by group and stacked bars of the
// companies with the most open reports. Counts only (no report text, no identity); they are
// allegations until reviewed, so the page's existing note stays beside them.
import { shortLabel } from "@/lib/chart-labels";
import { segmentLabel } from "@/components/segment-label";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, Pie, PieChart, XAxis, YAxis } from "recharts";
import {
  ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig,
} from "@/components/ui/chart";
import { BAR_SIZE, COLORS, rowsHeight } from "@/lib/chart-theme";
import { groupSliceRows, ministryCompanyRows } from "@/lib/report-charts";
import { MINISTRY_GROUP_LABEL } from "@/lib/voice";
import type { MinistrySummary } from "@/lib/ministry-voice-review";

const GROUPS = {
  safety: { label: MINISTRY_GROUP_LABEL.safety, theme: COLORS.navy },
  labour: { label: MINISTRY_GROUP_LABEL.labour, theme: COLORS.teal },
  conduct: { label: MINISTRY_GROUP_LABEL.conduct, theme: COLORS.amber },
  other: { label: MINISTRY_GROUP_LABEL.other, theme: COLORS.gray },
} satisfies ChartConfig;

const COMPANIES = {
  seriousOpen: { label: "Serious, open", theme: COLORS.red },
  otherOpen: { label: "Other open", theme: COLORS.amber },
  closed: { label: "Closed", theme: COLORS.gray },
} satisfies ChartConfig;

export function MinistrySummaryCharts({ summary }: { summary: MinistrySummary }) {
  const slices = groupSliceRows(summary.by_group, MINISTRY_GROUP_LABEL);
  const companies = ministryCompanyRows(summary.by_company);
  if (slices.length === 0 && companies.length === 0) return null;
  const total = slices.reduce((n, s) => n + s.value, 0);
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
      {slices.length > 0 && (
        <figure className="min-w-0 space-y-1">
          <figcaption className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Reports by group</figcaption>
          <div role="img" aria-label={`Reports by group. ${slices.map((s) => `${s.label}: ${s.value}`).join("; ")}`}>
            <ChartContainer config={GROUPS} className="mx-auto aspect-auto h-52 w-full">
              <PieChart>
                <ChartTooltip content={<ChartTooltipContent hideLabel nameKey="key" />} />
                <Pie data={slices} dataKey="value" nameKey="key" innerRadius={44} outerRadius={72} paddingAngle={2} isAnimationActive={false}>
                  {slices.map((s) => <Cell key={s.key} fill={`var(--color-${s.key})`} />)}
                </Pie>
                <ChartLegend content={<ChartLegendContent nameKey="key" className="flex-wrap gap-x-4 gap-y-1" />} />
                <text x="50%" y="46%" textAnchor="middle" className="fill-foreground text-xl font-semibold">{total}</text>
              </PieChart>
            </ChartContainer>
          </div>
        </figure>
      )}
      {companies.length > 0 && (
        <figure className="min-w-0 space-y-1">
          <figcaption className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Companies with the most open reports</figcaption>
          <div
            role="img"
            aria-label={`Reports by company. ${companies.map((c) => `${c.name}: ${c.seriousOpen} serious open, ${c.otherOpen} other open, ${c.closed} closed`).join("; ")}`}
          >
            <ChartContainer config={COMPANIES} className="aspect-auto w-full" style={{ height: rowsHeight(companies.length) + 24 }}>
              <BarChart data={companies} layout="vertical" barSize={BAR_SIZE} margin={{ top: 0, right: 16, bottom: 0, left: 0 }}>
                <CartesianGrid horizontal={false} />
                <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
                <YAxis type="category" dataKey="name" width={110} tickLine={false} axisLine={false} interval={0} tick={{ fontSize: 10 }} tickFormatter={(v: string) => shortLabel(v, 20)} />
                <ChartTooltip content={<ChartTooltipContent />} />
                <ChartLegend content={<ChartLegendContent className="flex-wrap gap-x-4 gap-y-1" />} />
                {(["seriousOpen", "otherOpen", "closed"] as const).map((k, i) => (
                  <Bar key={k} dataKey={k} stackId="c" fill={`var(--color-${k})`} radius={i === 2 ? [0, 2, 2, 0] : 0} isAnimationActive={false}>
                    <LabelList dataKey={k} content={segmentLabel} />
                  </Bar>
                ))}
              </BarChart>
            </ChartContainer>
          </div>
        </figure>
      )}
    </div>
  );
}

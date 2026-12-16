// Site detail: the risk indicator's factors as horizontal bars (most points first). The list
// beside it keeps the exact "+points" and the total; this only makes the biggest contributors
// visible at a glance. Decision support only, never a verdict on the site.
import { shortLabel } from "@/lib/chart-labels";
import { Bar, BarChart, CartesianGrid, LabelList, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { BAR_SIZE, COLORS, rowsHeight } from "@/lib/chart-theme";
import { riskFactorRows } from "@/lib/report-charts";

const CONFIG = { points: { label: "Points", theme: COLORS.amber } } satisfies ChartConfig;

export function RiskBreakdownChart({ factors }: { factors: { label: string; points: number }[] }) {
  const rows = riskFactorRows(factors);
  if (rows.length === 0) return null;
  const summary = rows.map((r) => `${r.label}: +${r.points}`).join("; ");
  return (
    <div role="img" aria-label={`Risk indicator factors. ${summary}`} className="mt-3 min-w-0">
      <ChartContainer config={CONFIG} className="aspect-auto w-full" style={{ height: rowsHeight(rows.length) }}>
        <BarChart data={rows} layout="vertical" barSize={BAR_SIZE} margin={{ top: 0, right: 28, bottom: 0, left: 0 }}>
          <CartesianGrid horizontal={false} />
          <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
          <YAxis
            type="category" dataKey="label" width={130} tickLine={false} axisLine={false} interval={0}
            tick={{ fontSize: 10 }} tickFormatter={(v: string) => shortLabel(v, 24)}
          />
          <ChartTooltip content={<ChartTooltipContent hideLabel />} />
          <Bar dataKey="points" fill="var(--color-points)" radius={[0, 2, 2, 0]} isAnimationActive={false}>
            <LabelList dataKey="points" position="right" fontSize={10} formatter={(v: number) => `+${v}`} />
          </Bar>
        </BarChart>
      </ChartContainer>
    </div>
  );
}

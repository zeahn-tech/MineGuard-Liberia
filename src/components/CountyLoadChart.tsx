// Site status board: open critical findings, overdue corrective actions and incidents per county in
// ONE grouped column chart (replaces three separate lists, so counties can be compared directly).
// Same bar thickness as the other charts; wide charts scroll sideways inside the card.
import { Bar, BarChart, CartesianGrid, LabelList, XAxis, YAxis } from "recharts";
import { WrappedTick } from "@/components/chart-ticks";
import { MIN_CATEGORY_PX, TICK_AREA_HEIGHT, compactTick } from "@/lib/chart-labels";
import {
  ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig,
} from "@/components/ui/chart";
import { BAR_SIZE, COLORS } from "@/lib/chart-theme";
import type { CountyRow } from "@/lib/admin-charts";

export function CountyLoadChart({ rows, periodLabel }: { rows: CountyRow[]; periodLabel: string }) {
  if (rows.length === 0) return null;
  const config = {
    openCritical: { label: "Open critical findings", theme: COLORS.red },
    overdue: { label: "Overdue corrective actions", theme: COLORS.amber },
    incidents: { label: `Incidents (${periodLabel})`, theme: COLORS.navy },
  } satisfies ChartConfig;
  const summary = rows.map((r) => `${r.county}: ${r.openCritical} open critical, ${r.overdue} overdue, ${r.incidents} incidents`).join("; ");
  return (
    <div className="max-w-full overflow-x-auto">
      <div role="img" aria-label={`Counties compared. ${summary}`} style={{ minWidth: Math.max(448, rows.length * Math.max(3 * BAR_SIZE + 20, MIN_CATEGORY_PX) + 40) }}>
        <ChartContainer config={config} className="aspect-auto h-64 w-full">
          <BarChart data={rows} barSize={BAR_SIZE} barGap={2} barCategoryGap={16} margin={{ top: 16, right: 4, bottom: 0, left: -16 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="county" tickLine={false} axisLine={false} interval={0} height={TICK_AREA_HEIGHT} tick={<WrappedTick />} />
            <YAxis tickFormatter={compactTick} allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
            <ChartTooltip cursor={{ fillOpacity: 0.08 }} content={<ChartTooltipContent />} />
            <ChartLegend content={<ChartLegendContent className="flex-wrap gap-x-4 gap-y-1" />} />
            {(["openCritical", "overdue", "incidents"] as const).map((k) => (
              <Bar key={k} dataKey={k} fill={`var(--color-${k})`} radius={[2, 2, 0, 0]} isAnimationActive={false}>
                <LabelList dataKey={k} position="top" fontSize={10} formatter={(v: number) => (v > 0 ? v : "")} />
              </Bar>
            ))}
          </BarChart>
        </ChartContainer>
      </div>
    </div>
  );
}

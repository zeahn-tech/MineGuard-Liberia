// Reusable donut (recharts) for a few parts of one whole. The total sits in the centre, a legend
// names every slice, and hovering a slice shows its count and share. Counts are also in the
// chart's spoken summary, so colour is never the only cue.
import { ChartCsv } from "@/components/ChartCsv";
import { Cell, Pie, PieChart } from "recharts";
import {
  ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig,
} from "@/components/ui/chart";
import { COLORS } from "@/lib/chart-theme";
import { sharePct } from "@/lib/admin-charts";
import type { ThemeKey } from "@/components/HBars";

export interface Slice { key: string; label: string; value: number; color: ThemeKey }

export function Donut({ slices, ariaLabel, centerLabel, centerSub }: {
  slices: Slice[];
  ariaLabel: string;
  centerLabel?: string;
  centerSub?: string;
}) {
  const total = slices.reduce((n, s) => n + s.value, 0);
  if (total === 0) return null;
  const config: ChartConfig = {};
  for (const s of slices) config[s.key] = { label: s.label, theme: COLORS[s.color] };
  const data = slices.filter((s) => s.value > 0);
  return (
    <>
      <div role="img" aria-label={`${ariaLabel}. ${slices.map((s) => `${s.label}: ${s.value}`).join("; ")}`} className="min-w-0">
        <ChartContainer config={config} className="mx-auto aspect-auto h-56 w-full">
          <PieChart>
            <ChartTooltip
              content={
                <ChartTooltipContent
                  hideLabel
                  formatter={(v, _n, item) => {
                    const s = item.payload as Slice;
                    return (
                      <div className="flex w-full items-center justify-between gap-4">
                        <span>{s.label}</span>
                        <span className="font-mono font-medium tabular-nums">{Number(v).toLocaleString()} · {sharePct(s.value, total)}%</span>
                      </div>
                    );
                  }}
                />
              }
            />
            <Pie data={data} dataKey="value" nameKey="key" innerRadius={50} outerRadius={78} paddingAngle={data.length > 1 ? 2 : 0} isAnimationActive={false}>
              {data.map((s) => <Cell key={s.key} fill={`var(--color-${s.key})`} />)}
            </Pie>
            <ChartLegend content={<ChartLegendContent nameKey="key" className="flex-wrap gap-x-4 gap-y-1" />} />
            <text x="50%" y="43%" textAnchor="middle" className="fill-foreground text-2xl font-semibold">{centerLabel ?? total.toLocaleString()}</text>
            {centerSub && <text x="50%" y="43%" dy={18} textAnchor="middle" className="fill-muted-foreground text-[10px]">{centerSub}</text>}
          </PieChart>
        </ChartContainer>
      </div>
      <ChartCsv name={ariaLabel} headers={["Item", "Value"]} rows={slices.map((s) => [s.label, s.value])} />
    </>
  );
}

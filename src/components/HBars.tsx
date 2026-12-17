// Reusable horizontal bar chart (recharts) for ranked lists: same bar thickness as every other
// chart, a value on each bar, a hover tooltip with the share of the total, and optional click-through.
// The numbers are also written in the chart's spoken summary (role="img"), so nothing is colour-only.
import { shortLabel } from "@/lib/chart-labels";
import { ChartCsv } from "@/components/ChartCsv";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { BAR_SIZE, COLORS, rowsHeight } from "@/lib/chart-theme";
import { sharePct } from "@/lib/admin-charts";

export type ThemeKey = keyof typeof COLORS;
export interface HBarRow {
  key: string;
  label: string;
  value: number;
  /** Palette colour for this bar; defaults to the chart's `color`. */
  color?: ThemeKey;
}

export function HBars({
  rows,
  color = "navy",
  ariaLabel,
  labelWidth = 120,
  showShare = true,
  suffix = "",
  onSelect,
}: {
  rows: HBarRow[];
  color?: ThemeKey;
  ariaLabel: string;
  labelWidth?: number;
  /** Show "n% of total" in the tooltip (leave off for values that are not parts of one whole). */
  showShare?: boolean;
  suffix?: string;
  onSelect?: (row: HBarRow) => void;
}) {
  if (rows.length === 0) return null;
  const total = rows.reduce((n, r) => n + r.value, 0);
  const config: ChartConfig = { value: { label: "Count", theme: COLORS[color] } };
  // Colour variables use a safe positional key, never the row's own key (labels can contain spaces).
  rows.forEach((r, i) => { config[`b${i}`] = { label: r.label, theme: COLORS[r.color ?? color] }; });
  const clip = (v: string) => shortLabel(v, Math.floor(labelWidth / 5.5));
  return (
    <>
      <div role="img" aria-label={`${ariaLabel}. ${rows.map((r) => `${r.label}: ${r.value}${suffix}`).join("; ")}`} className="min-w-0">
        <ChartContainer config={config} className="aspect-auto w-full" style={{ height: rowsHeight(rows.length) }}>
          <BarChart data={rows} layout="vertical" barSize={BAR_SIZE} margin={{ top: 0, right: 32, bottom: 0, left: 0 }}>
            <CartesianGrid horizontal={false} />
            <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
            <YAxis type="category" dataKey="label" width={labelWidth} tickLine={false} axisLine={false} interval={0} tick={{ fontSize: 10 }} tickFormatter={clip} />
            <ChartTooltip
              cursor={{ fillOpacity: 0.08 }}
              content={
                <ChartTooltipContent
                  hideLabel
                  formatter={(v, _n, item) => {
                    const row = item.payload as HBarRow;
                    return (
                      <div className="flex w-full items-center justify-between gap-4">
                        <span>{row.label}</span>
                        <span className="font-mono font-medium tabular-nums">
                          {Number(v).toLocaleString()}{suffix}
                          {showShare && total > 0 ? ` · ${sharePct(row.value, total)}%` : ""}
                        </span>
                      </div>
                    );
                  }}
                />
              }
            />
            <Bar
              dataKey="value"
              radius={[0, 2, 2, 0]}
              isAnimationActive={false}
              cursor={onSelect ? "pointer" : undefined}
              onClick={onSelect ? (d) => onSelect(d.payload as HBarRow) : undefined}
            >
              {rows.map((r, i) => <Cell key={r.key} fill={`var(--color-b${i})`} />)}
              <LabelList dataKey="value" position="right" fontSize={10} formatter={(v: number) => `${v}${suffix}`} />
            </Bar>
          </BarChart>
        </ChartContainer>
      </div>
      <ChartCsv name={ariaLabel} headers={["Item", "Value"]} rows={rows.map((r) => [r.label, r.value])} />
    </>
  );
}

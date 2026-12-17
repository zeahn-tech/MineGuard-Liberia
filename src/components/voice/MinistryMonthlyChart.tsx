// Stacked columns of Ministry worker reports per month, split by group. Figures come from the
// same mg_mv_trends result the panel already loaded. Counts only: no report text or identity.
import { compactTick } from "@/lib/chart-labels";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";
import {
  ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent, type ChartConfig,
} from "@/components/ui/chart";
import type { MinistryTrends } from "@/lib/ministry-voice-review";
import { monthStackRows } from "@/lib/report-charts";
import { BAR_SIZE } from "@/lib/chart-theme";

const CONFIG = {
  safety: { label: "Safety", theme: { light: "#013f72", dark: "#5b9bd5" } },
  labour: { label: "Labour", theme: { light: "#00949a", dark: "#2dd4bf" } },
  conduct: { label: "Conduct", theme: { light: "#b45309", dark: "#f59e0b" } },
  other: { label: "Other", theme: { light: "#6b7280", dark: "#9ca3af" } },
} satisfies ChartConfig;

const KEYS = ["safety", "labour", "conduct", "other"] as const;

export function MinistryMonthlyChart({ months }: { months: MinistryTrends["months"] }) {
  const rows = monthStackRows(months);
  if (rows.length === 0) return null;
  const summary = rows
    .map((m) => `${m.month}: ${m.total} reports (safety ${m.safety}, labour ${m.labour}, conduct ${m.conduct}, other ${m.other})`)
    .join("; ");
  return (
    <div className="min-w-0 space-y-1">
      <div className="max-w-full overflow-x-auto">
        <div role="img" aria-label={`Reports per month. ${summary}`} className="min-w-[18rem]">
          <ChartContainer config={CONFIG} className="aspect-auto h-52 w-full">
            <BarChart data={rows} barSize={BAR_SIZE} margin={{ top: 4, right: 4, bottom: 0, left: -20 }}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="month" tickLine={false} axisLine={false} interval="preserveStartEnd" tick={{ fontSize: 10 }} />
              <YAxis tickFormatter={compactTick} allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
              <ChartTooltip content={<ChartTooltipContent />} />
              <ChartLegend content={<ChartLegendContent className="flex-wrap gap-x-4 gap-y-1" />} />
              {KEYS.map((k, i) => (
                <Bar
                  key={k}
                  dataKey={k}
                  stackId="reports"
                  fill={`var(--color-${k})`}
                  radius={i === KEYS.length - 1 ? [2, 2, 0, 0] : 0}
                  isAnimationActive={false}
                />
              ))}
            </BarChart>
          </ChartContainer>
        </div>
      </div>
      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">Show as table</summary>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full">
            <caption className="sr-only">Reports per month by group</caption>
            <thead>
              <tr className="text-left text-muted-foreground">
                <th scope="col" className="py-1 pr-3 font-normal">Month</th>
                {KEYS.map((k) => <th key={k} scope="col" className="py-1 pr-3 text-right font-normal">{CONFIG[k].label}</th>)}
                <th scope="col" className="py-1 text-right font-normal">Total</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((m) => (
                <tr key={m.month} className="border-t border-border/60">
                  <th scope="row" className="py-1 pr-3 text-left font-normal">{m.month}</th>
                  {KEYS.map((k) => <td key={k} className="py-1 pr-3 text-right tabular-nums">{m[k]}</td>)}
                  <td className="py-1 text-right tabular-nums">{m.total}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}

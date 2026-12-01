// Corrective actions page: the five counters as horizontal bars. They overlap (an overdue action
// is also waiting on the company), so they are separate bars, not slices of a whole. The stat
// tiles above keep the same numbers as text.
import { Bar, BarChart, CartesianGrid, Cell, LabelList, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { BAR_SIZE, COLORS, rowsHeight } from "@/lib/chart-theme";
import { caStatusBars } from "@/lib/report-charts";
import type { CaCounts } from "@/lib/corrective-actions";

const CONFIG = {
  value: { label: "Actions", theme: COLORS.navy },
  needsResponse: { label: "Waiting on the company", theme: COLORS.navy },
  overdue: { label: "Overdue", theme: COLORS.red },
  escalated: { label: "Escalated", theme: COLORS.orange },
  awaitingVerification: { label: "Awaiting verification", theme: COLORS.teal },
  closed: { label: "Verified or closed", theme: COLORS.green },
} satisfies ChartConfig;

export function CorrectiveActionsChart({ counts }: { counts: CaCounts }) {
  const rows = caStatusBars(counts);
  if (rows.every((r) => r.value === 0)) return null;
  const summary = rows.map((r) => `${r.label}: ${r.value}`).join("; ");
  return (
    <section aria-label="Corrective actions chart" className="min-w-0 border border-border bg-card p-4">
      <h2 className="kicker">Corrective actions by stage</h2>
      <p className="mt-0.5 text-xs text-muted-foreground">An overdue action is also counted as waiting on the company.</p>
      <div role="img" aria-label={`Corrective actions. ${summary}`} className="mt-2">
        <ChartContainer config={CONFIG} className="aspect-auto w-full" style={{ height: rowsHeight(rows.length) }}>
          <BarChart data={rows} layout="vertical" barSize={BAR_SIZE} margin={{ top: 0, right: 28, bottom: 0, left: 0 }}>
            <CartesianGrid horizontal={false} />
            <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
            <YAxis type="category" dataKey="label" width={140} tickLine={false} axisLine={false} interval={0} tick={{ fontSize: 10 }} />
            <ChartTooltip content={<ChartTooltipContent hideLabel />} />
            <Bar dataKey="value" radius={[0, 2, 2, 0]} isAnimationActive={false}>
              {rows.map((r) => <Cell key={r.key} fill={`var(--color-${r.key})`} />)}
              <LabelList dataKey="value" position="right" fontSize={10} />
            </Bar>
          </BarChart>
        </ChartContainer>
      </div>
    </section>
  );
}

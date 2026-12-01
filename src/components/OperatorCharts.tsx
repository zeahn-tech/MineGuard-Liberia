// Operator safety analytics: incidents by severity and by day (columns) and by location
// (horizontal bars), with the same bar thickness as every other chart. Severity colours match
// the dashboards; the counts are written on every bar, so colour is never the only cue.
import { Bar, BarChart, CartesianGrid, Cell, LabelList, XAxis, YAxis } from "recharts";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { BAR_SIZE, COLORS, SEVERITY_THEME, rowsHeight } from "@/lib/chart-theme";

const SEV_CONFIG = {
  count: { label: "Incidents", theme: COLORS.navy },
  critical: { label: "Critical", theme: SEVERITY_THEME.critical },
  high: { label: "High", theme: SEVERITY_THEME.high },
  medium: { label: "Medium", theme: SEVERITY_THEME.medium },
  low: { label: "Low", theme: SEVERITY_THEME.low },
} satisfies ChartConfig;

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

export function SeverityChart({ data }: { data: { severity: string; count: number }[] }) {
  const rows = data.map((d) => ({ ...d, name: cap(d.severity) }));
  return (
    <div role="img" aria-label={`Incidents by severity. ${rows.map((r) => `${r.name}: ${r.count}`).join("; ")}`}>
      <ChartContainer config={SEV_CONFIG} className="aspect-auto h-52 w-full">
        <BarChart data={rows} barSize={BAR_SIZE} margin={{ top: 16, right: 4, bottom: 0, left: -20 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="name" tickLine={false} axisLine={false} tick={{ fontSize: 11 }} />
          <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
          <ChartTooltip content={<ChartTooltipContent hideLabel />} />
          <Bar dataKey="count" radius={[2, 2, 0, 0]} isAnimationActive={false}>
            {rows.map((r) => <Cell key={r.severity} fill={`var(--color-${r.severity})`} />)}
            <LabelList dataKey="count" position="top" fontSize={10} />
          </Bar>
        </BarChart>
      </ChartContainer>
    </div>
  );
}

export function LocationChart({ data }: { data: { location: string; count: number }[] }) {
  const rows = data.slice(0, 10);
  return (
    <div role="img" aria-label={`Incidents by location. ${rows.map((r) => `${r.location}: ${r.count}`).join("; ")}`}>
      <ChartContainer config={SEV_CONFIG} className="aspect-auto w-full" style={{ height: rowsHeight(rows.length) }}>
        <BarChart data={rows} layout="vertical" barSize={BAR_SIZE} margin={{ top: 0, right: 28, bottom: 0, left: 0 }}>
          <CartesianGrid horizontal={false} />
          <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
          <YAxis type="category" dataKey="location" width={110} tickLine={false} axisLine={false} interval={0} tick={{ fontSize: 10 }} tickFormatter={(v: string) => (v.length > 20 ? `${v.slice(0, 19)}…` : v)} />
          <ChartTooltip content={<ChartTooltipContent hideLabel />} />
          <Bar dataKey="count" fill="var(--color-count)" radius={[0, 2, 2, 0]} isAnimationActive={false}>
            <LabelList dataKey="count" position="right" fontSize={10} />
          </Bar>
        </BarChart>
      </ChartContainer>
    </div>
  );
}

export function DayChart({ data }: { data: { day: string; count: number }[] }) {
  return (
    <div role="img" aria-label={`Incidents this month by day. ${data.map((r) => `${r.day}: ${r.count}`).join("; ")}`}>
      <ChartContainer config={SEV_CONFIG} className="aspect-auto h-52 w-full">
        <BarChart data={data} barSize={BAR_SIZE} margin={{ top: 16, right: 4, bottom: 0, left: -20 }}>
          <CartesianGrid vertical={false} />
          <XAxis dataKey="day" tickLine={false} axisLine={false} tick={{ fontSize: 11 }} />
          <YAxis allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
          <ChartTooltip content={<ChartTooltipContent hideLabel />} />
          <Bar dataKey="count" fill="var(--color-count)" radius={[2, 2, 0, 0]} isAnimationActive={false}>
            <LabelList dataKey="count" position="top" fontSize={10} formatter={(v: number) => (v > 0 ? v : "")} />
          </Bar>
        </BarChart>
      </ChartContainer>
    </div>
  );
}

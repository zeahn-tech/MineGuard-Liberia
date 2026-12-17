// Operator safety analytics: incidents by severity and by day (columns) and by location
// (horizontal bars), with the same bar thickness as every other chart. Severity colours match
// the dashboards; the counts are written on every bar, so colour is never the only cue.
import { shortLabel, compactTick } from "@/lib/chart-labels";
import { ChartCsv } from "@/components/ChartCsv";
import { Bar, BarChart, CartesianGrid, Cell, LabelList, Line, LineChart, XAxis, YAxis } from "recharts";
import { WrappedTick } from "@/components/chart-ticks";
import { MIN_CATEGORY_PX, TICK_AREA_HEIGHT } from "@/lib/chart-labels";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { BAR_SIZE, COLORS, SEVERITY_THEME, rowsHeight } from "@/lib/chart-theme";
import type { ThemeKey } from "@/components/HBars";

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
    <>
      <div role="img" aria-label={`Incidents by severity. ${rows.map((r) => `${r.name}: ${r.count}`).join("; ")}`}>
        <ChartContainer config={SEV_CONFIG} className="aspect-auto h-52 w-full">
          <BarChart data={rows} barSize={BAR_SIZE} margin={{ top: 16, right: 4, bottom: 0, left: -20 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="name" tickLine={false} axisLine={false} tick={{ fontSize: 11 }} />
            <YAxis tickFormatter={compactTick} allowDecimals={false} domain={yDomain} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
            <ChartTooltip content={<ChartTooltipContent hideLabel />} />
            <Bar dataKey="count" radius={[2, 2, 0, 0]} isAnimationActive={false}>
              {rows.map((r) => <Cell key={r.severity} fill={`var(--color-${r.severity})`} />)}
              <LabelList dataKey="count" position="top" fontSize={10} />
            </Bar>
          </BarChart>
        </ChartContainer>
      </div>
      <ChartCsv name={"Incidents by severity"} headers={["Severity", "Incidents"]} rows={rows.map((r) => [r.name, r.count])} />
    </>
  );
}

export function LocationChart({ data }: { data: { location: string; count: number }[] }) {
  const rows = data.slice(0, 10); // the panel note says "Top 10 of N"
  return (
    <>
      <div role="img" aria-label={`Incidents by location. ${rows.map((r) => `${r.location}: ${r.count}`).join("; ")}`}>
        <ChartContainer config={SEV_CONFIG} className="aspect-auto w-full" style={{ height: rowsHeight(rows.length) }}>
          <BarChart data={rows} layout="vertical" barSize={BAR_SIZE} margin={{ top: 0, right: 28, bottom: 0, left: 0 }}>
            <CartesianGrid horizontal={false} />
            <XAxis type="number" allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
            <YAxis type="category" dataKey="location" width={110} tickLine={false} axisLine={false} interval={0} tick={{ fontSize: 10 }} tickFormatter={(v: string) => shortLabel(v, 20)} />
            <ChartTooltip content={<ChartTooltipContent hideLabel />} />
            <Bar dataKey="count" fill="var(--color-count)" radius={[0, 2, 2, 0]} isAnimationActive={false}>
              <LabelList dataKey="count" position="right" fontSize={10} />
            </Bar>
          </BarChart>
        </ChartContainer>
      </div>
      <ChartCsv name={"Incidents by location"} headers={["Location", "Incidents"]} rows={data.map((r) => [r.location, r.count])} />
    </>
  );
}

export function DayChart({ data }: { data: { day: string; count: number }[] }) {
  return (
    <>
      <div role="img" aria-label={`Incidents by weekday. ${data.map((r) => `${r.day}: ${r.count}`).join("; ")}`}>
        <ChartContainer config={SEV_CONFIG} className="aspect-auto h-52 w-full">
          <BarChart data={data} barSize={BAR_SIZE} margin={{ top: 16, right: 4, bottom: 0, left: -20 }}>
            <CartesianGrid vertical={false} />
            <XAxis dataKey="day" tickLine={false} axisLine={false} tick={{ fontSize: 11 }} />
            <YAxis tickFormatter={compactTick} allowDecimals={false} domain={yDomain} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
            <ChartTooltip content={<ChartTooltipContent hideLabel />} />
            <Bar dataKey="count" fill="var(--color-count)" radius={[2, 2, 0, 0]} isAnimationActive={false}>
              <LabelList dataKey="count" position="top" fontSize={10} formatter={(v: number) => (v > 0 ? v : "")} />
            </Bar>
          </BarChart>
        </ChartContainer>
      </div>
      <ChartCsv name={"Incidents by weekday"} headers={["Day", "Incidents"]} rows={data.map((r) => [r.day, r.count])} />
    </>
  );
}

// ---------------------------------------------------------------------------
// Time series and keyed columns — shared by the analytics page and the small charts on the
// Overview, Incidents, Findings, Corrective actions and Sites pages. Every figure is also in the
// chart's spoken summary; colours are never the only cue (legend + tooltip name each series).
// ---------------------------------------------------------------------------
export interface SeriesDef { key: string; label: string; color: ThemeKey }
type SeriesRow = { label: string };
const val = (d: SeriesRow, key: string) => Number((d as unknown as Record<string, unknown>)[key]) || 0;

const seriesConfig = (series: SeriesDef[]): ChartConfig =>
  Object.fromEntries(series.map((s) => [s.key, { label: s.label, theme: COLORS[s.color] }]));

function Legend({ series }: { series: SeriesDef[] }) {
  if (series.length < 2) return null;
  return (
    <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
      {series.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span aria-hidden className="inline-block size-2.5 rounded-sm bg-[var(--l)] dark:bg-[var(--d)]" style={{ "--l": COLORS[s.color].light, "--d": COLORS[s.color].dark } as React.CSSProperties} />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

/** Spoken summary: only the buckets that have something in them, so a long quiet axis stays short. */
function seriesSummary(title: string, data: SeriesRow[], series: SeriesDef[]) {
  const busy = data.filter((d) => series.some((s) => val(d, s.key) > 0));
  if (busy.length === 0) return `${title}. Nothing recorded in this period.`;
  return `${title}. ${busy.map((d) => `${d.label}: ${series.map((s) => `${s.label} ${val(d, s.key)}`).join(", ")}`).join("; ")}`;
}

/** The count axis always reaches at least 4, so one or two records read as small, not as a full-height bar. */
const MIN_Y_MAX = 4;
const yDomain: [number, (dataMax: number) => number] = [0, (dataMax) => Math.max(MIN_Y_MAX, Math.ceil(dataMax))];

const EmptyNote = ({ text }: { text: string }) => <p className="py-6 text-center text-sm text-muted-foreground">{text}</p>;

/** Counts over time. `line` for one or two lines, `stack` for parts of a whole per period. */
export function TimeSeriesChart({ data, series, kind, title, height = 224, emptyText = "No data yet in this period." }: {
  data: SeriesRow[];
  series: SeriesDef[];
  kind: "line" | "stack";
  title: string;
  height?: number;
  emptyText?: string;
}) {
  if (!data.some((d) => series.some((s) => val(d, s.key) > 0))) return <EmptyNote text={emptyText} />;
  const config = seriesConfig(series);
  // A plain array of keyed elements, NOT a Fragment: Recharts 2 does not look inside a Fragment, so axes and grid wrapped
  // in <>…</> are silently dropped (no week labels, no count axis, bars stretched to the full height).
  const axes = [
    <CartesianGrid key="grid" vertical={false} />,
    <XAxis key="x" dataKey="label" tickLine={false} axisLine={false} interval="preserveStartEnd" minTickGap={28} tick={{ fontSize: 10 }} />,
    <YAxis key="y" allowDecimals={false} domain={yDomain} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />,
    <ChartTooltip key="tip" content={<ChartTooltipContent />} />,
  ];
  return (
    <>
      <div role="img" aria-label={seriesSummary(title, data, series)} className="min-w-0">
        <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
          {kind === "line" ? (
            <LineChart data={data as SeriesRow[]} margin={{ top: 12, right: 8, bottom: 0, left: -20 }}>
              {axes}
              {series.map((s) => (
                <Line key={s.key} type="monotone" dataKey={s.key} stroke={`var(--color-${s.key})`} strokeWidth={2} dot={data.length <= 14} isAnimationActive={false} />
              ))}
            </LineChart>
          ) : (
            <BarChart data={data as SeriesRow[]} barCategoryGap="20%" margin={{ top: 12, right: 8, bottom: 0, left: -20 }}>
              {axes}
              {series.map((s) => (
                <Bar key={s.key} dataKey={s.key} stackId="a" fill={`var(--color-${s.key})`} maxBarSize={BAR_SIZE} isAnimationActive={false} />
              ))}
            </BarChart>
          )}
        </ChartContainer>
        <Legend series={series} />
      </div>
      <ChartCsv name={title} headers={["Period", ...series.map((s) => s.label)]} rows={data.map((d) => [String((d as SeriesRow).label), ...series.map((s) => Number((d as unknown as Record<string, unknown>)[s.key] ?? 0))])} />
    </>
  );
}

/** Ordered stages or bands as columns, each with its own colour and its count written on top. */
export function KeyedColumns({ rows, colors, title, height = 208, emptyText = "No data yet in this period." }: {
  rows: { key: string; label: string; value: number }[];
  colors: Record<string, ThemeKey>;
  title: string;
  height?: number;
  emptyText?: string;
}) {
  if (rows.every((r) => r.value === 0)) return <EmptyNote text={emptyText} />;
  const config: ChartConfig = { value: { label: "Count", theme: COLORS.navy } };
  for (const r of rows) config[r.key] = { label: r.label, theme: COLORS[colors[r.key] ?? "gray"] };
  return (
    <>
      <div role="img" aria-label={`${title}. ${rows.map((r) => `${r.label}: ${r.value}`).join("; ")}`} className="min-w-0">
        <div className="max-w-full overflow-x-auto">
          <div style={{ minWidth: rows.length * Math.max(BAR_SIZE + 30, MIN_CATEGORY_PX) }}>
            <ChartContainer config={config} className="aspect-auto w-full" style={{ height }}>
              <BarChart data={rows} barSize={BAR_SIZE} margin={{ top: 16, right: 4, bottom: 0, left: -20 }}>
                <CartesianGrid vertical={false} />
                <XAxis dataKey="label" tickLine={false} axisLine={false} interval={0} height={TICK_AREA_HEIGHT} tick={<WrappedTick />} />
                <YAxis tickFormatter={compactTick} allowDecimals={false} domain={yDomain} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
                <ChartTooltip cursor={{ fillOpacity: 0.08 }} content={<ChartTooltipContent hideLabel />} />
                <Bar dataKey="value" radius={[2, 2, 0, 0]} isAnimationActive={false}>
                  {rows.map((r) => <Cell key={r.key} fill={`var(--color-${r.key})`} />)}
                  <LabelList dataKey="value" position="top" fontSize={10} />
                </Bar>
              </BarChart>
            </ChartContainer>
          </div>
        </div>
      </div>
      <ChartCsv name={title} headers={["Item", "Value"]} rows={rows.map((r) => [r.label, r.value])} />
    </>
  );
}

/** One headline number with a short caption (not a chart; sits above the charts). */
export function Kpi({ label, value, hint }: { label: string; value: string | number; hint?: string }) {
  return (
    <div className="min-w-0 border border-border bg-card p-3">
      <p className="kicker break-words">{label}</p>
      <p className="display mt-1 text-2xl">{value}</p>
      {hint && <p className="mt-0.5 text-xs break-words text-muted-foreground">{hint}</p>}
    </div>
  );
}

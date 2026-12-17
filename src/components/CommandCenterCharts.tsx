// ---------------------------------------------------------------------------
// COMMAND-CENTER CHARTS — a visual companion to the stat row. Every figure is one the dashboard
// already loaded (command-center stats, risk indicators, community reports, environmental
// observations); the numbers stay on screen as text in the stat row and in each chart's spoken
// summary. Chart type follows the data: parts of a whole → donut, one percentage → gauge,
// ranked categories → horizontal bars, ordered stages → columns.
// ---------------------------------------------------------------------------
import { Bar, BarChart, CartesianGrid, Cell, LabelList, PolarAngleAxis, RadialBar, RadialBarChart, XAxis, YAxis } from "recharts";
import { WrappedTick } from "@/components/chart-ticks";
import { MIN_CATEGORY_PX, TICK_AREA_HEIGHT, compactTick } from "@/lib/chart-labels";
import { useNavigate } from "react-router";
import { ChartCard } from "@/components/BarList";
import { Donut } from "@/components/Donut";
import { HBars, type HBarRow } from "@/components/HBars";
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import { PageLoading } from "@/components/PageLoading";
import { BAR_SIZE, COLORS } from "@/lib/chart-theme";
import type { CommandCenterStats } from "@/lib/backend";
import type { CommunityReport, EnvironmentalObservation } from "@/lib/types";
import { communityBy, communityStatusRows, coverageSplit, envAlertBars, recordBars, statusRowsFrom } from "@/lib/admin-charts";

const none = <p className="text-xs text-muted-foreground">Nothing recorded in your scope yet.</p>;
const loading = <PageLoading shape="list" label="chart data" rows={2} compact />;
const bars = (items: { label: string; value: number }[]): HBarRow[] => items.map((i) => ({ key: i.label, ...i }));

/** One percentage as a gauge: the filled arc is the share of sites with an approved inspection. */
function CoverageGauge({ pct }: { pct: number }) {
  const { covered, notCovered } = coverageSplit(pct);
  const config = { value: { label: "With approved inspection", theme: COLORS.navy } } satisfies ChartConfig;
  return (
    <div role="img" aria-label={`Inspection coverage. ${covered}% of sites have an approved inspection; ${notCovered}% do not`} className="min-w-0">
      <ChartContainer config={config} className="mx-auto aspect-auto h-56 w-full">
        <RadialBarChart data={[{ name: "Coverage", value: covered }]} startAngle={90} endAngle={-270} innerRadius={58} outerRadius={80} barSize={BAR_SIZE}>
          <PolarAngleAxis type="number" domain={[0, 100]} tick={false} />
          <ChartTooltip content={<ChartTooltipContent hideLabel formatter={(v) => `${v}% of sites with an approved inspection`} />} />
          <RadialBar dataKey="value" fill="var(--color-value)" background={{ fill: "currentColor", fillOpacity: 0.12 }} cornerRadius={4} isAnimationActive={false} />
          <text x="50%" y="48%" textAnchor="middle" className="fill-foreground text-3xl font-semibold">{covered}%</text>
          <text x="50%" y="48%" dy={20} textAnchor="middle" className="fill-muted-foreground text-[10px]">of sites covered</text>
        </RadialBarChart>
      </ChartContainer>
      <p className="text-center text-xs text-muted-foreground">{notCovered}% have no approved inspection on record.</p>
    </div>
  );
}

const STATUS_COLOR = { submitted: "amber", under_review: "navy", verified: "green", referred: "teal", dismissed: "gray" } as const;

/** Community reports in workflow order, so the stages read left to right. */
function ReportStatusChart({ rows }: { rows: ReturnType<typeof communityStatusRows> }) {
  const config: ChartConfig = { value: { label: "Reports", theme: COLORS.navy } };
  for (const r of rows) config[r.key] = { label: r.label, theme: COLORS[STATUS_COLOR[r.key as keyof typeof STATUS_COLOR] ?? "gray"] };
  return (
    <div role="img" aria-label={`Community reports by status. ${rows.map((r) => `${r.label}: ${r.value}`).join("; ")}`} className="min-w-0">
      <div className="max-w-full overflow-x-auto">
        <div style={{ minWidth: rows.length * Math.max(BAR_SIZE + 26, MIN_CATEGORY_PX) }}>
          <ChartContainer config={config} className="aspect-auto h-56 w-full">
            <BarChart data={rows} barSize={BAR_SIZE} margin={{ top: 16, right: 4, bottom: 0, left: -20 }}>
              <CartesianGrid vertical={false} />
              <XAxis dataKey="label" tickLine={false} axisLine={false} interval={0} height={TICK_AREA_HEIGHT} tick={<WrappedTick />} />
              <YAxis tickFormatter={compactTick} allowDecimals={false} tickLine={false} axisLine={false} tick={{ fontSize: 10 }} />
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
  );
}

export default function CommandCenterCharts({
  stats,
  reports,
  observations,
  priority,
}: {
  stats: CommandCenterStats;
  reports: CommunityReport[] | undefined;
  observations: EnvironmentalObservation[] | undefined;
  priority: { siteId: string; label: string; value: number }[];
}) {
  const navigate = useNavigate();
  const onTime = Math.max(0, stats.correctiveActionsOpen - stats.correctiveActionsOverdue);
  const types = recordBars(stats.incidentTypes);
  const counties = recordBars(stats.countyCounts);
  // The database's own counts when it provides them; otherwise counted from the rows already loaded.
  const envAlerts = stats.envAlertsByCategory ? recordBars(stats.envAlertsByCategory) : observations ? envAlertBars(observations) : undefined;
  const reportTotal = stats.communityByStatus ? stats.communityReports : reports?.length;
  const byCategory = stats.communityByCategory ? recordBars(stats.communityByCategory) : reports ? communityBy(reports, "category") : [];

  return (
    <section aria-label="Command center charts" className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
      <ChartCard title="Corrective actions" note="Outstanding actions: overdue versus still within their deadline.">
        {stats.correctiveActionsOpen === 0 ? (
          none
        ) : (
          <Donut
            ariaLabel="Outstanding corrective actions"
            centerSub="outstanding"
            slices={[
              { key: "overdue", label: "Overdue", value: stats.correctiveActionsOverdue, color: "red" },
              { key: "onTime", label: "Open, within deadline", value: onTime, color: "navy" },
            ]}
          />
        )}
      </ChartCard>

      <ChartCard title="Inspection coverage" note="Share of sites with an approved inspection.">
        {stats.sites === 0 ? none : <CoverageGauge pct={stats.inspectionCoveragePct} />}
      </ChartCard>

      <ChartCard title="Incidents by type" note={`${stats.incidentsTotal.toLocaleString()} reported; not independently verified.`}>
        {types.length === 0 ? (
          none
        ) : (
          <HBars
            ariaLabel="Incidents by type"
            rows={bars(types).map((r) => (r.label === "Fatality" ? { ...r, color: "red" as const } : r))}
            labelWidth={130}
          />
        )}
      </ChartCard>

      <ChartCard title="Sites by county" note="Registered sites in your scope. Smaller counties are grouped as all others.">
        {counties.length === 0 ? none : <HBars ariaLabel="Sites by county" rows={bars(counties)} color="teal" />}
      </ChartCard>

      <ChartCard title="Community reports by status" note="In workflow order, from received to closed out.">
        {reportTotal === undefined ? loading : reportTotal === 0 ? none : <ReportStatusChart rows={stats.communityByStatus ? statusRowsFrom(stats.communityByStatus) : communityStatusRows(reports ?? [])} />}
      </ChartCard>

      <ChartCard title="Community reports by category">
        {reportTotal === undefined ? (
          loading
        ) : reportTotal === 0 ? (
          none
        ) : (
          <HBars ariaLabel="Community reports by category" rows={bars(byCategory)} color="amber" labelWidth={140} />
        )}
      </ChartCard>

      <ChartCard title="Environmental alerts by category" note="Unresolved, measured or verified only; adds up to the alert count above.">
        {envAlerts === undefined ? loading : envAlerts.length === 0 ? none : <HBars ariaLabel="Environmental alerts by category" rows={bars(envAlerts)} color="red" labelWidth={140} />}
      </ChartCard>

      {priority.length > 0 && (
        <ChartCard title="Highest risk indicators" note="Decision support only, not a verdict on any site. Click a bar to open the site.">
          <HBars
            ariaLabel="Highest risk indicators"
            rows={priority.map((p) => ({ key: p.siteId, label: p.label, value: p.value }))}
            color="amber"
            showShare={false}
            labelWidth={140}
            onSelect={(row) => navigate(`/portal/sites/${row.key}`)}
          />
        </ChartCard>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// OPERATOR SAFETY ANALYTICS (every active member of an approved company).
// One period selector (30 days / 90 days / 12 months / all time) drives every chart, kept in the
// URL so a view can be shared. Built only from records the account can already read (server RLS):
// incidents, job safety analyses, sites and — for the company's safety leadership — findings and
// corrective actions. Counts are written on or beside every chart, so they read without colour.
// Counts are not rates: a larger or busier site will normally report more.
//
// EXPORT: "Export incidents (CSV)" downloads the period's incidents; "Print / Save as PDF" uses the
// browser's print dialog, like the Ministry summary report (there is no server-side PDF). The menu,
// buttons and period picker are hidden in print, panels never split across pages, and the page
// prints with the company, the period and the date, and a meaningful file name.
// ---------------------------------------------------------------------------
import { MetricDefinitions } from "@/components/MetricDefinitions";
import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router";
import { Download, Printer, ShieldAlert } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { PageLoading } from "@/components/PageLoading";
import { HBars, type HBarRow } from "@/components/HBars";
import { api } from "@/lib/backend";
import { useQuery } from "@/lib/backend-react";
import { listAllJsas, type Jsa } from "@/lib/jsa";
import { getCompanyBenchmark, type Benchmark } from "@/lib/benchmark";
import { BenchmarkChart } from "@/components/OperatorMiniCharts";
import { useNow } from "@/hooks/use-now";
import { useCaAccess } from "@/hooks/use-ca-access";
import { CA_COMPANY_ROLES } from "@/lib/corrective-actions";
import { DayChart, KeyedColumns, Kpi, LocationChart, SeverityChart, TimeSeriesChart, type SeriesDef } from "@/components/OperatorCharts";
import {
  PERIODS,
  byLocation,
  byStatus,
  byType,
  byWeekdayInPeriod,
  bySeverity,
  caAgeing,
  caBacklogOverTime,
  caTimeToClose,
  findingsBySeverity,
  findingsByStatus,
  incidentTotals,
  incidentsInPeriod,
  incidentsOverTime,
  jsaHighestRisk,
  jsaOverTime,
  jsasInPeriod,
  periodLabel,
  siteComparison,
  toCsv,
  topReporters,
  type PeriodKey,
} from "@/lib/operator-analytics";

const BUCKET_NOTE = { year: "per year", day: "per day", week: "per week", month: "per month" } as const;
const SEV_COLORS = { critical: "red", high: "orange", medium: "amber", low: "teal" } as const;
const STATUS_COLORS = { reported: "amber", investigating: "navy", closed: "green", open: "amber", acknowledged: "navy", resolved: "teal", verified: "green" } as const;
const AGEING_COLORS = { notDue: "teal", d1_7: "amber", d8_30: "orange", d31: "red" } as const;
const JSA_SERIES: SeriesDef[] = [
  { key: "approved", label: "Approved", color: "green" },
  { key: "submitted", label: "Awaiting review", color: "navy" },
  { key: "rejected", label: "Rejected", color: "red" },
  { key: "draft", label: "Draft", color: "gray" },
];
const toBars = (rows: { key: string; label: string; value: number }[], color?: HBarRow["color"]): HBarRow[] =>
  rows.filter((r) => r.value > 0).map((r) => ({ key: r.key, label: r.label, value: r.value, color }));

function Panel({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) {
  return (
    <Card className="paper min-w-0 rounded-none border-border shadow-none print:break-inside-avoid">
      <CardHeader className="pb-2">
        <CardTitle className="display text-lg">{title}</CardTitle>
        {note && <CardDescription>{note}</CardDescription>}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}
const Section = ({ title, children }: { title: string; children: React.ReactNode }) => (
  <section aria-label={title} className="min-w-0 space-y-3">
    <h2 className="kicker print:break-after-avoid">{title}</h2>
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">{children}</div>
  </section>
);
const Quiet = ({ children }: { children: React.ReactNode }) => <p className="text-sm text-muted-foreground">{children}</p>;

/** While the print dialog is open, the page title becomes the suggested PDF file name. */
function usePrintTitle(title: string | undefined) {
  useEffect(() => {
    if (!title) return;
    const original = document.title;
    const before = () => { document.title = title; };
    const after = () => { document.title = original; };
    window.addEventListener("beforeprint", before);
    window.addEventListener("afterprint", after);
    return () => {
      window.removeEventListener("beforeprint", before);
      window.removeEventListener("afterprint", after);
      document.title = original;
    };
  }, [title]);
}

function download(name: string, text: string) {
  const url = URL.createObjectURL(new Blob(["\uFEFF", text], { type: "text/csv;charset=utf-8" }));
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export default function OperatorAnalytics() {
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const requested = params.get("period");
  const period: PeriodKey = PERIODS.some((p) => p.key === requested) ? (requested as PeriodKey) : "90d";

  const me = useQuery(api.workforce.myMembership);
  const isMember = me?.memberStatus === "active" && me.companyStatus === "approved";
  const caAccess = useCaAccess();
  const mayWorkActions = isMember && caAccess === "allowed";
  const incidentsQ = useQuery(api.records.listIncidents);
  const sitesQ = useQuery(api.sites.list);
  const findingsQ = useQuery(api.inspections.listMyFindings, isMember ? undefined : "skip");
  const actionsQ = useQuery(api.inspections.listMyCorrectiveActions, mayWorkActions ? undefined : "skip");
  const namesQ = useQuery(api.workforce.memberNames, isMember && me ? { organizationId: me.organizationId } : "skip");
  usePrintTitle(me ? `${me.organizationName} safety analytics - ${periodLabel(period)} - ${new Date(now).toISOString().slice(0, 10)}` : undefined);
  const [jsas, setJsas] = useState<Jsa[] | undefined>();
  const [jsaFailed, setJsaFailed] = useState(false);

  useEffect(() => {
    if (!isMember) return;
    let live = true;
    listAllJsas().then((j) => live && setJsas(j)).catch(() => {
      if (live) {
        setJsas([]);
        setJsaFailed(true);
      }
    });
    return () => {
      live = false;
    };
  }, [isMember]);

  const [benchmarkFor, setBenchmarkFor] = useState<{ period: PeriodKey; value: Benchmark } | undefined>();
  useEffect(() => {
    if (!isMember) return;
    let live = true;
    getCompanyBenchmark(period)
      .then((value) => live && setBenchmarkFor({ period, value }))
      .catch(() => live && setBenchmarkFor({ period, value: { available: false, reason: "error" } }));
    return () => {
      live = false;
    };
  }, [isMember, period]);

  // the answer belongs to the period it was asked for; while a new period loads, nothing stale is shown
  const benchmark = benchmarkFor?.period === period ? benchmarkFor.value : undefined;
  const incidents = useMemo(() => incidentsQ ?? [], [incidentsQ]);
  const inWin = useMemo(() => incidentsInPeriod(incidents, now, period), [incidents, now, period]);
  const jsasWin = useMemo(() => jsasInPeriod(jsas ?? [], now, period), [jsas, now, period]);

  if (me === undefined) return <div className="p-4 md:p-6"><PageLoading shape="list" label="analytics" /></div>;
  if (!isMember) {
    return (
      <div className="p-4 md:p-6">
        <div className="paper flex items-start gap-3 p-6">
          <ShieldAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
          <p className="text-sm">Safety analytics are available to active members of an approved company.</p>
        </div>
      </div>
    );
  }
  if (incidentsQ === undefined || jsas === undefined || namesQ === undefined || sitesQ === undefined || caAccess === "loading" || findingsQ === undefined || (mayWorkActions && actionsQ === undefined)) {
    return <div className="p-4 md:p-6"><PageLoading shape="list" label="analytics" /></div>;
  }

  const actions = actionsQ ?? [];
  const findings = findingsQ ?? [];
  const sites = (sitesQ ?? []).map((s) => ({ id: s._id, name: s.name, code: s.code }));
  const totals = incidentTotals(incidents, now, period);
  const over = incidentsOverTime(incidents, now, period);
  const sev = bySeverity(inWin);
  const loc = byLocation(inWin);
  const types = byType(inWin);
  const weekdays = byWeekdayInPeriod(incidents, now, period);
  const statusRows = byStatus(inWin);
  const sitesCmp = siteComparison(incidents, sites, mayWorkActions ? actions : null, now, period, 10);
  const outstandingBySite = sitesCmp.actionRows;
  const ageing = caAgeing(actions, now);
  const backlog = caBacklogOverTime(actions, now, period);
  const ttc = caTimeToClose(actions);
  const jsaTrend = jsaOverTime(jsas, now, period);
  const jsaRisk = jsaHighestRisk(jsasWin);
  const showPeople = (CA_COMPANY_ROLES as readonly string[]).includes(me.orgRole);
  const reporters = showPeople ? topReporters(inWin, jsasWin, namesQ ?? []) : [];
  const bucketNote = BUCKET_NOTE[over.bucket];
  const nothing = incidents.length === 0 && jsas.length === 0;

  const exportIncidents = () => {
    const rows = [...inWin]
      .sort((a, b) => a.occurredAt - b.occurredAt)
      .map((i) => [new Date(i.occurredAt).toISOString().slice(0, 10), i.siteCode ?? "", i.siteName ?? "", i.type, i.severity, i.status, i.fatalities ?? 0, i.injured ?? 0]);
    const day = new Date(now).toISOString().slice(0, 10);
    download(`incidents-${period}-${day}.csv`, toCsv(["Date", "Site code", "Site", "Type", "Severity", "Status", "Fatalities", "Injured"], rows));
  };

  return (
    <div className="min-w-0 space-y-6 p-4 md:p-6">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="kicker">{me.organizationName}</p>
          <h1 className="display text-2xl">Safety analytics</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Built from the incident reports and job safety analyses your account can see
            {mayWorkActions ? ", plus findings and corrective actions" : ""}. Figures are counts, not rates, so a larger or busier site will normally show more.
          </p>
        </div>
        <p className="hidden text-sm print:block">
          {periodLabel(period)}, generated {new Date(now).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" })}
        </p>
        <div className="w-full space-y-3 print:hidden">
          <div role="group" aria-label="Time period" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {PERIODS.map((p) => (
              <Button
                key={p.key}
                size="sm"
                variant={p.key === period ? "default" : "outline"}
                aria-pressed={p.key === period}
                onClick={() => setParams((prev) => { const n = new URLSearchParams(prev); n.set("period", p.key); return n; }, { replace: true })}
              >
                {p.label}
              </Button>
            ))}
          </div>
          <div className="grid grid-cols-2 gap-3 sm:max-w-md">
            <Button size="sm" variant="outline" onClick={exportIncidents} disabled={inWin.length === 0}>
              <Download className="size-3.5" aria-hidden /> <span className="sm:hidden">Export CSV</span><span className="hidden sm:inline">Export incidents (CSV)</span>
            </Button>
            <Button size="sm" variant="outline" onClick={() => window.print()}>
              <Printer className="size-3.5" aria-hidden /> <span className="sm:hidden">Print / PDF</span><span className="hidden sm:inline">Print / Save as PDF</span>
            </Button>
          </div>
        </div>
      </header>

      {nothing && (
        <p className="border border-border bg-card p-3 text-sm text-muted-foreground">
          Your safety records are empty so far. Every chart below fills in once your company reports an incident or files a job safety analysis.
        </p>
      )}
      {(
        <>
          <section aria-label="Key figures" className="grid min-w-0 grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
            <Kpi label="Incidents" value={totals.incidents} hint={periodLabel(period)} />
            <Kpi label="Near misses" value={totals.nearMisses} hint={totals.nearMissRatio === null ? "No other incidents to compare with" : `${totals.nearMissRatio} per other incident`} />
            <Kpi label="Injured" value={totals.injured} hint="People reported injured" />
            <Kpi label="Fatalities" value={totals.fatalities} hint="People reported killed" />
            {mayWorkActions && (
              <Kpi label="Days to close an action" value={ttc.averageDays ?? "—"} hint={ttc.closed ? `Average of ${ttc.closed} closed (median ${ttc.medianDays})` : "No corrective action closed yet"} />
            )}
          </section>

          <Section title="Incidents">
            <Panel title="Incidents over time" note={`All reported incidents, ${bucketNote}.`}>
              <TimeSeriesChart kind="line" title={`Incidents ${bucketNote}`} data={over.points} series={[{ key: "incidents", label: "Incidents", color: "navy" }]} />
            </Panel>
            <Panel title="Near misses and other incidents" note="More near misses reported alongside fewer harmful incidents is usually a sign of a healthy reporting culture.">
              <TimeSeriesChart kind="stack" title={`Near misses and other incidents ${bucketNote}`} data={over.points} series={[{ key: "nearMisses", label: "Near misses", color: "teal" }, { key: "otherIncidents", label: "Other incidents", color: "navy" }]} />
            </Panel>
            <Panel title="Injuries and fatalities over time" note={`People affected, ${bucketNote}.`}>
              <TimeSeriesChart kind="line" title={`Injuries and fatalities ${bucketNote}`} data={over.points} series={[{ key: "injured", label: "Injured", color: "orange" }, { key: "fatalities", label: "Fatalities", color: "red" }]} />
            </Panel>
            <Panel title="Incidents by severity">
              <SeverityChart data={sev} />
            </Panel>
            <Panel title="Incidents by type">
              {types.length === 0 ? <Quiet>No incidents in this period.</Quiet> : <HBars rows={toBars(types)} ariaLabel="Incidents by type" showShare />}
            </Panel>
            <Panel title="Investigation status" note="Where this period's incidents stand with the oversight staff.">
              <KeyedColumns rows={statusRows} colors={STATUS_COLORS} title="Incidents by investigation status" />
            </Panel>
            <Panel title="Incidents by weekday" note={`${periodLabel(period)}, in your local time.`}>
              <DayChart data={weekdays} />
            </Panel>
          </Section>

          <MetricDefinitions keys={["incidents", "deaths", "openActions", "periods"]} />

          <Section title="Sites">
            <Panel title="Incidents by site" note={loc.length > 10 ? `Top 10 of ${loc.length} sites with incidents. Counts, not rates.` : "Counts, not rates."}>
              {loc.length === 0 ? <Quiet>No incidents at your sites in this period.</Quiet> : <LocationChart data={loc} />}
            </Panel>
            {mayWorkActions && (
              <Panel title="Outstanding corrective actions by site" note={sitesCmp.actionSites > 10 ? `Top 10 of ${sitesCmp.actionSites} sites. Not yet verified or closed.` : "Not yet verified or closed."}>
                {outstandingBySite.length === 0 ? <Quiet>No outstanding corrective actions at these sites.</Quiet> : (
                  <HBars rows={outstandingBySite.map((r) => ({ key: r.siteId, label: r.label, value: r.outstandingActions ?? 0 }))} color="amber" ariaLabel="Outstanding corrective actions by site" />
                )}
              </Panel>
            )}
          </Section>

          {(
            <Section title="Findings">
              <Panel title="Findings by severity" note="All findings recorded on your sites by oversight inspectors.">
                <KeyedColumns rows={findingsBySeverity(findings)} colors={SEV_COLORS} title="Findings by severity" emptyText="No findings recorded yet." />
              </Panel>
              <Panel title="Findings by status">
                <KeyedColumns rows={findingsByStatus(findings)} colors={STATUS_COLORS} title="Findings by status" emptyText="No findings recorded yet." />
              </Panel>
            </Section>
          )}

          {mayWorkActions && (
            <Section title="Corrective actions">
              <Panel title="How overdue are the outstanding actions?" note="Actions that still need your response, by days past their deadline.">
                <KeyedColumns rows={ageing} colors={AGEING_COLORS} title="Outstanding corrective actions by days overdue" emptyText="No outstanding corrective actions." />
              </Panel>
              <Panel title="Corrective-action backlog over time" note="At the end of each period: opened and not yet verified or closed, and how many of those were past their deadline.">
                <TimeSeriesChart kind="line" title={`Corrective-action backlog ${bucketNote}`} emptyText="No corrective actions in this period." data={backlog.points} series={[{ key: "backlog", label: "Backlog", color: "navy" }, { key: "pastDeadline", label: "Past deadline", color: "red" }]} />
              </Panel>
            </Section>
          )}

          <Section title="Job safety analyses">
            {jsaFailed && <p className="text-xs text-muted-foreground lg:col-span-2">Job safety analyses could not be loaded, so these figures may be incomplete.</p>}
            <Panel title="JSA activity" note={`By status, ${bucketNote}. Dated by when each was submitted (or created, if still a draft).`}>
              <TimeSeriesChart kind="stack" title={`Job safety analyses ${bucketNote}`} data={jsaTrend.points} series={JSA_SERIES} />
            </Panel>
            <Panel title="Highest hazard risk per JSA" note={`${jsasWin.length} JSAs in ${periodLabel(period).toLowerCase()}. Each is counted once, at its highest-rated hazard.`}>
              <KeyedColumns rows={jsaRisk} colors={SEV_COLORS} title="JSAs by highest hazard risk" />
            </Panel>
          </Section>

          {benchmark !== undefined && !(!benchmark.available && (benchmark.reason === "not_deployed" || benchmark.reason === "error")) && (
            <Section title="How you compare">
              <div className="min-w-0 lg:col-span-2">
                <Panel title="Your company and the national median" note={`${period === "all" ? "The last 2 years" : periodLabel(period)}. Medians across approved companies, never an individual company. Counts per site, so company size does not skew them.`}>
                  <BenchmarkChart benchmark={benchmark} />
                </Panel>
              </div>
            </Section>
          )}

          {showPeople && (
            <Section title="People">
              <div className="min-w-0 lg:col-span-2">
                <Panel title="Top reporters (most active workers)" note={`${periodLabel(period)}. Shown to company administrators, site managers and safety officers.`}>
                  {reporters.length === 0 ? (
                    <Quiet>Workers appear here once they submit an incident report or file a job safety analysis.</Quiet>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-sm">
                        <caption className="sr-only">Most active reporters</caption>
                        <thead>
                          <tr className="text-left text-xs text-muted-foreground">
                            <th scope="col" className="py-1 pr-2 font-normal">#</th>
                            <th scope="col" className="py-1 pr-2 font-normal">Worker name</th>
                            <th scope="col" className="py-1 pr-2 text-right font-normal">Reports submitted</th>
                            <th scope="col" className="py-1 pr-2 text-right font-normal">JSAs filed</th>
                            <th scope="col" className="py-1 text-right font-normal">Last active</th>
                          </tr>
                        </thead>
                        <tbody>
                          {reporters.map((r, i) => (
                            <tr key={r.userId} className="border-t border-border/60">
                              <td className="py-1.5 pr-2 tabular-nums">{i + 1}</td>
                              <th scope="row" className="py-1.5 pr-2 text-left font-normal">{r.name}</th>
                              <td className="py-1.5 pr-2 text-right tabular-nums">{r.reports}</td>
                              <td className="py-1.5 pr-2 text-right tabular-nums">{r.jsas}</td>
                              <td className="py-1.5 text-right text-xs text-muted-foreground">{r.lastActive ? new Date(r.lastActive).toLocaleString() : "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Panel>
              </div>
            </Section>
          )}
        </>
      )}
    </div>
  );
}

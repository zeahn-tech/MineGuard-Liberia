// ---------------------------------------------------------------------------
// COMPANY OVERSIGHT — the Ministry's cross-company summary (migration 0039).
// One row per company: sites, open and overdue corrective actions, incidents in the
// last 30 days and the last inspection. The database scopes every number to the
// signed-in person (a county inspector sees their scope; an administrator sees all).
// ---------------------------------------------------------------------------
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { useAuth } from "@/hooks/use-auth";
import { api } from "@/lib/backend";
import { useQuery } from "@/lib/backend-react";
import { Link } from "react-router";
import { useEffect, useMemo, useState } from "react";
import { ArrowDown, ArrowUp, Download, FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { csvFile, downloadFile } from "@/lib/export-csv";
import {
  DEFAULT_OVERSIGHT_FILTER, oversightExportColumns, filterOversight, sortOversight,
  type OversightFilter, type OversightRow, type OversightSortKey, type SortDir,
} from "@/lib/oversight-table";
import { ministrySummary } from "@/lib/ministry-voice-review";
import { canSeeMinistryVoice, voiceByCompany, type CompanyVoice } from "@/lib/oversight-voice";
import { companyRiskRollup, riskChartRows } from "@/lib/oversight-risk";
import { OversightCharts } from "@/components/OversightCharts";
import { OversightWorkflowCharts } from "@/components/OversightWorkflowCharts";
import { useNow } from "@/hooks/use-now";
import { listAllAlertsForRollup, type AlertRollupRow } from "@/lib/emergency";
import { listAllJsas, type Jsa } from "@/lib/jsa";
import { PageLoading } from "@/components/PageLoading";
import { EmptyState } from "@/components/EmptyState";

function Stat({ label, value, tone }: { label: string; value: number; tone?: "bad" }) {
  return (
    <Card>
      <CardContent className="pt-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className={`display mt-1 text-2xl ${tone === "bad" && value > 0 ? "text-destructive" : ""}`}>{value}</p>
      </CardContent>
    </Card>
  );
}

export default function Oversight() {
  const { user } = useAuth();
  const baseRows = useQuery(api.oversight.list);
  const siteList = useQuery(api.sites.list);
  const riskScores = useQuery(api.sites.riskScores);
  const requests = useQuery(api.siteRequests.list);
  const assignments = useQuery(api.inspections.listAssignments);
  const now = useNow();
  const isAdmin = user?.role === "admin";
  const pending = (requests ?? []).filter((r) => r.status === "pending").length;

  // Worker Voice counts: Ministry reviewers only. The database refuses everyone else, so a failed call
  // simply leaves the columns hidden.
  const showVoice = canSeeMinistryVoice(user);
  const [voice, setVoice] = useState<Map<string, CompanyVoice> | null>(null);
  useEffect(() => {
    if (!showVoice) return;
    let live = true;
    ministrySummary().then((s) => live && setVoice(voiceByCompany(s.by_company))).catch(() => live && setVoice(null));
    return () => { live = false; };
  }, [showVoice]);
  const hasVoice = showVoice && voice !== null;

  // Emergency alerts and JSAs per company. The database returns only what this account's role and scope allow;
  // if either read is refused or fails, that chart is simply not drawn.
  const [alertRows, setAlertRows] = useState<AlertRollupRow[] | null>(null);
  const [jsaRows, setJsaRows] = useState<Jsa[] | null>(null);
  useEffect(() => {
    let live = true;
    listAllAlertsForRollup().then((a) => live && setAlertRows(a)).catch(() => live && setAlertRows(null));
    listAllJsas().then((j) => live && setJsaRows(j)).catch(() => live && setJsaRows(null));
    return () => { live = false; };
  }, []);
  const riskByCompany = useMemo(
    () => (siteList && riskScores ? companyRiskRollup(siteList, riskScores) : undefined),
    [siteList, riskScores],
  );
  const rows: OversightRow[] | undefined = useMemo(
    () => baseRows?.map((r) => {
      const c = riskByCompany?.get(r.organizationId);
      const v = voice?.get(r.organizationId);
      return {
        ...r,
        ...(c ? { topRisk: c.top, avgRisk: c.avg } : {}),
        ...(voice ? { voiceOpen: v?.open ?? 0, voiceSerious: v?.seriousOpen ?? 0 } : {}),
      };
    }),
    [baseRows, riskByCompany, voice],
  );
  const riskRows = useMemo(() => (rows && riskByCompany ? riskChartRows(rows, riskByCompany) : []), [rows, riskByCompany]);
  const [filter, setFilter] = useState<OversightFilter>(DEFAULT_OVERSIGHT_FILTER);
  const [sort, setSort] = useState<{ key: OversightSortKey; dir: SortDir } | null>(null);
  const shown = useMemo(() => {
    const kept = filterOversight(rows ?? [], filter);
    return sort ? sortOversight(kept, sort.key, sort.dir) : kept;
  }, [rows, filter, sort]);
  const filtering = filter.query.trim() !== "" || filter.status !== "all" || filter.onlyOverdue || filter.seriousVoice;
  const toggleSort = (key: OversightSortKey) =>
    setSort((s) => (s?.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: key === "name" ? "asc" : "desc" }));
  const exportCsv = () => downloadFile(csvFile(shown, oversightExportColumns(hasVoice), "company-oversight"));
  const sortHead = (key: OversightSortKey, label: string) => (
    <th
      className="px-3 py-2 font-medium"
      aria-sort={sort?.key === key ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
    >
      <button type="button" onClick={() => toggleSort(key)} className="inline-flex items-center gap-1 text-left hover:text-foreground">
        {label}
        {sort?.key === key && (sort.dir === "asc" ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden />)}
      </button>
    </th>
  );

  const sum = (k: "sites" | "openActions" | "overdueActions" | "incidents30d") => (rows ?? []).reduce((n, r) => n + r[k], 0);

  return (
    <div className="min-w-0 space-y-6">
      <header>
        <p className="kicker">Regulation</p>
        <h1 className="display mt-1 text-2xl sm:text-3xl">Company oversight</h1>
        <p className="mt-2 max-w-2xl text-sm text-muted-foreground">
          How each company stands, within your scope. Open a company to see its sites{isAdmin ? ", people and requests" : ""}.
        </p>
      </header>

      {rows === undefined ? (
        <PageLoading shape="table" label="company oversight" />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <Stat label="Companies" value={rows.length} />
            <Stat label="Sites" value={sum("sites")} />
            <Stat label="Open actions" value={sum("openActions")} />
            <Stat label="Overdue actions" value={sum("overdueActions")} tone="bad" />
            <Stat label="Incidents (30 days)" value={sum("incidents30d")} />
          </div>
          <OversightCharts rows={rows} riskRows={riskRows} riskTotal={rows.filter((r) => riskByCompany?.has(r.organizationId)).length} />
          <OversightWorkflowCharts companies={rows} sites={siteList} assignments={assignments} requests={requests} alerts={alertRows} jsas={jsaRows} now={now} />
          {isAdmin && pending > 0 && (
            <p className="text-sm">
              <Link to="/portal/site-requests" className="underline underline-offset-2">{pending} site request{pending === 1 ? "" : "s"} waiting for review</Link>
            </p>
          )}
          {hasVoice && rows.filter((r) => (r.voiceSerious ?? 0) > 0).length > 0 && (
            <p className="text-sm">
              <Link to="/portal/voice-ministry" className="underline underline-offset-2">
                {rows.filter((r) => (r.voiceSerious ?? 0) > 0).length} compan{rows.filter((r) => (r.voiceSerious ?? 0) > 0).length === 1 ? "y has" : "ies have"} serious worker reports waiting for review
              </Link>
            </p>
          )}
          {rows.length === 0 ? (
            <EmptyState title="No companies in your scope" why="Companies appear here once they have sites you are responsible for." />
          ) : (
            <>
            <div className="flex flex-wrap items-center gap-2 print:hidden">
              <Input
                type="search"
                value={filter.query}
                onChange={(e) => setFilter({ ...filter, query: e.target.value })}
                placeholder="Search companies"
                aria-label="Search companies"
                className="w-full sm:w-64"
              />
              <select
                value={filter.status}
                onChange={(e) => setFilter({ ...filter, status: e.target.value as OversightFilter["status"] })}
                aria-label="Filter by company status"
                className="h-9 rounded-md border border-input bg-background px-2 text-sm"
              >
                <option value="all">All statuses</option>
                <option value="approved">Approved</option>
                <option value="needs_attention">Not approved</option>
              </select>
              <label className="inline-flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={filter.onlyOverdue}
                  onChange={(e) => setFilter({ ...filter, onlyOverdue: e.target.checked })}
                />
                Overdue actions only
              </label>
              {hasVoice && (
                <label className="inline-flex items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={filter.seriousVoice}
                    onChange={(e) => setFilter({ ...filter, seriousVoice: e.target.checked })}
                  />
                  Serious worker reports only
                </label>
              )}
              <div className="ml-auto flex flex-wrap gap-2">
                <Button asChild variant="outline" size="sm">
                  <Link to="/portal/reports"><FileText className="size-4" aria-hidden /> Summary report</Link>
                </Button>
                <Button type="button" variant="outline" size="sm" onClick={exportCsv} disabled={shown.length === 0}>
                  <Download className="size-4" aria-hidden /> Export CSV
                </Button>
              </div>
            </div>
            <p className="text-xs text-muted-foreground" aria-live="polite">
              {filtering ? `Showing ${shown.length} of ${rows.length} companies` : `${rows.length} ${rows.length === 1 ? "company" : "companies"}`}
            </p>
            <p className="text-xs text-muted-foreground">
              Risk scores are computed from each site's records under the current risk configuration. They are decision support only, not a determination about a company.
            </p>
            {shown.length === 0 ? (
              <EmptyState title="No companies match" why="Clear the search or filters to see every company in your scope." />
            ) : (
            <div className="overflow-x-auto rounded-md border">
              <table className="w-full min-w-[56rem] text-left text-sm">
                <thead className="bg-muted/50 text-xs text-muted-foreground">
                  <tr>
                    {sortHead("name", "Company")}
                    {sortHead("sites", "Sites")}
                    {sortHead("openActions", "Open actions")}
                    {sortHead("overdueActions", "Overdue")}
                    {sortHead("incidents30d", "Incidents (30 d)")}
                    {hasVoice && sortHead("voiceOpen", "Worker reports (open)")}
                    {hasVoice && sortHead("voiceSerious", "Serious")}
                    {sortHead("topRisk", "Top site risk")}
                    {sortHead("avgRisk", "Avg site risk")}
                    {sortHead("lastInspection", "Last inspection")}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((r) => (
                    <tr key={r.organizationId} className="border-t">
                      <td className="px-3 py-2">
                        <Link
                          className="font-medium underline-offset-2 hover:underline"
                          to={isAdmin ? `/portal/companies/${r.organizationId}` : `/portal/sites?company=${r.organizationId}`}
                        >
                          {r.name}
                        </Link>
                        {r.status !== "approved" && <Badge variant="destructive" className="ml-2">{r.status.replace(/_/g, " ")}</Badge>}
                      </td>
                      <td className="px-3 py-2 tabular-nums">{r.sites}</td>
                      <td className="px-3 py-2 tabular-nums">{r.openActions}</td>
                      <td className={`px-3 py-2 tabular-nums ${r.overdueActions > 0 ? "font-medium text-destructive" : ""}`}>{r.overdueActions}</td>
                      <td className="px-3 py-2 tabular-nums">{r.incidents30d}</td>
                      {hasVoice && <td className="px-3 py-2 tabular-nums">{r.voiceOpen ?? 0}</td>}
                      {hasVoice && (
                        <td className={`px-3 py-2 tabular-nums ${(r.voiceSerious ?? 0) > 0 ? "font-medium text-destructive" : ""}`}>
                          {r.voiceSerious ?? 0}
                        </td>
                      )}
                      <td className="px-3 py-2 tabular-nums">{r.topRisk ?? "—"}</td>
                      <td className="px-3 py-2 tabular-nums">{r.avgRisk ?? "—"}</td>
                      <td className="px-3 py-2 text-xs text-muted-foreground">{r.lastInspection ? new Date(r.lastInspection).toLocaleDateString() : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            )}
            </>
          )}
        </>
      )}
    </div>
  );
}

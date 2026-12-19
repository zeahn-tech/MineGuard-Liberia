// ---------------------------------------------------------------------------
// OVERSIGHT WORKFLOW CHARTS — two company comparisons for the Ministry oversight screen: which companies have
// inspection assignments past their due date, and which have site requests waiting for review. Counts only,
// top companies shown, nothing drawn when there is nothing to show.
// ---------------------------------------------------------------------------
import { ChartCard } from "@/components/BarList";
import { HBars } from "@/components/HBars";
import { useMemo } from "react";
import { Link, useNavigate } from "react-router";
import { activeAlertsByCompany, assignmentsByCompany, jsaReviewByCompany, pendingRequestsByCompany } from "@/lib/oversight-workflow";
import type { InspectionAssignment, SiteRequest } from "@/lib/types";

const TOP = 10;

export function OversightWorkflowCharts({
  companies, sites, assignments, requests, alerts, jsas, now,
}: {
  companies: readonly { organizationId: string; name: string }[];
  sites: readonly { _id: string; organizationId?: string }[] | undefined;
  assignments: InspectionAssignment[] | undefined;
  requests: SiteRequest[] | undefined;
  /** Optional: null or undefined while loading or when the caller may not read them. */
  alerts?: { site_id: string; status: string; severity: string }[] | null;
  jsas?: { site_id: string; status: string }[] | null;
  now: number;
}) {
  const names = useMemo(() => new Map(companies.map((c) => [c.organizationId, c.name])), [companies]);
  const assignRows = useMemo(
    () => (assignments && sites ? assignmentsByCompany(assignments, sites, names, now) : []),
    [assignments, sites, names, now],
  );
  const requestRows = useMemo(() => pendingRequestsByCompany(requests ?? []), [requests]);

  const overdue = assignRows.filter((r) => r.overdue > 0).slice(0, TOP);
  const totalOverdue = assignRows.reduce((n, r) => n + r.overdue, 0);
  const totalOpen = assignRows.reduce((n, r) => n + r.open, 0);
  const waiting = requestRows.slice(0, TOP);
  const totalWaiting = requestRows.reduce((n, r) => n + r.pending, 0);
  const totalMismatch = requestRows.reduce((n, r) => n + r.mismatch, 0);

  const alertRows = useMemo(() => (alerts && sites ? activeAlertsByCompany(alerts, sites, names) : []), [alerts, sites, names]);
  const navigate = useNavigate();
  const jsaRows = useMemo(() => (jsas && sites ? jsaReviewByCompany(jsas, sites, names) : []), [jsas, sites, names]);
  const alertTop = alertRows.slice(0, TOP);
  const totalActive = alertRows.reduce((n, r) => n + r.active, 0);
  const totalCritical = alertRows.reduce((n, r) => n + r.critical, 0);
  const jsaTop = jsaRows.filter((r) => r.awaiting > 0).slice(0, TOP);
  const totalAwaiting = jsaRows.reduce((n, r) => n + r.awaiting, 0);
  const totalJsaRejected = jsaRows.reduce((n, r) => n + r.rejected, 0);

  if (assignRows.length === 0 && requestRows.length === 0 && alertRows.length === 0 && jsaRows.length === 0) return null;
  return (
    <section aria-label="Company workflow charts" className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
      {assignRows.length > 0 && (
        <ChartCard
          title="Overdue inspection assignments"
          note={
            totalOverdue === 0
              ? `No assignments are overdue. ${totalOpen} open and on time.`
              : `${totalOverdue} overdue and ${totalOpen} open on time, across ${assignRows.length} ${assignRows.length === 1 ? "company" : "companies"}.${overdue.length < assignRows.filter((r) => r.overdue > 0).length ? ` Top ${TOP} shown.` : ""}`
          }
        >
          {overdue.length > 0 && (
            <HBars
              ariaLabel={`Overdue inspection assignments by company. ${overdue.map((r) => `${r.name}: ${r.overdue}`).join("; ")}`}
              rows={overdue.map((r) => ({ key: r.organizationId, label: r.name, value: r.overdue, color: "red" as const }))}
              showShare={false}
              labelWidth={150}
            />
          )}
        </ChartCard>
      )}
      {requestRows.length > 0 && (
        <ChartCard
          title="Site requests waiting for review"
          note={`${totalWaiting} waiting${totalMismatch > 0 ? `, ${totalMismatch} with a position outside the chosen county` : ""}.${requestRows.length > TOP ? ` Top ${TOP} shown.` : ""}`}
        >
          <HBars
            ariaLabel={`Site requests waiting for review by company. ${waiting.map((r) => `${r.name}: ${r.pending}`).join("; ")}`}
            rows={waiting.map((r) => ({ key: r.organizationId, label: r.name, value: r.pending, color: "amber" as const }))}
            showShare={false}
            labelWidth={150}
          />
        </ChartCard>
      )}
      {alertRows.length > 0 && (
        <ChartCard
          title="Active emergency alerts"
          note={`${totalActive} active${totalCritical > 0 ? `, ${totalCritical} critical` : ""}, across ${alertRows.length} ${alertRows.length === 1 ? "company" : "companies"}.${alertRows.length > TOP ? ` Top ${TOP} shown.` : ""}`}
        >
          <HBars
            ariaLabel={`Active emergency alerts by company. ${alertTop.map((r) => `${r.name}: ${r.active}${r.critical ? `, ${r.critical} critical` : ""}`).join("; ")}`}
            rows={alertTop.map((r) => ({ key: r.organizationId, label: r.name, value: r.active, color: r.critical > 0 ? ("red" as const) : ("amber" as const) }))}
            showShare={false}
            labelWidth={150}
          />
        </ChartCard>
      )}
      {jsaRows.length > 0 && (
        <ChartCard
          title="JSAs waiting for review"
          note={totalAwaiting === 0 ? `Nothing is waiting. ${totalJsaRejected} rejected.` : `${totalAwaiting} waiting, ${totalJsaRejected} rejected.${jsaRows.filter((r) => r.awaiting > 0).length > TOP ? ` Top ${TOP} shown.` : ""}`}
        >
          {jsaTop.length > 0 && (
            <HBars
              ariaLabel={`JSAs waiting for review by company. ${jsaTop.map((r) => `${r.name}: ${r.awaiting}`).join("; ")}`}
              rows={jsaTop.map((r) => ({ key: r.organizationId, label: r.name, value: r.awaiting, color: "navy" as const }))}
              showShare={false}
              labelWidth={150}
              onSelect={(row) => navigate(`/portal/jsa?company=${row.key}&status=submitted`)}
            />
          )}
          {/* The same shortcuts as links, for keyboard and screen-reader use. The register applies the signed-in person's own scope. */}
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
            <li><Link className="underline underline-offset-2" to="/portal/jsa?status=submitted">All waiting JSAs in the register</Link></li>
            {jsaTop.slice(0, 3).map((r) => (
              <li key={r.organizationId}><Link className="underline underline-offset-2" to={`/portal/jsa?company=${r.organizationId}&status=submitted`}>{r.name} ({r.awaiting})</Link></li>
            ))}
          </ul>
        </ChartCard>
      )}
    </section>
  );
}

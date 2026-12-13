// ---------------------------------------------------------------------------
// OVERSIGHT WORKFLOW CHARTS — two company comparisons for the Ministry oversight screen: which companies have
// inspection assignments past their due date, and which have site requests waiting for review. Counts only,
// top companies shown, nothing drawn when there is nothing to show.
// ---------------------------------------------------------------------------
import { ChartCard } from "@/components/BarList";
import { HBars } from "@/components/HBars";
import { useMemo } from "react";
import { assignmentsByCompany, pendingRequestsByCompany } from "@/lib/oversight-workflow";
import type { InspectionAssignment, SiteRequest } from "@/lib/types";

const TOP = 10;

export function OversightWorkflowCharts({
  companies, sites, assignments, requests, now,
}: {
  companies: readonly { organizationId: string; name: string }[];
  sites: readonly { _id: string; organizationId?: string }[] | undefined;
  assignments: InspectionAssignment[] | undefined;
  requests: SiteRequest[] | undefined;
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

  if (assignRows.length === 0 && requestRows.length === 0) return null;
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
    </section>
  );
}

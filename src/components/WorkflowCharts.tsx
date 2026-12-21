// ---------------------------------------------------------------------------
// WORKFLOW CHARTS — small companions to the lists on the Inspections, Emergency and Site-requests
// screens. Each chart reads only rows the page already holds (aggregation in lib/workflow-charts),
// shows nothing when there is nothing to show, and writes its counts into a spoken summary so
// colour is never the only cue.
// ---------------------------------------------------------------------------
import { ChartCard } from "@/components/BarList";
import { HBars } from "@/components/HBars";
import { KeyedColumns, TimeSeriesChart } from "@/components/OperatorCharts";
import {
  alertSeverityCounts, alertStatusCounts, alertsByWeek, assignmentStateCounts, assignmentTurnaround,
  inspectionOutcomeCounts, siteRequestStatusCounts, sitePositionCheckCounts, turnaroundBuckets,
} from "@/lib/workflow-charts";
import { Donut } from "@/components/Donut";
import { jsaHighestRisk } from "@/lib/operator-analytics";
import {
  alertPushRows, alertResponseSlices, type AuditActivity, companyStatusCounts, type AlertCountsLite,
} from "@/lib/workflow-charts";
import {
  jsaApprovalRoute, jsaStatusCounts, noticeReadRows, pushReachSlices, pushTotalsFromTypes, pushTypeRows, showDeviceTrustChart,
  type PushAdoptionSummary, type PushByType,
} from "@/lib/workflow-charts";
import { ChartCsv } from "@/components/ChartCsv";
import type { Jsa } from "@/lib/jsa";
import type { InspectionAssignment, InspectionStatus, SiteRequest } from "@/lib/types";
import type { ListedAlert } from "@/lib/emergency";

const grid = "grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2";

/** Assignments by state, inspections by review outcome, and days from assignment to completion. */
export function InspectionWorkflowCharts({
  assignments, inspections, now,
}: {
  assignments: InspectionAssignment[] | undefined;
  inspections: { status: InspectionStatus; revisionNumber?: number }[];
  now: number;
}) {
  const a = assignments ?? [];
  const states = assignmentStateCounts(a, now);
  const outcomes = inspectionOutcomeCounts(inspections);
  const outcomeBars = outcomes.filter((o) => o.key !== "revisions");
  const revisions = outcomes.find((o) => o.key === "revisions")?.value ?? 0;
  const t = assignmentTurnaround(a);
  if (a.length === 0 && inspections.length === 0) return null;
  return (
    <section aria-label="Inspection workflow charts" className={grid}>
      {a.length > 0 && (
        <ChartCard title="Assignments by state" note="Open assignments past their due date count as overdue.">
          <KeyedColumns
            rows={states}
            colors={{ open: "navy", overdue: "red", completed: "green", cancelled: "gray" }}
            title="Inspection assignments by state"
            height={180}
          />
        </ChartCard>
      )}
      {inspections.length > 0 && (
        <ChartCard
          title="Inspections by review outcome"
          note={revisions > 0 ? `${revisions} of these ${revisions === 1 ? "is a revision" : "are revisions"} of a rejected inspection.` : "In workflow order, from draft to decision."}
        >
          <KeyedColumns
            rows={outcomeBars}
            colors={{ draft: "gray", submitted: "amber", under_review: "orange", approved: "green", rejected: "red" }}
            title="Inspections by review outcome"
            height={180}
          />
        </ChartCard>
      )}
      {t.count > 0 && (
        <ChartCard
          title="Days from assignment to completion"
          note={`${t.count} completed · average ${t.averageDays} days · median ${t.medianDays} days.`}
        >
          <KeyedColumns
            rows={turnaroundBuckets(a)}
            colors={{ d0: "green", d1: "teal", d4: "navy", d8: "amber", d15: "red" }}
            title="Days from assignment to completion"
            height={180}
          />
        </ChartCard>
      )}
    </section>
  );
}

/** Alerts by severity and status, plus alerts created per week by severity. */
export function EmergencyAlertCharts({ alerts, now }: { alerts: ListedAlert[]; now: number }) {
  if (alerts.length === 0) return null;
  const weeks = alertsByWeek(alerts, now);
  return (
    <section aria-label="Emergency alert charts" className={grid}>
      <ChartCard title="Alerts by severity" note={`${alerts.length.toLocaleString()} alert${alerts.length === 1 ? "" : "s"} you can see.`}>
        <HBars
          ariaLabel="Emergency alerts by severity"
          rows={alertSeverityCounts(alerts).map((r) => ({ ...r, color: r.key === "critical" ? "red" : r.key === "warning" ? "amber" : "navy" }))}
          labelWidth={90}
        />
      </ChartCard>
      <ChartCard title="Alerts by status" note="Drafts have not been sent.">
        <KeyedColumns
          rows={alertStatusCounts(alerts)}
          colors={{ draft: "gray", active: "red", resolved: "green", cancelled: "gray" }}
          title="Emergency alerts by status"
          height={180}
        />
      </ChartCard>
      <div className="md:col-span-2 min-w-0">
        <ChartCard title="Alerts created, last 8 weeks" note="Per week, by severity. Week labels show the day/month the week began.">
          <TimeSeriesChart
            kind="stack"
            title="Emergency alerts created per week"
            data={weeks}
            series={[
              { key: "advisory", label: "Advisory", color: "navy" },
              { key: "warning", label: "Warning", color: "amber" },
              { key: "critical", label: "Critical", color: "red" },
            ]}
            height={200}
            emptyText="No alerts created in the last 8 weeks."
          />
        </ChartCard>
      </div>
    </section>
  );
}

/** Site requests by status, and whether requested positions agree with the chosen county. */
export function SiteRequestCharts({ requests }: { requests: SiteRequest[] }) {
  if (requests.length === 0) return null;
  return (
    <section aria-label="Site request charts" className={grid}>
      <ChartCard title="Site requests by status" note={`${requests.length.toLocaleString()} request${requests.length === 1 ? "" : "s"}.`}>
        <KeyedColumns
          rows={siteRequestStatusCounts(requests)}
          colors={{ pending: "amber", approved: "green", rejected: "red", cancelled: "gray" }}
          title="Site requests by status"
          height={180}
        />
      </ChartCard>
      <ChartCard title="County and position check" note="Whether each requested position falls inside the county chosen for it.">
        <HBars
          ariaLabel="Site requests by county and position check"
          rows={sitePositionCheckCounts(requests).map((r) => ({ ...r, color: r.key === "match" ? "green" : r.key === "near" ? "amber" : r.key === "mismatch" ? "red" : "gray" }))}
          labelWidth={160}
        />
      </ChartCard>
    </section>
  );
}

/** JSAs by review state, highest hazard risk per JSA, and how approved ones were approved. */
export function JsaCharts({ jsas }: { jsas: Jsa[] }) {
  if (jsas.length === 0) return null;
  const route = jsaApprovalRoute(jsas);
  return (
    <section aria-label="Job safety analysis charts" className={grid}>
      <ChartCard title="JSAs by review state" note={`${jsas.length.toLocaleString()} JSA${jsas.length === 1 ? "" : "s"} you can see.`}>
        <KeyedColumns
          rows={jsaStatusCounts(jsas)}
          colors={{ draft: "gray", submitted: "navy", approved: "green", rejected: "red" }}
          title="Job safety analyses by review state"
          height={180}
        />
      </ChartCard>
      <ChartCard title="Highest hazard risk per JSA" note="Each JSA is counted once, at its highest-rated hazard.">
        <KeyedColumns
          rows={jsaHighestRisk(jsas.map((j) => ({ status: j.status, created_at: j.created_at, submitted_at: j.submitted_at, hazards: j.hazards })))}
          colors={{ critical: "red", high: "orange", medium: "amber", low: "teal" }}
          title="JSAs by highest hazard risk"
          height={180}
        />
      </ChartCard>
      {route.some((r) => r.value > 0) && (
        <ChartCard title="How approved JSAs were approved" note="Automatic approval applies to JSAs prepared by a company administrator, site manager or safety officer.">
          <Donut
            ariaLabel="Approved JSAs by approval route"
            centerSub="approved"
            slices={[
              { key: "reviewed", label: route[0].label, value: route[0].value, color: "navy" },
              { key: "auto", label: route[1].label, value: route[1].value, color: "teal" },
            ]}
          />
        </ChartCard>
      )}
    </section>
  );
}

/** One bar per account type, split into signed in / signed out only / not reachable. Counts are written beside each bar. */
function PushReachByType({ byType }: { byType: PushByType }) {
  const rows = pushTypeRows(byType);
  const seg = [
    { key: "signedIn", label: "Reachable, signed in", cls: "bg-green-600 dark:bg-green-400" },
    { key: "signedOutOnly", label: "Reachable, signed out only", cls: "bg-amber-600 dark:bg-amber-400" },
    { key: "notReachable", label: "Not reachable", cls: "bg-gray-500 dark:bg-gray-400" },
  ] as const;
  return (
    <div className="min-w-0 space-y-3">
      <ul className="space-y-3">
        {rows.map((r) => {
          const pct = (v: number) => `${(v / r.accounts) * 100}%`;
          const summary = `${r.label}: ${r.accounts} ${r.accounts === 1 ? "account" : "accounts"}; ${r.signedIn} reachable and signed in; ${r.signedOutOnly} reachable, signed out only; ${r.notReachable} not reachable`;
          return (
            <li key={r.key} className="min-w-0">
              <div className="flex flex-wrap items-baseline justify-between gap-x-2 text-sm">
                <span className="font-medium">{r.label}</span>
                <span className="text-xs text-muted-foreground">{r.signedIn + r.signedOutOnly} of {r.accounts} reachable</span>
              </div>
              <div role="img" aria-label={summary} className="mt-1 flex h-3 w-full overflow-hidden rounded-sm bg-muted">
                {seg.map((g) => r[g.key] > 0 && <div key={g.key} className={g.cls} style={{ width: pct(r[g.key]) }} />)}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {r.signedIn} signed in · {r.signedOutOnly} signed out only · {r.notReachable} not reachable
              </p>
            </li>
          );
        })}
      </ul>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground" aria-hidden="true">
        {seg.map((g) => <li key={g.key} className="flex items-center gap-1.5"><span className={`size-2.5 rounded-sm ${g.cls}`} />{g.label}</li>)}
      </ul>
      <ChartCsv
        name="Push notification reach by account type"
        headers={["Account type", "Accounts", "Reachable, signed in", "Reachable, signed out only", "Not reachable"]}
        rows={rows.map((r) => [r.label, r.accounts, r.signedIn, r.signedOutOnly, r.notReachable])}
      />
    </div>
  );
}

/** Who a notification can reach: signed in, signed out but still registered, or not at all. Counts only.
 *  With the 0117 split it also shows the same reach for Ministry staff, company users and public accounts, so a total
 *  is never read as "Ministry staff"; the device-trust chart appears only when at least one device is shared. */
export function PushAdoptionChart({ summary }: { summary: PushAdoptionSummary | null | undefined }) {
  if (!summary) return null;
  const byType = summary.byType;
  const totals = byType ? pushTotalsFromTypes(byType) : null;
  // With the split, the donut counts the same real accounts as the bars (guests and deleted accounts left out).
  const view: PushAdoptionSummary = totals
    ? { ...summary, users: totals.users, signedInUsers: totals.signedIn, signedOutOnlyUsers: totals.signedOutOnly, reachableUsers: totals.signedIn + totals.signedOutOnly }
    : summary;
  if (view.users === 0) return null;
  const rows = pushReachSlices(view);
  const colors = { signedIn: "green", signedOut: "amber", none: "gray" } as const;
  return (
    <section aria-label="Push notification reach" className={grid}>
      <ChartCard
        title="Push notification reach"
        note={`${view.reachableUsers.toLocaleString()} of ${view.users.toLocaleString()} accounts have a registered device. Signed-out devices receive generic alerts only.`}
      >
        <Donut
          ariaLabel="Accounts by push notification reach"
          centerSub="accounts"
          slices={rows.map((r) => ({ ...r, color: colors[r.key as keyof typeof colors] }))}
        />
      </ChartCard>
      {byType && (
        <ChartCard title="Reach by account type" note="Ministry staff, company users and public accounts, counted separately.">
          <PushReachByType byType={byType} />
        </ChartCard>
      )}
      {showDeviceTrustChart(summary) && (
        <ChartCard title="Registered devices by trust" note="As each person described the device: personal, or shared with others.">
          <KeyedColumns
            rows={[
              { key: "personal", label: "Personal", value: summary.personalDevices },
              { key: "shared", label: "Shared", value: summary.sharedDevices },
            ]}
            colors={{ personal: "navy", shared: "amber" }}
            title="Registered push devices by trust"
            height={180}
            emptyText="No devices registered yet."
          />
        </ChartCard>
      )}
    </section>
  );
}

/** Share of administrators who have read each recent Ministry notice. Counts only. */
export function NoticeReadChart({ notices }: { notices: { id: string; title: string; recipientCount: number; readCount: number; sentAt: number }[] }) {
  const rows = noticeReadRows(notices);
  if (rows.length === 0) return null;
  return (
    <ChartCard title="Read rate by notice" note="Percent of recipient administrators who have read each of your latest notices. The Ministry never sees who read one.">
      <HBars
        ariaLabel={`Read rate by notice. ${rows.map((r) => `${r.label}: ${r.read} of ${r.recipients} read`).join("; ")}`}
        rows={rows.map((r) => ({ key: r.key, label: r.label, value: r.value, color: r.value >= 80 ? "green" : r.value >= 50 ? "amber" : "red" }))}
        suffix="%"
        showShare={false}
        labelWidth={170}
      />
    </ChartCard>
  );
}

/** On one alert's page: who has acknowledged it, and what the push service did. Counts only. */
export function AlertDeliveryCharts({ counts }: { counts: AlertCountsLite }) {
  if (counts.audience <= 0) return null;
  const r = alertResponseSlices(counts);
  const colors = { current: "green", earlier: "amber", none: "gray" } as const;
  return (
    <section aria-label="Alert response charts" className={grid}>
      <ChartCard title="Acknowledgement" note={`${counts.audience.toLocaleString()} in the audience.`}>
        <Donut ariaLabel="Alert acknowledgement" centerSub="in audience" slices={r.map((x) => ({ ...x, color: colors[x.key as keyof typeof colors] }))} />
      </ChartCard>
      <ChartCard title="Push delivery" note="Accepted by the push service is not proof it reached the device.">
        <HBars
          ariaLabel="Push delivery states"
          rows={alertPushRows(counts).filter((x) => x.value > 0).map((x) => ({ ...x, color: x.key === "accepted" ? "green" : x.key === "failed" ? "red" : x.key === "queued" ? "navy" : "gray" }))}
          showShare={false}
          labelWidth={170}
        />
      </ChartCard>
    </section>
  );
}

/** Audit activity over the last 14 days and the most frequent actions, counted over every entry. */
export function AuditCharts({ activity }: { activity: AuditActivity }) {
  return (
    <section aria-label="Audit log charts" className={grid}>
      <ChartCard title="Activity, last 14 days" note={`All ${activity.total.toLocaleString()} entries in the period (UTC days).`}>
        <TimeSeriesChart
          kind="line"
          title="Audit entries per day"
          data={activity.days}
          series={[{ key: "entries", label: "Entries", color: "navy" }]}
          height={200}
          emptyText="No entries in the last 14 days."
        />
      </ChartCard>
      <ChartCard title="Most frequent actions" note="Last 14 days.">
        {activity.actions.length === 0 ? (
          <p className="text-xs text-muted-foreground">No entries in the last 14 days.</p>
        ) : (
          <HBars ariaLabel="Most frequent audit actions" rows={activity.actions} color="teal" showShare={false} labelWidth={150} />
        )}
      </ChartCard>
    </section>
  );
}

export function CompanyStatusChart({ companies }: { companies: { status: "pending_review" | "approved" | "suspended" | "deactivated" }[] }) {
  if (companies.length === 0) return null;
  return (
    <ChartCard title="Companies by status" note={`${companies.length.toLocaleString()} registered.`}>
      <KeyedColumns
        rows={companyStatusCounts(companies)}
        colors={{ pending_review: "amber", approved: "green", suspended: "orange", deactivated: "gray" }}
        title="Companies by status"
        height={180}
      />
    </ChartCard>
  );
}

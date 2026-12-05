// ---------------------------------------------------------------------------
// OPERATOR OVERVIEW — landing page of the /operate section.
// Own compliance position at a glance: obligations (corrective actions),
// findings on own sites, own sites registry. Everything server-scoped to the
// operator's tenant; nothing here exists for any other tenant.
// ---------------------------------------------------------------------------

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { useQuery } from "@/lib/backend-react";
import { api } from "@/lib/backend";
import { useAuth } from "@/hooks/use-auth";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  ClipboardList,
  FileCheck2,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Link } from "react-router";
import { useNow } from "@/hooks/use-now";
import { PageLoading } from "@/components/PageLoading";
import { EmptyState } from "@/components/EmptyState";
import { useCaAccess } from "@/hooks/use-ca-access";
import { CorrectiveActionsChart } from "@/components/CorrectiveActionsChart";
import { FindingsCharts } from "@/components/OperatorMiniCharts";
import { caCounts, findingsAwaitingAction, isRespondable } from "@/lib/corrective-actions";

const DAY = 86_400_000;

export default function OperatorOverview() {
  const now = useNow();
  const { user } = useAuth();
  const sitesQ = useQuery(api.sites.list);
  const obligationsQ = useQuery(api.inspections.listMyCorrectiveActions);
  const findingsQ = useQuery(api.inspections.listMyFindings);
  const me = useQuery(api.workforce.myMembership);
  const isCompanyAdmin = me?.orgRole === "company_admin" && me.memberStatus === "active" && me.companyStatus === "approved";
  const teamQ = useQuery(api.workforce.list, isCompanyAdmin && me ? { organizationId: me.organizationId } : "skip");

  const obligations = obligationsQ ?? [];
  const findings = findingsQ ?? [];
  const caAccess = useCaAccess();
  const showCa = caAccess === "allowed";
  const openCAs = obligations
    .filter((o) => isRespondable(o.status))
    .sort((a, b) => a.dueAt - b.dueAt);
  const counts = caCounts(obligations, now);
  const unanswered = findingsAwaitingAction(findings, obligations);
  const openFindings = findings.filter(
    (f) => f.status === "open" || f.status === "acknowledged",
  );

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div>
        <p className="kicker">Operator portal</p>
        <h1 className="display text-2xl">
          {user?.operatorName ?? "Your company"} — compliance overview
        </h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          Your company's sites and compliance obligations. You see your own
          records only — isolation is enforced by the server, not by this page.
        </p>
      </div>

      {isCompanyAdmin && teamQ && (
        <Link to="/operate/team" className="block">
          <Card className="paper rounded-none border-border shadow-none transition-colors hover:bg-muted/30">
            <CardContent className="flex flex-wrap items-center gap-3 pt-4">
              <Users className="size-5 text-muted-foreground" strokeWidth={1.5} />
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">Team</p>
                <p className="text-xs text-muted-foreground">
                  {teamQ.members.filter((m) => m.status === "active").length} active members ·{" "}
                  {teamQ.invitations.filter((i) => i.status === "pending" && i.expiresAt > now).length} invitations pending
                </p>
              </div>
              {teamQ.members.some((m) => m.status === "pending") && (
                <Badge variant="secondary">
                  {teamQ.members.filter((m) => m.status === "pending").length} awaiting approval
                </Badge>
              )}
            </CardContent>
          </Card>
        </Link>
      )}

      {/* Counters */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {showCa && (
        <Card className="paper rounded-none border-border shadow-none">
          <CardContent className="flex items-center gap-3 pt-4">
            <ClipboardList className="size-5 text-primary" strokeWidth={1.5} />
            <div>
              <p className="display text-2xl leading-none">{counts.needsResponse}</p>
              <p className="text-xs text-muted-foreground">open corrective actions</p>
            </div>
          </CardContent>
        </Card>
        )}
        {showCa && (
        <Card className="paper rounded-none border-border shadow-none">
          <CardContent className="flex items-center gap-3 pt-4">
            <AlertTriangle
              className={`size-5 ${counts.overdue > 0 ? "text-destructive" : "text-muted-foreground"}`}
              strokeWidth={1.5}
            />
            <div>
              <p className="display text-2xl leading-none">{counts.overdue}</p>
              <p className="text-xs text-muted-foreground">past deadline</p>
            </div>
          </CardContent>
        </Card>
        )}
        {showCa && (
        <Card className="paper rounded-none border-border shadow-none">
          <CardContent className="flex items-center gap-3 pt-4">
            <CheckCircle2 className="size-5 text-muted-foreground" strokeWidth={1.5} />
            <div>
              <p className="display text-2xl leading-none">{counts.awaitingVerification}</p>
              <p className="text-xs text-muted-foreground">awaiting verification</p>
            </div>
          </CardContent>
        </Card>
        )}
        <Card className="paper rounded-none border-border shadow-none">
          <CardContent className="flex items-center gap-3 pt-4">
            <FileCheck2 className="size-5 text-muted-foreground" strokeWidth={1.5} />
            <div>
              <p className="display text-2xl leading-none">{openFindings.length}</p>
              <p className="text-xs text-muted-foreground">open findings</p>
            </div>
          </CardContent>
        </Card>
      </div>

      {/* At a glance — the same figures as the counters, as charts */}
      {(showCa || findings.length > 0) && (
        <div className="min-w-0 space-y-3">
          {showCa && <CorrectiveActionsChart counts={counts} />}
          <FindingsCharts findings={findings} />
        </div>
      )}

      {/* Most urgent obligations — the operator's actionable list */}
      {showCa && (
      <Card className="paper rounded-none border-border shadow-none">
        <CardHeader className="pb-2">
          <p className="kicker">Do next</p>
          <CardTitle className="display text-lg">Obligations needing your response</CardTitle>
          <CardDescription>
            Open corrective actions on your sites, soonest deadline first.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          {obligationsQ === undefined && (
            <PageLoading shape="list" label="corrective actions" rows={2} compact />
          )}
          {obligationsQ !== undefined && openCAs.length === 0 && (
            <p className="text-sm text-muted-foreground">
              {unanswered.length > 0
                ? `Nothing to answer yet — ${unanswered.length} finding${unanswered.length === 1 ? " is" : "s are"} waiting for the reviewing authority to open a corrective action.`
                : "Nothing open — no action needed right now."}
            </p>
          )}
          {openCAs.slice(0, 5).map((o) => {
            const dueMs = o.dueAt - now;
            const isOverdue = dueMs < 0;
            return (
              <Link
                key={o._id}
                to="/operate/corrective-actions"
                className="block rounded border border-border bg-muted/30 p-3 transition-colors hover:bg-muted/60"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-sm font-medium">{o.findingTitle}</span>
                  <span className="text-xs text-muted-foreground">
                    · {o.siteCode} {o.siteName}
                  </span>
                  <span
                    className={`ml-auto text-xs ${isOverdue ? "font-medium text-destructive" : "text-muted-foreground"}`}
                  >
                    {isOverdue
                      ? `Overdue ${Math.ceil(-dueMs / DAY)} day(s)`
                      : `Due in ${Math.ceil(dueMs / DAY)} day(s)`}
                  </span>
                </div>
                <p className="mt-1 line-clamp-1 text-sm text-muted-foreground">{o.description}</p>
              </Link>
            );
          })}
          {openCAs.length > 5 && (
            <Link
              to="/operate/corrective-actions"
              className="block pt-1 text-sm text-primary underline-offset-4 hover:underline"
            >
              All open corrective actions →
            </Link>
          )}
        </CardContent>
      </Card>
      )}


      {/* Own sites quick glance */}
      <Card className="paper rounded-none border-border shadow-none">
        <CardHeader className="pb-2">
          <p className="kicker">Site registry</p>
          <CardTitle className="display text-lg">Your licensed sites</CardTitle>
        </CardHeader>
        <CardContent>
          {sitesQ === undefined && (
            <PageLoading shape="list" label="sites" rows={2} compact />
          )}
          {sitesQ !== undefined && (sitesQ ?? []).length === 0 && (
            <EmptyState
              icon={Building2}
              title="No sites registered to your company yet"
              why="The Ministry registers each site once it is authorized, so there is nothing to inspect or respond to yet. Ask the oversight administrator to register your sites."
            />
          )}
          <div className="grid gap-3 sm:grid-cols-2">
            {(sitesQ ?? []).map((s) => (
              <Link key={s._id} to={`/operate/sites/${s._id}`} className="block min-w-0">
                <div className="flex h-full items-center gap-3 rounded border border-border bg-muted/30 p-3 transition-colors hover:bg-muted/60">
                  <Building2 className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{s.name}</p>
                    <p className="text-xs text-muted-foreground">
                      {s.code} · {s.county} · {s.status.replace("_", " ")}
                    </p>
                  </div>
                  <span className="ml-auto text-right text-xs text-muted-foreground">
                    {(s.openActions ?? 0) === 0
                      ? "no open actions"
                      : `${s.openActions} open action(s)`}
                  </span>
                </div>
              </Link>
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

// ---------------------------------------------------------------------------
// OPERATOR SITES — the operator's own licensed sites (registry reads are the
// same server-scoped queries the staff portal uses; for an operator identity
// RLS + the client mirror return ONLY their tenant's rows).
// ---------------------------------------------------------------------------

import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ActivityFeed } from "@/components/ActivityFeed";
import { useQuery } from "@/lib/backend-react";
import { useNow } from "@/hooks/use-now";
import { useCaAccess } from "@/hooks/use-ca-access";
import { SiteComparisonCharts } from "@/components/OperatorMiniCharts";
import { api } from "@/lib/backend";
import { Building2, FileCheck2, MapPin } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { PageLoading } from "@/components/PageLoading";
import { SiteChangeDialog, type SiteChangeTarget } from "@/components/SiteChangeDialog";
import { EmptyState } from "@/components/EmptyState";

export function OperatorSites() {
  const now = useNow();
  const sitesQ = useQuery(api.sites.list);
  const incidentsQ = useQuery(api.records.listIncidents);
  const caAccess = useCaAccess();
  const actionsQ = useQuery(api.inspections.listMyCorrectiveActions, caAccess === "allowed" ? undefined : "skip");

  return (
    <div className="space-y-4 p-4 md:p-6">
      <div>
        <p className="kicker">Operator portal</p>
        <h1 className="display text-2xl">My sites</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          Registry records for your company. Status changes (verification,
          suspension, closure) are made by the oversight administrator — not by
          operators.
        </p>
      </div>

      {sitesQ === undefined && (
        <PageLoading shape="list" label="sites" />
      )}
      {sitesQ !== undefined && (sitesQ ?? []).length === 0 && (
        <EmptyState
          icon={Building2}
          title="No sites registered to your company yet"
          why="The Ministry registers each site once it is authorized. Until then there is nothing to inspect, report on or respond to — ask the oversight administrator to register your sites."
        />
      )}

      {sitesQ !== undefined && incidentsQ !== undefined && (caAccess === "denied" || actionsQ !== undefined) && (
        <SiteComparisonCharts
          incidents={incidentsQ ?? []}
          sites={(sitesQ ?? []).map((s) => ({ id: s._id, name: s.name, code: s.code }))}
          actions={caAccess === "allowed" ? actionsQ ?? [] : null}
          now={now}
        />
      )}

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {(sitesQ ?? []).map((s) => (
          <Link key={s._id} to={`/operate/sites/${s._id}`} className="block">
            <Card className="paper h-full rounded-none border-border shadow-none transition-colors hover:bg-muted/30">
              <CardContent className="pt-4">
                <div className="flex items-center gap-2">
                  <Building2 className="size-4 text-muted-foreground" strokeWidth={1.5} />
                  <span className="text-sm font-medium">{s.name}</span>
                </div>
                <p className="mt-1 text-xs text-muted-foreground">
                  {s.code} · {s.county}
                  {s.mineralType ? ` · ${s.mineralType}` : ""}
                </p>
                <p className="mt-2 flex items-center gap-1.5 text-xs">
                  <FileCheck2 className="size-3.5 text-muted-foreground" strokeWidth={1.5} />
                  {s.openActions ?? 0} open corrective action{(s.openActions ?? 0) === 1 ? "" : "s"}
                </p>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  );
}


const SITE_ROLE_LABEL: Record<string, string> = {
  site_manager: "Site manager",
  safety_officer: "Safety officer",
  supervisor: "Supervisor",
  worker: "Worker",
};

/**
 * SITE TEAM (Phase D). Shown only to those the backend lets manage this site's
 * people: company administrators and site managers assigned to THIS site. The
 * server re-checks every call; hiding this card is only a convenience.
 */
function SiteTeam({ siteId }: { siteId: string }) {
  const me = useQuery(api.workforce.myMembership);
  const eligible = me?.memberStatus === "active" && (me.orgRole === "company_admin" || me.orgRole === "site_manager");
  const roster = useQuery(api.workforce.siteRoster, eligible ? { siteId } : "skip");
  const sitesQ = useQuery(api.sites.list);
  const [change, setChange] = useState<SiteChangeTarget | null>(null);
  if (!eligible || roster === undefined) return null;

  const thisSite = (sitesQ ?? []).find((x) => x._id === siteId);
  const otherSites = (sitesQ ?? []).filter((x) => x._id !== siteId).map((x) => ({ id: x._id, name: x.name }));
  const open = (m: { memberId: string; name: string | null; email: string | null }, mode: SiteChangeTarget["mode"]) =>
    setChange({ memberId: m.memberId, name: m.name ?? m.email ?? "this person", mode });

  const canTouch = (role: string) => me.orgRole === "company_admin" || role === "worker" || role === "safety_officer" || role === "supervisor";

  return (
    <Card className="paper rounded-none border-border shadow-none">
      <CardHeader className="pb-2">
        <p className="kicker">Personnel</p>
        <CardTitle className="display text-lg">Site team</CardTitle>
        <CardDescription>
          People assigned here can work on this site. Workers with no site assignment keep company-wide access;
          a site manager sees only the sites they are assigned to.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {roster.length === 0 ? (
          <p className="text-sm text-muted-foreground">No company members to assign yet.</p>
        ) : (
          <ul className="space-y-2">
            {roster.map((m) => (
              <li key={m.memberId} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border p-3">
                <div className="min-w-0">
                  <p className="text-sm font-medium break-words">{m.name ?? "Unnamed"}</p>
                  <p className="break-all text-xs text-muted-foreground">
                    {m.email} · {SITE_ROLE_LABEL[m.orgRole] ?? m.orgRole}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {m.assigned && <Badge variant="secondary">Assigned</Badge>}
                  {canTouch(m.orgRole) && !m.assigned && (
                    <Button size="sm" variant="outline" onClick={() => open(m, "assign")}
                      aria-label={`Assign ${m.email ?? "member"} to this site`}>
                      Assign
                    </Button>
                  )}
                  {canTouch(m.orgRole) && m.assigned && (
                    <>
                      <Button size="sm" variant="outline" onClick={() => open(m, "move")}
                        aria-label={`Move ${m.email ?? "member"} to another site`}>
                        Move
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => open(m, "remove")}
                        aria-label={`Remove ${m.email ?? "member"} from this site`}>
                        Remove
                      </Button>
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        <SiteChangeDialog
          target={change}
          siteId={siteId}
          siteName={thisSite?.name ?? "this site"}
          otherSites={otherSites}
          isCompanyAdmin={me.orgRole === "company_admin"}
          onClose={() => setChange(null)}
        />
      </CardContent>
    </Card>
  );
}

/** Site history (migration 0038): company administrators and the site manager assigned to THIS site. */
function SiteActivity({ siteId }: { siteId: string }) {
  const me = useQuery(api.workforce.myMembership);
  const allowed = me?.memberStatus === "active" && (me.orgRole === "company_admin" || me.orgRole === "site_manager");
  if (!me || !allowed) return null;
  return (
    <Card className="paper rounded-none border-border shadow-none">
      <CardHeader className="pb-2">
        <p className="kicker">History</p>
        <CardTitle className="display text-lg">Site activity</CardTitle>
        <CardDescription>Changes to this site, its people and its safety records, newest first.</CardDescription>
      </CardHeader>
      <CardContent>
        <ActivityFeed organizationId={me.organizationId} siteId={siteId} />
      </CardContent>
    </Card>
  );
}

export function OperatorSiteDetail() {
  const { siteId } = useParams();
  const siteQ = useQuery(api.sites.get, { siteId: siteId ?? "" });

  return (
    <div className="space-y-4 p-4 md:p-6">
      <Link
        to="/operate/sites"
        className="text-sm text-muted-foreground underline-offset-4 hover:underline"
      >
        ← My sites
      </Link>

      {siteQ === undefined && (
        <PageLoading shape="detail" label="site" />
      )}
      {siteQ === null && (
        <Card className="paper rounded-none border-border shadow-none">
          <CardContent className="pt-4">
            <p className="text-sm">
              Not found or not visible to your account. Sites belong to exactly
              one operator; this one is not your company's.
            </p>
          </CardContent>
        </Card>
      )}
      {siteQ && (
        <>
          <div>
            <p className="kicker">{siteQ.code}</p>
            <h1 className="display text-2xl">{siteQ.name}</h1>
            <p className="mt-1 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <MapPin className="size-3.5" strokeWidth={1.5} />
              {siteQ.county}
              {siteQ.district ? ` · ${siteQ.district}` : ""}
              {siteQ.community ? ` · ${siteQ.community}` : ""}
              {siteQ.mineralType ? ` · ${siteQ.mineralType}` : ""}
            </p>
          </div>

          <Card className="paper rounded-none border-border shadow-none">
            <CardHeader className="pb-2">
              <p className="kicker">Registry</p>
              <CardTitle className="display text-lg">Status &amp; lifecycle</CardTitle>
              <CardDescription>
                Registry status is maintained by the oversight administrator.
              </CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2 text-sm">
              <span className="rounded border border-border bg-muted/40 px-2 py-1">
                status: {siteQ.status.replace("_", " ")}
              </span>
              <span className="rounded border border-border bg-muted/40 px-2 py-1">
                open corrective actions: {siteQ.openActions ?? 0}
              </span>
              <Link to={`/operate/sites/${siteQ._id}/action-pack`} className="rounded border border-border px-2 py-1 underline underline-offset-2">
                Printable action pack
              </Link>
            </CardContent>
          </Card>

          <div className="grid gap-3 sm:grid-cols-2">
            <Link to={`/operate/findings?siteId=${siteQ._id}`} className="block">
              <Card className="paper h-full rounded-none border-border shadow-none transition-colors hover:bg-muted/30">
                <CardContent className="flex items-center gap-3 pt-4">
                  <FileCheck2 className="size-5 text-muted-foreground" strokeWidth={1.5} />
                  <div>
                    <p className="text-sm font-medium">Findings on this site</p>
                    <p className="text-xs text-muted-foreground">What inspectors recorded</p>
                  </div>
                </CardContent>
              </Card>
            </Link>
            <Link to={`/operate/corrective-actions?siteId=${siteQ._id}`} className="block">
              <Card className="paper h-full rounded-none border-border shadow-none transition-colors hover:bg-muted/30">
                <CardContent className="flex items-center gap-3 pt-4">
                  <FileCheck2 className="size-5 text-muted-foreground" strokeWidth={1.5} />
                  <div>
                    <p className="text-sm font-medium">Corrective actions</p>
                    <p className="text-xs text-muted-foreground">Obligations &amp; responses</p>
                  </div>
                </CardContent>
              </Card>
            </Link>
          </div>

          <SiteTeam siteId={siteQ._id} />
          <SiteActivity siteId={siteQ._id} />
        </>
      )}
    </div>
  );
}

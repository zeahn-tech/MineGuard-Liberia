// ---------------------------------------------------------------------------
// COMPANY DETAIL (Ministry administrators). One company, end to end: its status,
// administrators, invitations and counts (the same card as the Companies list)
// plus a compliance snapshot (open and overdue corrective actions, open incidents — see lib/company-file.ts)
// and the sites registered for it, each linking to the existing site page.
// Worker names are not shown here — only counts; a company's workforce belongs to
// the company. Site visibility follows the administrator's own scope as always.
// ---------------------------------------------------------------------------

import { MetricDefinitions } from "@/components/MetricDefinitions";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useAuth } from "@/hooks/use-auth";
import { api } from "@/lib/backend";
import { useQuery } from "@/lib/backend-react";
import { ChevronLeft, MapPin, ShieldAlert } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { CompanyCard } from "./Companies";
import { PageLoading } from "@/components/PageLoading";
import { summariseCompanyFile } from "@/lib/company-file";

export default function CompanyDetail() {
  const { companyId } = useParams();
  const { user } = useAuth();
  const companies = useQuery(api.companies.list);
  const sites = useQuery(api.sites.list);
  const profile = useQuery(api.companyProfile.get, companyId ? { organizationId: companyId } : "skip");
  const actions = useQuery(api.inspections.listMyCorrectiveActions);
  const incidents = useQuery(api.records.listIncidents);
  const [now] = useState(() => Date.now()); // one clock reading per visit, so "overdue" does not flicker while rendering

  if (!user) return null;
  if (user.role !== "admin") {
    return (
      <div className="paper flex min-w-0 items-start gap-3 p-6">
        <ShieldAlert className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.5} />
        <p className="text-sm">Company details are limited to Ministry administrators.</p>
      </div>
    );
  }
  if (companies === undefined || sites === undefined) {
    return <PageLoading shape="detail" label="company" />;
  }
  const company = companies.find((c) => c.id === companyId);
  if (!company) {
    return (
      <div className="space-y-3">
        <Link to="/portal/companies" className="inline-flex items-center gap-1 text-sm underline underline-offset-2">
          <ChevronLeft className="size-4" /> Companies
        </Link>
        <p className="text-sm">That company was not found.</p>
      </div>
    );
  }
  const mine = sites.filter((s) => s.organizationId === company.id);
  const snapshot = actions && incidents
    ? summariseCompanyFile(new Set(mine.map((s) => s._id)), actions, incidents, now)
    : null;

  return (
    <div className="min-w-0 space-y-6">
      <Link to="/portal/companies" className="inline-flex items-center gap-1 text-sm underline underline-offset-2">
        <ChevronLeft className="size-4" /> Companies
      </Link>

      <CompanyCard company={company} showActions={false} />

      <Card className="min-w-0">
        <CardHeader><CardTitle className="text-base">Compliance snapshot</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {snapshot === null ? (
            <p className="text-sm text-muted-foreground">Loading corrective actions and incidents&hellip;</p>
          ) : (
            <>
              <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                {([
                  ["Open actions", snapshot.openActions],
                  ["Overdue", snapshot.overdueActions],
                  ["Open incidents", snapshot.openIncidents],
                  ["Incidents, last 90 days", snapshot.incidentsLast90Days],
                ] as const).map(([label, n]) => (
                  <div key={label} className="min-w-0 rounded-md border p-3">
                    <dt className="text-xs text-muted-foreground">{label}</dt>
                    <dd className={`text-2xl font-semibold tabular-nums ${label === "Overdue" && n > 0 ? "text-destructive" : ""}`}>{n}</dd>
                  </div>
                ))}
              </dl>
              <MetricDefinitions keys={["openActions"]} />
              {snapshot.attention.length > 0 ? (
                <div>
                  <p className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">Needs attention first</p>
                  <ul className="space-y-2">
                    {snapshot.attention.map((a) => {
                      const late = a.dueAt < now && a.status !== "submitted";
                      return (
                        <li key={a._id}>
                          <Link to={`/portal/sites/${a.siteId}`} className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border p-3 hover:bg-accent/50">
                            <span className="min-w-0">
                              <span className="block break-words text-sm">{a.description}</span>
                              <span className="text-xs text-muted-foreground">{a.siteName} &middot; due {new Date(a.dueAt).toLocaleDateString()}</span>
                            </span>
                            <Badge variant={late || a.status === "escalated" ? "destructive" : "outline"}>
                              {late && a.status !== "escalated" ? "overdue" : a.status.replace(/_/g, " ")}
                            </Badge>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                  <Link to="/portal/corrective-actions" className="mt-2 inline-block text-xs underline underline-offset-2">All corrective actions</Link>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">No open corrective actions for this company.</p>
              )}
            </>
          )}
        </CardContent>
      </Card>

      {profile && (profile.contactEmail || profile.contactPhone || profile.address || profile.website || profile.description) && (
        <Card className="min-w-0">
          <CardHeader><CardTitle className="text-base">Contact details</CardTitle></CardHeader>
          <CardContent>
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              {([["Email", profile.contactEmail], ["Phone", profile.contactPhone], ["Address", profile.address], ["Website", profile.website]] as const)
                .filter(([, v]) => v)
                .map(([k, v]) => (
                  <div key={k} className="min-w-0"><dt className="text-xs text-muted-foreground">{k}</dt><dd className="break-words">{v}</dd></div>
                ))}
              {profile.description && (
                <div className="min-w-0 sm:col-span-2"><dt className="text-xs text-muted-foreground">About</dt><dd className="whitespace-pre-wrap break-words">{profile.description}</dd></div>
              )}
            </dl>
          </CardContent>
        </Card>
      )}

      <Card className="min-w-0">
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-2 space-y-0">
          <CardTitle className="text-base">Sites ({mine.length})</CardTitle>
          {mine.length > 0 && (
            <Link to={`/portal/sites?company=${company.id}`} className="text-xs underline underline-offset-2">
              Open in Mining sites
            </Link>
          )}
        </CardHeader>
        <CardContent>
          {mine.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No sites registered for this company yet. Register one from{" "}
              <Link className="underline" to="/portal/sites">Mining sites</Link> and choose this company.
            </p>
          ) : (
            <ul className="space-y-2">
              {mine.map((s) => (
                <li key={s._id}>
                  <Link
                    to={`/portal/sites/${s._id}`}
                    className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border p-3 hover:bg-accent/50"
                  >
                    <span className="min-w-0">
                      <span className="block break-words text-sm font-medium">{s.name}</span>
                      <span className="flex items-center gap-1 text-xs text-muted-foreground">
                        <MapPin className="size-3" /> {s.code} · {s.county}
                        {s.openActions ? ` · ${s.openActions} open action${s.openActions === 1 ? "" : "s"}` : ""}
                      </span>
                    </span>
                    <Badge variant={s.status === "active" ? "secondary" : "outline"}>{s.status.replace(/_/g, " ")}</Badge>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

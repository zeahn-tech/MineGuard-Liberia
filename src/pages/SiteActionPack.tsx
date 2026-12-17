// ---------------------------------------------------------------------------
// SITE CORRECTIVE-ACTION PACK — one site's corrective actions as a clean, printable record. Shared by the
// Ministry portal (/portal/sites/:id/action-pack) and the company portal (/operate/sites/:id/action-pack).
// "Print / PDF" uses the browser's print dialog (same approach as the Summary Report): no server, no new data.
// It reads only the caller's own corrective-action feed and the site record they can already open, so each
// side sees exactly what its role already sees; a company member who may not work corrective actions
// gets the same honest empty list as everywhere else.
// ---------------------------------------------------------------------------
import { MetricDefinitions } from "@/components/MetricDefinitions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/EmptyState";
import { PageLoading } from "@/components/PageLoading";
import { useNow } from "@/hooks/use-now";
import { api } from "@/lib/backend";
import { useQuery } from "@/lib/backend-react";
import { buildActionPack } from "@/lib/action-pack";
import { levelChipClass, CHIP_BASE } from "@/lib/severity";
import { ArrowLeft, Printer } from "lucide-react";
import { Link, useLocation, useParams } from "react-router";

const fmt = (ms: number) => new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });

export default function SiteActionPack() {
  const { siteId = "" } = useParams();
  const operate = useLocation().pathname.startsWith("/operate");
  const base = operate ? "/operate/sites" : "/portal/sites";
  const now = useNow();
  const site = useQuery(api.sites.get, { siteId });
  const feed = useQuery(api.inspections.listMyCorrectiveActions);

  return (
    <div className={`min-w-0 space-y-4 ${operate ? "p-4 md:p-6" : ""}`}>
      <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
        <Button asChild variant="ghost" size="sm" className="-ml-2 text-muted-foreground">
          <Link to={`${base}/${siteId}`}><ArrowLeft className="size-4" /> Site</Link>
        </Button>
        <Button variant="outline" size="sm" onClick={() => window.print()} disabled={!site || !feed}>
          <Printer className="size-3.5" aria-hidden /> Print / PDF
        </Button>
      </div>

      {(site === undefined || feed === undefined) && <PageLoading shape="detail" label="action pack" />}
      {site === null && <p className="text-sm">Not found or not visible to your account.</p>}

      {site && feed && (() => {
        const pack = buildActionPack(feed, site._id, now);
        return (
          <article aria-label="Corrective-action pack" className="space-y-5 border border-border bg-card p-4 print:border-0 print:p-0 md:p-6">
            <header className="space-y-1 border-b border-border pb-4">
              <p className="kicker">Corrective-action pack &middot; {site.code}</p>
              <h1 className="display text-2xl">{site.name}</h1>
              <p className="text-sm text-muted-foreground">
                {site.operatorName} &middot; {site.county}{site.district ? ` · ${site.district}` : ""} &middot; prepared {fmt(now)}
              </p>
            </header>

            <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
              {([["Total", pack.total], ["Open", pack.open], ["Overdue", pack.overdue], ["Closed", pack.closed]] as const).map(([k, n]) => (
                <div key={k} className="rounded-md border p-3">
                  <dt className="text-xs text-muted-foreground">{k}</dt>
                  <dd className={`text-2xl font-semibold tabular-nums ${k === "Overdue" && n > 0 ? "text-destructive" : ""}`}>{n}</dd>
                </div>
              ))}
            </dl>
              <MetricDefinitions keys={["openActions"]} />

            {pack.rows.length === 0 ? (
              <EmptyState title="No corrective actions for this site" why="A corrective action appears here when an inspection finding requires one. If you expected to see some, your role may not work corrective actions, or none have been opened for this site." />
            ) : (
              <ol className="space-y-3">
                {pack.rows.map((a, i) => {
                  const late = a.dueAt < now && ["open", "in_progress", "escalated"].includes(a.status);
                  return (
                    <li key={a._id} className="break-inside-avoid space-y-1.5 rounded-md border p-3 text-sm">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <p className="min-w-0 break-words font-medium">{i + 1}. {a.findingTitle}</p>
                        <span className="flex flex-wrap gap-1.5">
                          <span className={`${CHIP_BASE} ${levelChipClass(a.findingSeverity)}`}>{a.findingSeverity}</span>
                          <Badge variant={late || a.status === "escalated" ? "destructive" : "outline"}>{late && a.status !== "escalated" ? "overdue" : a.status.replace(/_/g, " ")}</Badge>
                        </span>
                      </div>
                      <p className="break-words"><span className="text-muted-foreground">Action required: </span>{a.description}</p>
                      <p className="text-xs text-muted-foreground">
                        Due {fmt(a.dueAt)}{a.closedAt ? ` · closed ${fmt(a.closedAt)}` : ""} &middot; opened {fmt(a.createdAt)}
                      </p>
                      {a.operatorNote && <p className="break-words"><span className="text-muted-foreground">Company response: </span>{a.operatorNote}</p>}
                    </li>
                  );
                })}
              </ol>
            )}
            <p className="text-xs text-muted-foreground print:mt-6">Generated from MineGuard Liberia. Figures are as of the time prepared.</p>
          </article>
        );
      })()}
    </div>
  );
}

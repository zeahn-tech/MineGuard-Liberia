// What is connected to ONE JSA: findings (and their corrective actions), incidents and inspections that explicitly refer to it,
// and — clearly separated — inspections that merely took place at the same site on the JSA's job date. Every list is limited to
// what this person may already read; corrective actions stay in the corrective-action workflow (this only links to it).
import { useEffect, useState } from "react";
import { Link as RouterLink } from "react-router";
import type { ComponentProps } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { levelChipClass } from "@/lib/severity";
import { correctiveActionsPath, fetchRelated, incidentPath, inspectionPath, type RelatedRecords } from "@/lib/jsa-integration";

const day = (v: string | null) => (v ? new Date(v).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");
const Chip = ({ level }: { level: string }) => (level ? <span className={`mr-1 rounded border px-1.5 py-0.5 text-xs uppercase tracking-wide ${levelChipClass(level)}`}>{level}</span> : null);

export default function JsaRelatedRecords({ jsaId, company = false }: { jsaId: string; company?: boolean }) {
  // Company accounts have no Ministry routes: show plain text there.
  const Link = (p: ComponentProps<typeof RouterLink>) => (company ? <span>{p.children}</span> : <RouterLink {...p} />);
  const [state, setState] = useState<{ id: string; data: RelatedRecords | "error" } | null>(null);
  useEffect(() => {
    let live = true;
    fetchRelated(jsaId).then((d) => live && setState({ id: jsaId, data: d }), () => live && setState({ id: jsaId, data: "error" }));
    return () => { live = false; };
  }, [jsaId]);
  const d = state?.id === jsaId ? state.data : null;

  return (
    <section aria-label="Related inspections, findings and incidents" className="space-y-2">
      <h3 className="text-sm font-bold">Related records</h3>
      {d === "error" ? <p role="alert" className="text-sm text-destructive">The related records could not be loaded.</p>
        : d === null ? <div role="status" aria-label="Loading related records" className="space-y-2"><Skeleton className="h-4 w-64 max-w-full" /><Skeleton className="h-4 w-52 max-w-full" /></div>
        : (
          <div className="space-y-3 text-sm">
            {d.findings.length + d.incidents.length + d.inspections.length === 0 && (
              <p className="text-muted-foreground">No inspection finding or incident refers to this JSA. A record only appears here when someone has explicitly referenced the JSA from it.</p>
            )}
            {d.findings.length > 0 && (
              <div>
                <h4 className="font-medium">Inspection findings that refer to this JSA</h4>
                <ul className="space-y-1">
                  {d.findings.map((f) => {
                    const cas = d.correctiveActions.filter((c) => c.findingId === f.id);
                    return (
                      <li key={f.id} className="min-w-0 break-words">
                        <Chip level={f.severity} />{f.inspectionId ? <Link className="underline underline-offset-2" to={inspectionPath(f.inspectionId)}>{f.title}</Link> : f.title}
                        <span className="text-muted-foreground"> · {f.status}{f.createdAt ? ` · ${day(f.createdAt)}` : ""}</span>
                        {cas.length > 0 && (
                          <ul className="ml-4 list-disc text-muted-foreground">
                            {cas.map((c) => <li key={c.id}>Corrective action: {c.description || "no description"} · {c.status}{c.dueAt ? ` · due ${day(c.dueAt)}` : ""} {!company && <> — <Link className="underline underline-offset-2" to={correctiveActionsPath}>managed in Corrective actions</Link></>}</li>)}
                          </ul>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
            {d.incidents.length > 0 && (
              <div>
                <h4 className="font-medium">Incidents that refer to this JSA</h4>
                <ul className="space-y-1">
                  {d.incidents.map((i) => <li key={i.id}><Chip level={i.severity} /><Link className="underline underline-offset-2" to={incidentPath(i.id)}>{i.type} incident</Link><span className="text-muted-foreground"> · {i.status}{i.occurredAt ? ` · ${day(i.occurredAt)}` : ""}</span></li>)}
                </ul>
                <p className="text-xs text-muted-foreground">A reference shows that someone linked the JSA to the incident. It does not show that the JSA caused or contributed to it.</p>
              </div>
            )}
            {d.inspections.length > 0 && (
              <div>
                <h4 className="font-medium">Inspections whose findings refer to this JSA</h4>
                <ul className="space-y-1">{d.inspections.map((n) => <li key={n.id}><Link className="underline underline-offset-2" to={inspectionPath(n.id)}>Inspection of {day(n.when)}</Link><span className="text-muted-foreground"> · {n.status}</span></li>)}</ul>
              </div>
            )}
            {!company && d.contextualInspections.length > 0 && (
              <div>
                <h4 className="font-medium">Inspections at this site on the job date <span className="font-normal text-muted-foreground">(context only)</span></h4>
                <ul className="space-y-1">{d.contextualInspections.map((n) => <li key={n.id}><Link className="underline underline-offset-2" to={inspectionPath(n.id)}>Inspection of {day(n.when)}</Link><span className="text-muted-foreground"> · {n.status}</span></li>)}</ul>
                <p className="text-xs text-muted-foreground">Same site and the same day only. This does not show the JSA was in use during the inspection.</p>
              </div>
            )}
          </div>
        )}
    </section>
  );
}

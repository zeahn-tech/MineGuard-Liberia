// The accountability trail of ONE JSA for Ministry staff: who prepared, submitted, reviewed, approved or returned it, when,
// the reviewer's comment, and what changed (previous and revised values). Read from the audit log under the audit log's own
// geographic access rule (migration 0114); nothing here can alter an entry.
import { useEffect, useState } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { FIELD_LABEL, fetchReviewHistory, type ReviewChange, type ReviewEvent } from "@/lib/jsa-integration";

const EVENT_LABEL: Record<ReviewEvent["event"], string> = {
  prepared: "Prepared as a draft", submitted: "Submitted for review", returned: "Returned for changes", revised: "Reopened for changes",
  approved: "Approved by a reviewer", approved_automatically: "Approved automatically", edited: "Edited",
};
const when = (v: string) => new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";
const show = (v: unknown): string => (v === null || v === undefined || v === "" ? "empty" : Array.isArray(v) ? v.join(", ") || "none" : String(v));

function Change({ c }: { c: ReviewChange }) {
  const label = FIELD_LABEL[c.field] ?? c.field;
  if (c.field === "hazards") {
    return (
      <li>
        <span className="font-medium">{label}:</span> {show(c.before)} → {show(c.after)} listed
        {c.added.length > 0 && <> · added: {c.added.join(", ")}</>}
        {c.removed.length > 0 && <> · removed: {c.removed.join(", ")}</>}
      </li>
    );
  }
  return <li><span className="font-medium">{label}:</span> <span className="text-muted-foreground">was</span> “{show(c.before)}” <span className="text-muted-foreground">now</span> “{show(c.after)}”</li>;
}

export default function JsaReviewTrail({ jsaId }: { jsaId: string }) {
  const [state, setState] = useState<{ id: string; events: ReviewEvent[] | "error" } | null>(null);
  useEffect(() => {
    let live = true;
    fetchReviewHistory(jsaId).then((e) => live && setState({ id: jsaId, events: e }), () => live && setState({ id: jsaId, events: "error" }));
    return () => { live = false; };
  }, [jsaId]);
  const events = state?.id === jsaId ? state.events : null;
  const shown = (e: ReviewEvent) => e.changes.filter((c) => c.field !== "review_note" && c.field !== "status");

  return (
    <section aria-label="Review history" className="space-y-1">
      <h3 className="text-sm font-bold">Review history</h3>
      {events === "error" ? <p role="alert" className="text-sm text-destructive">The review history could not be loaded.</p>
        : events === null ? <div role="status" aria-label="Loading review history" className="space-y-2"><Skeleton className="h-4 w-64 max-w-full" /><Skeleton className="h-4 w-48 max-w-full" /></div>
        : events.length === 0 ? <p className="text-sm text-muted-foreground">No history is recorded.</p>
        : (
          <ol className="space-y-3 text-sm">
            {events.map((e, i) => (
              <li key={i} className="min-w-0 space-y-1 border-l-2 border-border pl-3">
                <p className="flex flex-wrap gap-x-3"><span className="font-medium">{EVENT_LABEL[e.event]}</span><span className="text-muted-foreground">{e.by}</span><span className="tabular-nums text-muted-foreground">{when(e.at)}</span></p>
                {e.note && <p className="break-words"><span className="font-medium">Reviewer comment:</span> {e.note}</p>}
                {shown(e).length > 0 && <ul className="space-y-0.5 break-words text-xs">{shown(e).map((c, j) => <Change key={j} c={c} />)}</ul>}
              </li>
            ))}
          </ol>
        )}
    </section>
  );
}

// "Job safety analyses" on an inspection, incident or finding. EXPLICIT references are the ones someone linked; on an
// inspection, JSAs at the same site on the inspection date are shown separately as CONTEXT ONLY. Whoever may already edit a
// finding or incident can add or clear its reference; the database refuses a cross-site, unsubmitted or unreadable JSA.
// Not every record has a JSA, and none is assumed to.
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { levelChipClass } from "@/lib/severity";
import { NO_JSA_REASONS } from "@/lib/jsa-declaration";
import { explainReferenceError, setNoJsaReason, fetchRecordJsas, listReferenceableJsas, setJsaReference, type JsaBrief, type RecordJsas } from "@/lib/jsa-integration";

const day = (v: string | null) => (v ? new Date(`${v}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");
const registerHref = (j: JsaBrief) => `/portal/jsa?site=${j.siteId}&q=${encodeURIComponent(j.task.slice(0, 80))}`;
const stateText = (j: JsaBrief) => (j.status === "approved" ? (j.autoApproved ? "approved automatically" : "approved") : j.status === "rejected" ? "returned for changes" : "awaiting review");

function JsaLine({ j, note }: { j: JsaBrief; note?: string }) {
  return (
    <li className="min-w-0 break-words">
      {j.topRisk && <span className={`mr-2 rounded border px-1.5 py-0.5 text-xs uppercase tracking-wide ${levelChipClass(j.topRisk)}`}>{j.topRisk}</span>}
      <Link className="underline underline-offset-2" to={registerHref(j)}>{j.task}</Link>
      <span className="text-muted-foreground"> · job date {day(j.jobDate)} · {stateText(j)}{note ? ` · ${note}` : ""}</span>
    </li>
  );
}

export default function RecordJsaLinks({ kind, id, siteId, canEdit = false, title = "Job safety analyses" }: { kind: "incident" | "finding" | "inspection"; id: string; siteId: string; canEdit?: boolean; title?: string }) {
  const [data, setData] = useState<RecordJsas | "error" | null>(null);
  const [tick, setTick] = useState(0);
  const [choices, setChoices] = useState<{ id: string; task: string; jobDate: string | null }[] | null>(null);
  const [pick, setPick] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    let live = true;
    fetchRecordJsas(kind, id).then((d) => live && setData(d), () => live && setData("error"));
    return () => { live = false; };
  }, [kind, id, tick]);

  const loadChoices = useCallback(() => {
    if (choices) return;
    listReferenceableJsas(siteId).then(setChoices, () => { setChoices([]); setMessage({ ok: false, text: "The list of JSAs could not be loaded." }); });
  }, [choices, siteId]);

  const save = async (jsaId: string | null) => {
    if (kind === "inspection") return;
    setBusy(true); setMessage(null);
    try {
      await setJsaReference(kind, id, jsaId);
      setMessage({ ok: true, text: jsaId ? "JSA reference saved." : "JSA reference removed." });
      setPick(""); setTick((t) => t + 1);
    } catch (e) { setMessage({ ok: false, text: explainReferenceError(e) }); }
    finally { setBusy(false); }
  };

  const declare = async (reason: string) => {
    setBusy(true); setMessage(null);
    try { await setNoJsaReason(id, reason); setMessage({ ok: true, text: "Reason saved." }); setTick((t) => t + 1); }
    catch (e) { setMessage({ ok: false, text: explainReferenceError(e) }); }
    finally { setBusy(false); }
  };
  const hasExplicit = data !== null && data !== "error" && data.explicit.length > 0;
  return (
    <section aria-label={title} className="min-w-0 space-y-2 border border-border p-3">
      <h3 className="text-sm font-bold">{title}</h3>
      {data === "error" ? <p role="alert" className="text-sm text-destructive">The JSA references could not be loaded.</p>
        : data === null ? <div role="status" aria-label="Loading JSA references"><Skeleton className="h-4 w-56 max-w-full" /></div>
        : (
          <div className="space-y-2 text-sm">
            {data.explicit.length > 0
              ? <ul className="space-y-1">{data.explicit.map((e) => <JsaLine key={e.jsa.id} j={e.jsa} note={kind === "inspection" ? `referenced by ${e.via.map((v) => v.title ?? v.type).join(", ")}` : undefined} />)}</ul>
              : <p className="text-muted-foreground">{kind === "inspection" ? "No finding in this inspection refers to a JSA." : "No JSA is referenced."}</p>}
            {data.unavailable > 0 && <p className="text-muted-foreground">{data.unavailable === 1 ? "One referenced JSA is" : `${data.unavailable} referenced JSAs are`} not available to you.</p>}
            {data.contextual.length > 0 && (
              <div className="space-y-1">
                <h4 className="font-medium">At this site on the inspection date <span className="font-normal text-muted-foreground">(context only)</span></h4>
                <ul className="space-y-1">{data.contextual.map((j) => <JsaLine key={j.id} j={j} />)}</ul>
                <p className="text-xs text-muted-foreground">{data.contextualRule}</p>
              </div>
            )}
          </div>
        )}
      {canEdit && kind !== "inspection" && data !== null && data !== "error" && (
        <div className="space-y-2 border-t border-border pt-2">
          <label htmlFor={`jsa-ref-${kind}-${id}`} className="block text-xs font-medium uppercase tracking-wide text-muted-foreground">{hasExplicit ? "Change the referenced JSA" : "Reference a JSA (optional)"}</label>
          <div className="flex flex-wrap gap-2">
            <select id={`jsa-ref-${kind}-${id}`} className="h-9 min-w-0 flex-1 border border-input bg-background px-2 text-sm" value={pick} onFocus={loadChoices} onChange={(e) => setPick(e.target.value)} disabled={busy}>
              <option value="">{choices !== null && choices.length === 0 ? "No submitted JSAs at this site" : "Choose a submitted JSA at this site…"}</option>
              {(choices ?? []).map((c) => <option key={c.id} value={c.id}>{c.task.slice(0, 70)} · {day(c.jobDate)}</option>)}
            </select>
            <Button type="button" size="sm" disabled={!pick || busy} onClick={() => save(pick)}>Save reference</Button>
            {hasExplicit && <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => save(null)}>Remove reference</Button>}
          </div>
          <p className="text-xs text-muted-foreground">This only records that the JSA is relevant. It does not assign cause or responsibility.</p>
        </div>
      )}
      {canEdit && kind === "incident" && data !== null && data !== "error" && (
        <select aria-label="Reason no JSA applied" className="h-9 w-full border border-input bg-background px-2 text-sm" disabled={busy}
          value={data.notApplicableReason ?? ""} onChange={(e) => e.target.value && declare(e.target.value)}>
          <option value="">No JSA applied? Choose why…</option>
          {NO_JSA_REASONS.map((r) => <option key={r.id} value={r.id}>{r.label}</option>)}
          {data.notApplicableReason === "legacy_offline_report" && <option value="legacy_offline_report">Offline report made before this question</option>}
        </select>
      )}
      {message && <p role={message.ok ? "status" : "alert"} className={`text-sm ${message.ok ? "" : "text-destructive"}`}>{message.text}</p>}
    </section>
  );
}

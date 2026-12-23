import { useEffect, useState } from "react";
import { listReferenceableJsas } from "@/lib/jsa-integration";
import { NO_JSA_REASONS } from "@/lib/jsa-declaration";

/** One choice: the JSA that applied, or why none did. Values are "jsa:<id>" or "none:<reason>". */
export function IncidentJsaDeclaration({ id, siteId, value, error, disabled, onChange }: {
  id: string; siteId: string; value: string; error?: string; disabled?: boolean; onChange: (v: string) => void;
}) {
  const [loaded, setLoaded] = useState<{ siteId: string; jsas: Awaited<ReturnType<typeof listReferenceableJsas>> }>({ siteId: "", jsas: [] });
  useEffect(() => {
    if (!siteId) return;
    let live = true;
    // offline or unavailable: the reasons can still be chosen
    listReferenceableJsas(siteId).then((jsas) => { if (live) setLoaded({ siteId, jsas }); }, () => {});
    return () => { live = false; };
  }, [siteId]);
  const jsas = loaded.siteId === siteId ? loaded.jsas : [];
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="text-sm font-medium">Job safety analysis for this work (required)</label>
      <select id={id} className="h-10 w-full border border-border bg-background px-2 text-sm" value={value} disabled={disabled}
        aria-invalid={!!error} onChange={(e) => onChange(e.target.value)}>
        <option value="">Choose one…</option>
        {jsas.length > 0 && <optgroup label="A JSA applied">{jsas.map((j) => <option key={j.id} value={`jsa:${j.id}`}>{j.jobDate ?? ""} {j.task.slice(0, 60)}</option>)}</optgroup>}
        <optgroup label="No JSA applied">{NO_JSA_REASONS.map((r) => <option key={r.id} value={`none:${r.id}`}>{r.label}</option>)}</optgroup>
      </select>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

// Ministry staff link an EXISTING corrective action at the same site to this incident. Actions are still created through findings.
import { useCallback, useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";

type Action = { id: string; description: string; status: string };

export default function IncidentActions({ incidentId, siteId }: { incidentId: string; siteId: string }) {
  const [state, setState] = useState<{ linked: Action[]; others: Action[] } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const load = useCallback(async () => {
    const [linked, all] = await Promise.all([
      supabase.rpc("mg_incident_corrective_actions", { p_incident: incidentId }),
      supabase.from("corrective_actions").select("id, description, status").eq("site_id", siteId).is("incident_id", null).limit(100),
    ]);
    if (linked.error || all.error) return; // not available on this deployment or for this account
    setState({ linked: (linked.data ?? []) as Action[], others: (all.data ?? []) as Action[] });
  }, [incidentId, siteId]);
  useEffect(() => { void Promise.resolve().then(load); }, [load]);
  const link = async (ca: string, incident: string | null) => {
    setErr(null);
    const { error } = await supabase.rpc("mg_ca_set_incident", { p_ca: ca, p_incident: incident });
    if (error) setErr("The link could not be changed.");
    await load();
  };
  if (!state) return null;
  return (
    <section aria-label="Linked corrective actions" className="space-y-2 border border-border p-3 text-sm">
      <h3 className="font-bold">Linked corrective actions</h3>
      <ul className="space-y-1">{state.linked.map((a) => (
        <li key={a.id} className="break-words">{a.description} · {a.status} <button type="button" className="underline" onClick={() => link(a.id, null)}>Unlink</button></li>))}</ul>
      <select aria-label="Link a corrective action" className="h-9 w-full border border-input bg-background px-2" value="" onChange={(e) => e.target.value && link(e.target.value, incidentId)}>
        <option value="">Link an existing corrective action…</option>
        {state.others.map((a) => <option key={a.id} value={a.id}>{a.description.slice(0, 70)} · {a.status}</option>)}
      </select>
      {err && <p role="alert" className="text-destructive">{err}</p>}
    </section>
  );
}

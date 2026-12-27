// Developer-only: preview and enrol test data (migration 0126). Nothing on this screen removes anything.
// The database decides who may call these functions; hiding the screen is not the security boundary.
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, type TestDataItem, type TestDataManifest, type TestDataStatus } from "@/lib/backend";
import { Button } from "@/components/ui/button";
import { PageLoading } from "@/components/PageLoading";
import { Input } from "@/components/ui/input";
import { toastError } from "@/lib/feedback";

const when = (iso: string) => `${new Date(iso).toLocaleString()} (${new Date(iso).toISOString().slice(0, 16).replace("T", " ")} UTC)`;

const words = (v: string) => v.replace(/_/g, " ");

export default function DeveloperTestData() {
  const [status, setStatus] = useState<TestDataStatus | null>(null);
  const [refused, setRefused] = useState(false);
  const [manifest, setManifest] = useState<TestDataManifest | null>(null);
  const [items, setItems] = useState<TestDataItem[]>([]);
  const [phrase, setPhrase] = useState("");
  const [cutoff, setCutoff] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    api.testData.status().then(
      (s) => { if (alive) { setStatus(s); setManifest(s.latest_manifest); } },
      () => { if (alive) setRefused(true); },
    );
    return () => { alive = false; };
  }, []);

  const load = async () => setStatus(await api.testData.status());

  const run = async (action: string, fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); await load(); }
    catch (e) { toastError(e, { action }); }
    finally { setBusy(false); }
  };

  if (refused) {
    return (
      <main className="mx-auto max-w-2xl space-y-3 p-4">
        <h1 className="text-xl">Not available</h1>
        <p className="text-sm text-muted-foreground">This screen needs a developer account signed in with a second factor.</p>
        <Link className="text-sm underline" to="/portal/security">Account security</Link>
      </main>
    );
  }
  if (!status) return <PageLoading />;

  const open = !status.state.sealed_at && !status.state.enrolment_closed_at;
  const expected = manifest ? `ENROL ${manifest.item_count} TEST RECORDS` : "";

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-4">
      <header className="space-y-1">
        <Link className="text-sm underline" to="/portal">Back to Command Center</Link>
        <h1 className="text-xl">Test data</h1>
        <p className="text-sm text-muted-foreground">Records which data is test data. Nothing here deletes anything.</p>
        <p className="text-sm">
          {status.state.enrolment_closed_at ? "Enrolment is permanently closed."
            : status.state.sealed_at ? `${status.enrolled} items enrolled on ${when(status.state.sealed_at)}.`
            : "Nothing is enrolled yet."}
        </p>
      </header>

      <section className="space-y-2">
        <h2>Developer accounts</h2>
        <ul className="space-y-1 text-sm">
          {status.developers.map((d) => (
            <li key={d.email} className="break-words">
              {d.email}: {d.active ? "active" : "revoked"}, {d.confirmed ? "email confirmed" : "email not confirmed"}, {d.mfa ? "second factor on" : "no second factor"}
            </li>
          ))}
        </ul>
      </section>

      {status.refusals.length > 0 && (
        <section className="space-y-2">
          <h2>Refused attempts</h2>
          <ul className="space-y-1 text-sm">
            {status.refusals.map((r) => (
              <li key={`${r.email}-${r.function_name}-${r.last_at}`} className="break-words">
                {r.email ?? "unknown account"}: {r.function_name}, {r.reason}, {r.attempts} time(s), last {when(r.last_at)}
              </li>
            ))}
          </ul>
        </section>
      )}

      {open && (
        <div className="space-y-2">
          <label className="text-sm" htmlFor="cutoff">Include records created up to (UTC). Anything later is left out.</label>
          <Input id="cutoff" type="datetime-local" value={cutoff} onChange={(e) => setCutoff(e.target.value)} />
          <Button disabled={busy || !cutoff} onClick={() => run("create the preview", async () => { setItems([]); setManifest(await api.testData.createManifest(`${cutoff}:00Z`)); })}>
            Create preview
          </Button>
        </div>
      )}

      {manifest && (
        <section className="space-y-3">
          <h2>Preview up to {when(manifest.cutoff)}</h2>
          <p className="text-sm">{manifest.item_count} items would be enrolled.</p>
          {manifest.summary.counts.some((c) => c.kind === "file" && c.class === "needs_review") && (
            <p className="text-sm">Files marked needs review are not enrolled and are outside any later cleanup.</p>
          )}
          {manifest.summary.blockers.length > 0 && (
            <ul role="alert" className="text-sm text-destructive">
              {manifest.summary.blockers.map((b) => <li key={`${b.table}-${b.parent ?? ""}`}>{b.reason}: {b.table}{b.count ? ` (${b.count})` : ""}</li>)}
            </ul>
          )}
          <div className="overflow-x-auto">
            <table className="w-full text-sm [&_td]:py-1 [&_td]:pr-3 [&_td]:align-top [&_th]:pr-3">
              <thead><tr className="text-left"><th>Type</th><th>Table or bucket</th><th>Status</th><th>Count</th></tr></thead>
              <tbody>
                {manifest.summary.counts.map((c) => (
                  <tr key={`${c.kind}-${c.item_table}-${c.class}-${c.reason ?? ""}`}>
                    <td>{c.kind}</td><td>{c.item_table}</td>
                    <td>{words(c.class)}{c.reason ? <span className="block text-muted-foreground">{words(c.reason)}</span> : null}</td><td>{c.n}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-sm text-muted-foreground">
            Never enrolled: {manifest.summary.protected_tables.join(", ")}. A later cleanup would also remove {manifest.summary.log_rows_removed_by_cascade} file
            access log rows unless they are archived first.
          </p>
          {items.length > 0 && <p className="text-sm" role="status">Showing {items.length} of {manifest.summary.item_total} items.</p>}
          {items.length < manifest.summary.item_total && <Button variant="outline" disabled={busy} onClick={() => run("load the items", async () => { setItems([...items, ...(await api.testData.items(manifest.id, items.length))]); })}>
            {items.length ? "Show more items" : "Show every item"}
          </Button>}
          <ul className="space-y-1 text-xs">
            {items.map((i) => <li key={i.seq} className="break-all">{i.kind} · {i.item_table} · {Object.values(i.record_key).join(" / ")} · {words(i.class)}{i.reason ? ` (${words(i.reason)})` : ""}</li>)}
          </ul>
          {open && (
            <div className="space-y-2">
              <label className="text-sm" htmlFor="enrol-phrase">Type {expected} to enrol. This can be done once.</label>
              <Input id="enrol-phrase" value={phrase} onChange={(e) => setPhrase(e.target.value)} autoComplete="off" />
              <Button disabled={busy || phrase !== expected} onClick={() => run("enrol the test data", async () => { await api.testData.enrol(manifest.id, phrase); setPhrase(""); })}>
                Enrol
              </Button>
            </div>
          )}
        </section>
      )}
    </main>
  );
}

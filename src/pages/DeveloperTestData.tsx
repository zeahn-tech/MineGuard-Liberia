// Developer-only: tick which records are test data (migrations 0126, 0127). Nothing on this screen removes any data.
// The database decides who may call these functions; hiding the screen is not the security boundary.
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { api, type TestDataItem, type TestDataManifest, type TestDataPlan, type TestDataStatus } from "@/lib/backend";
import { PageLoading } from "@/components/PageLoading";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "sonner";
import { toastError } from "@/lib/feedback";

const NAMES: Record<string, string> = {
  organizations: "Companies", sites: "Sites", profiles: "Accounts", community_reports: "Community reports",
  inspections: "Inspections", findings: "Findings", corrective_actions: "Corrective actions", incidents: "Incidents",
  job_safety_analyses: "Job safety analyses", jsa_photos: "JSA photos", evidence: "Evidence records",
  emergency_alerts: "Emergency alerts", emergency_contacts: "Emergency contacts", public_content: "Public content",
  notifications: "Notifications", help_requests: "Problem reports", public_feedback: "Feedback",
};
const nameOf = (table: string, kind = "row") =>
  kind === "file" ? "File" : (NAMES[table] ?? table.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()));
const FIRST = ["organizations", "sites", "profiles", "community_reports", "inspections", "job_safety_analyses", "incidents", "public_content"];

type Group = { table: string; count: number };
// files are not ticked on their own: each travels with the record that points at it
function groupsOf(m: TestDataManifest): Group[] {
  const map = new Map<string, Group>();
  for (const c of m.summary.counts.filter((x) => x.class === "include" && x.kind !== "file")) {
    map.set(c.item_table, { table: c.item_table, count: (map.get(c.item_table)?.count ?? 0) + c.n });
  }
  const rank = (g: Group) => (FIRST.includes(g.table) ? FIRST.indexOf(g.table) : 50);
  return [...map.values()].sort((a, b) => rank(a) - rank(b) || nameOf(a.table).localeCompare(nameOf(b.table)));
}

/** One collapsible group of tickable records. Remounted (via key) whenever the list or the mode changes. */
function GroupList({ manifest, group, removing, selected, onToggle }: {
  manifest: string; group: Group; removing: boolean; selected: Set<number>; onToggle: (seqs: number[], on: boolean) => void;
}) {
  const [items, setItems] = useState<TestDataItem[]>([]);
  const [all, setAll] = useState<number[] | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async (offset: number) => {
    setBusy(true);
    try {
      const page = await api.testData.list(manifest, group.table, removing, offset);
      setAll(page.seqs);
      setItems((prev) => (offset ? [...prev, ...page.items] : page.items));
    } catch (e) { toastError(e, { action: "load this group" }); }
    finally { setBusy(false); }
  };
  const ticked = all ? all.filter((s) => selected.has(s)).length : 0;
  return (
    <details className="rounded border" onToggle={(e) => { if (e.currentTarget.open && all === null && !busy) void load(0); }}>
      <summary className="cursor-pointer p-3 text-sm">
        {nameOf(group.table)}
        <span className="text-muted-foreground">{all ? ` · ${all.length}` : ""}{ticked ? ` · ${ticked} ticked` : ""}</span>
      </summary>
      <div className="space-y-2 border-t p-3">
        {all === null && (
          <div role="status" aria-label="Loading this group" className="space-y-2"><Skeleton className="h-5 w-3/4" /><Skeleton className="h-5 w-1/2" /></div>
        )}
        {all?.length === 0 && <p className="text-sm text-muted-foreground">{removing ? "Nothing from this group is on the list." : "Everything here is already on the list."}</p>}
        {!!all?.length && (
          <label className="flex items-center gap-3 py-1 text-sm">
            <input type="checkbox" className="size-5" checked={ticked === all.length} onChange={(e) => onToggle(all, e.target.checked)} />
            Select all {all.length}
          </label>
        )}
        <ul className="space-y-1">
          {items.map((i) => (
            <li key={i.seq}>
              <label className="flex items-start gap-3 py-1 text-sm">
                <input type="checkbox" className="mt-0.5 size-5 shrink-0" checked={selected.has(i.seq)} onChange={(e) => onToggle([i.seq], e.target.checked)} />
                <span className="min-w-0 break-words">{i.label}<span className="block text-xs text-muted-foreground">{i.detail}</span></span>
              </label>
            </li>
          ))}
        </ul>
        {all && items.length < all.length && <Button variant="outline" disabled={busy} onClick={() => void load(items.length)}>Show more</Button>}
      </div>
    </details>
  );
}

const when = (iso: string) => `${new Date(iso).toLocaleString()} (${new Date(iso).toISOString().slice(0, 16).replace("T", " ")} UTC)`;

export default function DeveloperTestData() {
  const [status, setStatus] = useState<TestDataStatus | null>(null);
  const [refused, setRefused] = useState(false);
  const [manifest, setManifest] = useState<TestDataManifest | null>(null);
  const [removing, setRemoving] = useState(false);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [plan, setPlan] = useState<TestDataPlan | null>(null);
  const [phrase, setPhrase] = useState("");
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const review = useRef<HTMLElement>(null);
  // the review sits below the groups: bring it into view, or pressing Review seems to do nothing on a phone
  useEffect(() => { if (plan) review.current?.scrollIntoView({ block: "start" }); }, [plan]);

  useEffect(() => {
    let alive = true;
    api.testData.status().then(
      (s) => { if (alive) setStatus(s); },
      () => { if (alive) setRefused(true); },
    );
    return () => { alive = false; };
  }, []);

  const run = async (action: string, fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); }
    catch (e) { toastError(e, { action }); }
    finally { setBusy(false); }
  };
  const clear = () => { setSelected(new Set()); setPlan(null); setPhrase(""); };
  const toggle = (seqs: number[], on: boolean) => {
    setPlan(null); setPhrase("");
    setSelected((prev) => {
      const next = new Set(prev);
      for (const s of seqs) if (on) next.add(s); else next.delete(s);
      return next;
    });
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

  const closed = !!status.state.enrolment_closed_at;
  const complete = plan && (removing || plan.extra.length === 0);
  const expected = plan ? `${removing ? "REMOVE" : "ENROL"} ${plan.count} TEST RECORDS` : "";
  const needsReview = manifest?.summary.counts.filter((c) => c.kind === "file" && c.class === "needs_review").reduce((n, c) => n + c.n, 0) ?? 0;

  return (
    <main className="mx-auto max-w-3xl space-y-6 p-4 pb-28">
      <header className="space-y-1">
        <Link className="text-sm underline" to="/portal">Back to the portal</Link>
        <h1 className="text-xl">Test data</h1>
        <p className="text-sm text-muted-foreground">Tick what is test data. Nothing here deletes anything.</p>
        <p className="text-sm">{closed ? "The list is permanently closed." : `${status.enrolled} item(s) on the list.`}</p>
      </header>

      {!closed && (
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy} onClick={() => run("load your data", async () => { clear(); setManifest(await api.testData.prepare()); setVersion((v) => v + 1); })}>
            {manifest ? "Reload my data" : "Load my data"}
          </Button>
          {manifest && (
            <Button variant="outline" disabled={busy} onClick={() => { clear(); setRemoving(!removing); setVersion((v) => v + 1); }}>
              {removing ? "Add more items" : "View or remove listed items"}
            </Button>
          )}
        </div>
      )}

      {manifest && !closed && (
        <section className="space-y-2">
          <h2>{removing ? "On the list" : "Not yet on the list"}</h2>
          {groupsOf(manifest).map((g) => (
            <GroupList key={`${version}:${g.table}`} manifest={manifest.id} group={g} removing={removing} selected={selected} onToggle={toggle} />
          ))}
          {needsReview > 0 && <p className="text-sm text-muted-foreground">{needsReview} file(s) with no clear owner cannot be ticked.</p>}
        </section>
      )}

      {plan && (
        <section ref={review} className="space-y-3 rounded border p-3" aria-live="polite">
          <h2>Review</h2>
          {plan.extra.length > 0 && (
            <>
              <p className="text-sm">
                {removing ? "These depend on your selection and will come off the list too:" : "These are attached to your selection and cannot stay without it:"}
              </p>
              <ul className="max-h-64 space-y-1 overflow-y-auto text-sm">
                {plan.extra.map((i) => <li key={i.seq} className="break-words">{nameOf(i.item_table, i.kind)}: {i.label}</li>)}
              </ul>
              {!removing && (
                <div className="flex flex-wrap gap-2">
                  <Button onClick={() => { const all = plan.all; toggle(all, true); setPlan({ count: all.length, all, extra: [] }); }}>Tick these too</Button>
                  <Button variant="outline" onClick={() => setPlan(null)}>Change my selection</Button>
                </div>
              )}
            </>
          )}
          {complete && manifest && (
            <div className="space-y-2">
              <label className="text-sm" htmlFor="phrase">{plan.count} item(s). Type {expected} to confirm.</label>
              <Input id="phrase" value={phrase} onChange={(e) => setPhrase(e.target.value)} autoComplete="off" />
              <Button disabled={busy || phrase !== expected} onClick={() => run("update the list", async () => {
                if (removing) await api.testData.unenrol(manifest.id, plan.all, phrase);
                else await api.testData.enrol(manifest.id, plan.all, phrase);
                toast.success(removing ? "Removed from the list." : "Added to the list.");
                clear(); setVersion((v) => v + 1);
                setStatus(await api.testData.status());
              })}>
                {removing ? "Remove from the list" : "Add to the list"}
              </Button>
            </div>
          )}
        </section>
      )}

      <section className="space-y-1">
        <h2>Developer accounts</h2>
        <ul className="space-y-1 text-sm">
          {status.developers.map((d) => (
            <li key={d.email} className="break-words">
              {d.email}: {d.active ? "active" : "revoked"}, {d.mfa ? "second factor on" : "no second factor"} (never on the list)
            </li>
          ))}
        </ul>
      </section>
      {status.refusals.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm">Refused attempts ({status.refusals.length})</summary>
          <ul className="space-y-1 pt-2 text-sm">
            {status.refusals.map((r) => (
              <li key={`${r.email}-${r.function_name}-${r.last_at}`} className="break-words">
                {r.email ?? "public accounts"}: {r.function_name}, {r.reason}, {r.attempts} time(s), last {when(r.last_at)}
              </li>
            ))}
          </ul>
        </details>
      )}

      {selected.size > 0 && !plan && manifest && (
        <div className="fixed inset-x-0 bottom-0 flex items-center justify-between gap-3 border-t bg-background p-3">
          <span className="text-sm">{selected.size} ticked</span>
          <span className="flex gap-2">
            <Button variant="outline" onClick={clear}>Clear</Button>
            <Button disabled={busy} onClick={() => run("review your selection", async () => { setPlan(await api.testData.plan(manifest.id, [...selected], removing)); })}>Review</Button>
          </span>
        </div>
      )}
    </main>
  );
}

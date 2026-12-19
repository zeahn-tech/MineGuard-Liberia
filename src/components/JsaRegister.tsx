// ---------------------------------------------------------------------------
// MINISTRY JSA REGISTER — the Ministry view of /portal/jsa. Every submitted JSA within the signed-in
// person's oversight scope, newest first, with company, site, county, preparer and reviewer on each
// one; filters that combine; paging that reaches the oldest record; counts for the whole filtered set.
// Read-only. The database decides what is visible (migration 0115); this screen only narrows it.
// ---------------------------------------------------------------------------
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router";
import { ChevronDown, ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { SearchInput } from "@/components/ui/search-input";
import { DatePicker } from "@/components/ui/date-picker";
import { CollapsibleNote } from "@/components/CollapsibleNote";
import { ChartCard } from "@/components/BarList";
import { KeyedColumns } from "@/components/OperatorCharts";
import { Donut } from "@/components/Donut";
import { EmptyState } from "@/components/EmptyState";
import { PageLoading } from "@/components/PageLoading";
import { useIsMobile } from "@/hooks/use-mobile";
import { PpeIcon } from "@/components/PpeIcon";
import { PPE } from "@/data/safety-reference";
import {
  EMPTY_FILTERS, REG_PAGE_SIZE, REG_RISKS, REG_STATUSES, activeFilterCount, explainRegisterError, fetchCounts, fetchFacets, fetchHistory, fetchRegister,
  filtersFromParams, filtersToParams,
  type HistoryEvent, type RegisterCounts, type RegisterCursor, type RegisterFacets, type RegisterFilters, type RegisterPage, type RegisterRow, type RegRisk, type RegStatus,
} from "@/lib/jsa-register";

const STATUS_LABEL: Record<RegStatus, string> = { submitted: "Awaiting review", approved: "Approved", rejected: "Returned for changes" };
const RISK_LABEL: Record<RegRisk, string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low" };
const RISK_TONE: Record<RegRisk, string> = {
  critical: "border-red-700 text-red-800 dark:border-red-400 dark:text-red-300",
  high: "border-orange-700 text-orange-800 dark:border-orange-400 dark:text-orange-300",
  medium: "border-amber-700 text-amber-800 dark:border-amber-400 dark:text-amber-300",
  low: "border-teal-700 text-teal-800 dark:border-teal-400 dark:text-teal-300",
};
const EVENT_LABEL: Record<HistoryEvent["event"], string> = {
  prepared: "Prepared as a draft", submitted: "Submitted for review", returned: "Returned for changes", revised: "Reopened for changes",
  approved: "Approved by another person", approved_automatically: "Approved automatically", edited: "Edited",
};
const SELECT = "h-9 w-full border border-input bg-background px-2 text-sm disabled:opacity-60";
const chip = (on: boolean) =>
  `inline-flex min-h-9 items-center gap-1.5 border px-3 py-1 text-sm ${on ? "border-primary bg-primary/10 font-medium text-foreground" : "border-border text-muted-foreground hover:text-foreground"}`;

const fmtDay = (v: string | null) => (v ? new Date(v.length === 10 ? `${v}T00:00:00Z` : v).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "—");
const fmtTime = (v: string | null) => (v ? new Date(v).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC" : "—");

function Meta({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm">{children}</dd>
    </div>
  );
}

/** Open on larger screens; closed on a phone so the records are not pushed far down. The person's own choice wins. */
function Section({ summary, hint, label, className, children }: { summary: string; hint?: string; label: string; className: string; children: React.ReactNode }) {
  const mobile = useIsMobile();
  const [chosen, setChosen] = useState<boolean | null>(null);
  return (
    <details open={chosen ?? !mobile} onToggle={(e) => setChosen((e.currentTarget as HTMLDetailsElement).open)} aria-label={label} className={className}>
      <summary className="cursor-pointer select-none py-1 text-sm font-medium">{summary}{hint ? <span className="ml-2 font-normal text-muted-foreground">{hint}</span> : null}</summary>
      <div className="mt-3 space-y-3">{children}</div>
    </details>
  );
}

function JsaCard({ row, open, onToggle }: { row: RegisterRow; open: boolean; onToggle: () => void }) {
  const [history, setHistory] = useState<HistoryEvent[] | null>(null);
  const [historyErr, setHistoryErr] = useState(false);
  useEffect(() => {
    if (!open || history || historyErr) return;
    let live = true;
    fetchHistory(row.id).then((h) => live && setHistory(h), () => live && setHistoryErr(true));
    return () => { live = false; };
  }, [open, history, historyErr, row.id]);

  const place = [row.site?.county, row.site?.district].filter(Boolean).join(" · ");
  const route = row.status !== "approved" ? null : row.autoApproved ? "Approved automatically (prepared by a company administrator or site lead)" : "Reviewed by another person";
  return (
    <li className="space-y-3 border border-border p-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded border border-border px-2.5 py-1 text-xs font-medium uppercase tracking-wide">{STATUS_LABEL[row.status]}</span>
        {row.topRisk && <span className={`rounded border px-2.5 py-1 text-xs font-medium uppercase tracking-wide ${RISK_TONE[row.topRisk]}`}>{RISK_LABEL[row.topRisk]} risk</span>}
        {row.autoApproved && <span className="rounded border border-border px-2.5 py-1 text-xs uppercase tracking-wide text-muted-foreground">Auto-approved</span>}
        {row.aiAssisted && <span className="rounded-full border border-primary/40 px-2.5 py-1 text-xs font-medium uppercase tracking-wide text-primary">AI-assisted</span>}
      </div>
      <p className="text-lg font-semibold leading-snug break-words">{row.task}</p>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
        <Meta label="Company">{row.company?.name ?? <span className="text-muted-foreground">Company not recorded</span>}</Meta>
        <Meta label="Site">{row.site ? `${row.site.name}${row.site.code ? ` (${row.site.code})` : ""}` : <span className="text-muted-foreground">Site no longer available</span>}</Meta>
        <Meta label="County">{place || <span className="text-muted-foreground">Not recorded</span>}</Meta>
        <Meta label="Job date">{fmtDay(row.jobDate)}</Meta>
        <Meta label="Prepared by">{row.preparedByName ?? <span className="text-muted-foreground">Former or unnamed staff member</span>}</Meta>
        <Meta label="Submitted">{fmtTime(row.submittedAt)}</Meta>
      </dl>
      <Button variant="outline" size="sm" aria-expanded={open} aria-controls={`jsa-detail-${row.id}`} onClick={onToggle}>
        {open ? "Hide details" : "Show details"} <ChevronDown className={`size-4 transition-transform ${open ? "rotate-180" : ""}`} aria-hidden />
      </Button>
      {open && (
        <div id={`jsa-detail-${row.id}`} className="space-y-4 border-t border-border pt-3">
          <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2 lg:grid-cols-3">
            <Meta label="Work area">{row.area ?? "Not recorded"}</Meta>
            <Meta label="Review status">{STATUS_LABEL[row.status]}</Meta>
            <Meta label="Approval route">{route ?? "—"}</Meta>
            <Meta label="Reviewed by">{row.status === "submitted" ? "Not yet reviewed" : row.autoApproved ? "Not applicable (automatic)" : (row.reviewedByName ?? "Former or unnamed staff member")}</Meta>
            <Meta label="Reviewed">{fmtTime(row.reviewedAt)}</Meta>
            <Meta label="Version">{row.revision}</Meta>
          </dl>
          <section aria-label="Hazards and controls" className="space-y-2">
            <h3 className="text-sm font-bold">Hazards, consequences and controls</h3>
            {row.hazards.length === 0 ? <p className="text-sm text-muted-foreground">No hazards were recorded.</p> : (
              <ul className="space-y-2">
                {row.hazards.map((h, i) => (
                  <li key={i} className="space-y-0.5 border-l-2 border-border pl-3 text-sm">
                    <p><span className="font-medium">{h.hazard || "Unnamed hazard"}</span>{" "}
                      <span className={`rounded border px-1.5 py-0.5 text-xs uppercase ${RISK_TONE[h.risk_level]}`}>{RISK_LABEL[h.risk_level]}</span>
                      {h.source === "ai_suggested" && <span className="text-primary"> · AI-suggested</span>}</p>
                    {h.consequence && <p className="text-muted-foreground"><strong className="font-medium text-foreground">Consequence:</strong> {h.consequence}</p>}
                    <p className="text-muted-foreground"><strong className="font-medium text-foreground">Control:</strong> {h.control || "None recorded"}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>
          {row.ppe.length > 0 && (
            <section aria-label="Protective equipment" className="space-y-2">
              <h3 className="text-sm font-bold">PPE required</h3>
              <ul className="flex flex-wrap gap-2">
                {row.ppe.map((id) => {
                  const item = PPE.find((p) => p.id === id);
                  return (
                    <li key={id} className="flex items-center gap-2 rounded border border-border px-2.5 py-1.5 text-sm text-muted-foreground">
                      {item ? <span className="flex size-6 shrink-0 items-center justify-center text-lg leading-none"><PpeIcon ppe={item} className="size-6" /></span> : null}
                      <span>{item?.name ?? id}</span>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
          {row.reviewNote && <p className="text-sm"><span className="font-medium">Reviewer comment:</span> {row.reviewNote}</p>}
          <section aria-label="History" className="space-y-1">
            <h3 className="text-sm font-bold">History</h3>
            {historyErr ? <p role="alert" className="text-sm text-destructive">The history could not be loaded.</p>
              : !history ? <div role="status" aria-label="Loading history" className="space-y-2"><Skeleton className="h-4 w-64 max-w-full" /><Skeleton className="h-4 w-48 max-w-full" /></div>
              : history.length === 0 ? <p className="text-sm text-muted-foreground">No history is recorded.</p>
              : (
                <ol className="space-y-1 text-sm">
                  {history.map((e, i) => (
                    <li key={i} className="flex flex-wrap gap-x-3"><span className="text-muted-foreground tabular-nums">{fmtTime(e.at)}</span><span>{EVENT_LABEL[e.event]}{e.note ? ` — “${e.note}”` : ""}</span></li>
                  ))}
                </ol>
              )}
          </section>
        </div>
      )}
    </li>
  );
}

export default function JsaRegister() {
  const [params, setParams] = useSearchParams();
  // Normalised: anything the page does not understand never reaches the database.
  const filterKey = useMemo(() => filtersToParams(filtersFromParams(params)).toString(), [params]);
  const filters = useMemo(() => filtersFromParams(new URLSearchParams(filterKey)), [filterKey]);

  const [facets, setFacets] = useState<RegisterFacets | null>(null);
  const [facetsFailed, setFacetsFailed] = useState(false);
  const [paging, setPaging] = useState<{ key: string; stack: (RegisterCursor | null)[] }>({ key: filterKey, stack: [null] });
  const stack = paging.key === filterKey ? paging.stack : [null];
  const cursor = stack[stack.length - 1];
  const cursorKey = cursor ? `${cursor.ts}|${cursor.id}` : "";
  const [page, setPage] = useState<RegisterPage | null>(null);
  const [done, setDone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  // Counts belong to the filters, not to the page, so they are asked for only when the filters change.
  const [counts, setCounts] = useState<{ key: string; value: RegisterCounts | null; failed: boolean } | null>(null);
  const requestKey = `${filterKey}#${cursorKey}#${reload}`;
  const loading = done !== requestKey; // the answer on screen is not yet for this question
  const [openId, setOpenId] = useState<string | null>(null);
  // Text being typed; null means "show what is in the address".
  const [typed, setTyped] = useState<string | null>(null);
  const draftQ = typed ?? filters.q;
  const topRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    fetchFacets().then((f) => live && setFacets(f), () => live && setFacetsFailed(true));
    return () => { live = false; };
  }, []);

  useEffect(() => {
    let live = true;
    fetchRegister(filters, cursor).then(
      (p) => { if (live) { setPage(p); setError(null); setDone(requestKey); } },
      (e) => { if (live) { setError(explainRegisterError(e)); setDone(requestKey); } },
    );
    return () => { live = false; };
    // cursorKey stands for the cursor object
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [filters, cursorKey, reload]);

  useEffect(() => {
    let live = true;
    fetchCounts(filters).then(
      (value) => live && setCounts({ key: filterKey, value, failed: false }),
      () => live && setCounts({ key: filterKey, value: null, failed: true }),
    );
    return () => { live = false; };
  }, [filters, filterKey, reload]);

  const setFilters = useCallback((next: RegisterFilters) => {
    setOpenId(null);
    setParams(filtersToParams(next), { replace: true });
  }, [setParams]);
  const change = (patch: Partial<RegisterFilters>) => setFilters({ ...filters, ...patch });

  // The search box updates the address a moment after typing stops.
  useEffect(() => {
    if (typed === null) return;
    const t = setTimeout(() => { setFilters({ ...filters, q: typed.trim().slice(0, 80) }); setTyped(null); }, 350);
    return () => clearTimeout(t);
  }, [typed, filters, setFilters]);

  const sites = useMemo(
    () => (facets?.sites ?? []).filter((s) => (!filters.company || s.companyId === filters.company) && (!filters.county || s.county === filters.county) && (!filters.district || s.district === filters.district)),
    [facets, filters.company, filters.county, filters.district],
  );
  const districts = useMemo(() => (facets?.districts ?? []).filter((d) => !filters.county || d.county === filters.county), [facets, filters.county]);
  const toggle = <T extends string>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const go = (stackNext: (RegisterCursor | null)[]) => { setPaging({ key: filterKey, stack: stackNext }); setOpenId(null); topRef.current?.scrollIntoView?.({ block: "start" }); };

  if (!page && loading) return <PageLoading shape="list" label="job safety analyses" />;
  if (!page && error) {
    return (
      <div className="mx-auto max-w-3xl space-y-3 p-4">
        <p role="alert" className="text-sm text-destructive">{error}</p>
        <Button size="sm" variant="outline" onClick={() => setReload((n) => n + 1)}>Try again</Button>
      </div>
    );
  }
  const c = counts && counts.key === filterKey ? counts : null; // counts for the filters on screen, once they arrive
  const total = c?.value?.total ?? null;
  const index = stack.length - 1;
  const first = (page?.rows.length ?? 0) === 0 ? 0 : index * REG_PAGE_SIZE + 1;
  const last = index * REG_PAGE_SIZE + (page?.rows.length ?? 0);
  const n = (v: number | undefined) => (c?.value ? (v ?? 0).toLocaleString() : "…");
  const filtered = activeFilterCount(filters) > 0;
  const statusRows = REG_STATUSES.map((k) => ({ key: k, label: STATUS_LABEL[k], value: c?.value?.byStatus[k] ?? 0 }));
  const riskRows = REG_RISKS.map((k) => ({ key: k, label: RISK_LABEL[k], value: c?.value?.byRisk[k] ?? 0 }));
  const reviewed = c?.value?.byRoute.reviewed ?? 0;
  const auto = c?.value?.byRoute.automatic ?? 0;

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4" ref={topRef}>
      <header className="space-y-1">
        <h1 className="text-xl font-semibold">Job Safety Analysis register</h1>
        <p className="text-sm text-muted-foreground">Every JSA submitted by mining companies within your oversight scope, newest first. Drafts are not shown.</p>
        <CollapsibleNote summary="About this register">
          <p>You see the JSAs for the companies and places you are authorised to oversee; the database applies that limit to every figure and filter here. Filters only narrow the list. Counts cover everything that matches your filters, not just this page.</p>
          <p>Ministry staff view JSAs here; they are prepared and approved by the company. Approval records that the analysis was reviewed. It does not authorise the task by itself.</p>
        </CollapsibleNote>
      </header>

      <Section label="Job safety analysis charts" summary="Charts" hint={total === null ? undefined : `${total.toLocaleString()} JSAs`} className="min-w-0 md:border-0">
        <div className="grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2">
        <ChartCard title="JSAs by review state" note={total === null ? (c?.failed ? "Counts could not be loaded." : "Counting…") : `${total.toLocaleString()} match${total === 1 ? "es" : ""} your filters.`}>
          <KeyedColumns rows={statusRows} colors={{ submitted: "navy", approved: "green", rejected: "red" }} title="Job safety analyses by review state" height={180} />
        </ChartCard>
        <ChartCard title="Highest hazard risk per JSA" note="Each JSA is counted once, at its highest-rated hazard.">
          <KeyedColumns rows={riskRows} colors={{ critical: "red", high: "orange", medium: "amber", low: "teal" }} title="JSAs by highest hazard risk" height={180} />
        </ChartCard>
        {reviewed + auto > 0 && (
          <ChartCard title="How approved JSAs were approved" note="Automatic approval applies to JSAs prepared by a company administrator, site manager or safety officer.">
            <Donut ariaLabel="Approved JSAs by approval route" centerSub="approved" slices={[
              { key: "reviewed", label: "Reviewed by another person", value: reviewed, color: "navy" },
              { key: "auto", label: "Approved automatically", value: auto, color: "teal" },
            ]} />
          </ChartCard>
        )}
        </div>
      </Section>

      <Section label="Filters" summary="Filters" hint={filtered ? `${activeFilterCount(filters)} applied` : "none applied"} className="min-w-0 border border-border p-4">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1">
            <Label htmlFor="reg-company">Mining company</Label>
            <select id="reg-company" className={SELECT} value={filters.company} disabled={!facets}
              onChange={(e) => { const company = e.target.value; const keep = sites.find((s) => s.id === filters.site); change({ company, site: keep && (!company || keep.companyId === company) ? filters.site : "" }); }}>
              <option value="">All companies</option>
              {facets?.companies.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="reg-site">Site</Label>
            <select id="reg-site" className={SELECT} value={filters.site} disabled={!facets} onChange={(e) => change({ site: e.target.value })}>
              <option value="">All sites</option>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}{s.code ? ` (${s.code})` : ""}</option>)}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="reg-county">County</Label>
            <select id="reg-county" className={SELECT} value={filters.county} disabled={!facets} onChange={(e) => change({ county: e.target.value, district: "", site: "" })}>
              <option value="">All counties</option>
              {facets?.counties.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="reg-district">District</Label>
            <select id="reg-district" className={SELECT} value={filters.district} disabled={!facets || districts.length === 0} onChange={(e) => change({ district: e.target.value, site: "" })}>
              <option value="">{districts.length === 0 ? "No districts recorded" : "All districts"}</option>
              {districts.map((d) => <option key={`${d.county}|${d.district}`} value={d.district}>{d.district}</option>)}
            </select>
          </div>
        </div>
        {facetsFailed && <p role="alert" className="text-sm text-destructive">The company, site and place menus could not be loaded. Search and the other filters still work.</p>}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="reg-q">Search</Label>
            <SearchInput id="reg-q" value={draftQ} onValueChange={setTyped} maxLength={80} placeholder="Task, area, site or company" aria-label="Search JSAs by task, area, site or company" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="reg-from">Submitted from</Label>
            <DatePicker id="reg-from" value={filters.from} onChange={(from) => change({ from, ...(filters.to && from > filters.to ? { to: "" } : {}) })} max={filters.to || undefined} clearable yearDropdown placeholder="Any date" className="sm:w-full" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="reg-to">Submitted to</Label>
            <DatePicker id="reg-to" value={filters.to} onChange={(to) => change({ to })} min={filters.from || undefined} clearable yearDropdown placeholder="Any date" className="sm:w-full" />
          </div>
        </div>
        <div className="space-y-2">
          <div role="group" aria-label="Review state" className="flex flex-wrap items-center gap-2">
            <span className="w-24 text-xs uppercase tracking-wide text-muted-foreground">State</span>
            {REG_STATUSES.map((s) => (
              <button key={s} type="button" aria-pressed={filters.status.includes(s)} className={chip(filters.status.includes(s))} onClick={() => change({ status: toggle(filters.status, s) })}>
                {STATUS_LABEL[s]} <span className="tabular-nums text-muted-foreground">{n(c?.value?.byStatus[s])}</span>
              </button>
            ))}
          </div>
          <div role="group" aria-label="Highest hazard risk" className="flex flex-wrap items-center gap-2">
            <span className="w-24 text-xs uppercase tracking-wide text-muted-foreground">Risk</span>
            {REG_RISKS.map((r) => (
              <button key={r} type="button" aria-pressed={filters.risk.includes(r)} className={chip(filters.risk.includes(r))} onClick={() => change({ risk: toggle(filters.risk, r) })}>
                {RISK_LABEL[r]} <span className="tabular-nums text-muted-foreground">{n(c?.value?.byRisk[r])}</span>
              </button>
            ))}
          </div>
          <div role="group" aria-label="Approval route" className="flex flex-wrap items-center gap-2">
            <span className="w-24 text-xs uppercase tracking-wide text-muted-foreground">Approval</span>
            <button type="button" aria-pressed={filters.route === "reviewed"} className={chip(filters.route === "reviewed")} onClick={() => change({ route: filters.route === "reviewed" ? "" : "reviewed" })}>Reviewed by another person <span className="tabular-nums text-muted-foreground">{n(c?.value?.byRoute.reviewed)}</span></button>
            <button type="button" aria-pressed={filters.route === "automatic"} className={chip(filters.route === "automatic")} onClick={() => change({ route: filters.route === "automatic" ? "" : "automatic" })}>Approved automatically <span className="tabular-nums text-muted-foreground">{n(c?.value?.byRoute.automatic)}</span></button>
          </div>
        </div>
        {filtered && <Button size="sm" variant="outline" onClick={() => { setTyped(null); setFilters(EMPTY_FILTERS); }}>Clear all filters</Button>}
      </Section>

      <p role="status" aria-live="polite" className="flex items-center gap-2 text-sm text-muted-foreground">
        {loading && <Loader2 className="size-4 animate-spin" aria-hidden />}
        {loading ? "Updating…" : (page?.rows.length ?? 0) === 0 ? "No JSAs" : `Showing ${first.toLocaleString()}–${last.toLocaleString()}${total === null ? "" : ` of ${total.toLocaleString()} JSA${total === 1 ? "" : "s"}`}`}
      </p>
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-3 border border-destructive/50 p-3 text-sm text-destructive">
          {error}<Button size="sm" variant="outline" onClick={() => setReload((n) => n + 1)}>Try again</Button>
        </div>
      )}
      {page && page.rows.length === 0 && !loading && !error ? (
        filtered
          ? <EmptyState title="No JSAs match these filters" why="Nothing in your oversight scope matches. Remove a filter to widen the list." action={{ label: "Clear all filters", onClick: () => { setTyped(null); setFilters(EMPTY_FILTERS); } }} />
          : <EmptyState title="No JSAs have been submitted yet" why="Submitted JSAs from companies in your oversight scope will be listed here." />
      ) : (
        <ul aria-busy={loading} className={`space-y-3 transition-opacity ${loading ? "opacity-60" : ""}`}>
          {page?.rows.map((r) => <JsaCard key={r.id} row={r} open={openId === r.id} onToggle={() => setOpenId(openId === r.id ? null : r.id)} />)}
        </ul>
      )}

      {page && (index > 0 || page.hasMore) && (
        <nav aria-label="Pages" className="flex items-center justify-between gap-2">
          <Button variant="outline" size="sm" disabled={index === 0 || loading} onClick={() => go(stack.slice(0, -1))}><ChevronLeft className="size-4" aria-hidden /> Newer</Button>
          <span className="text-sm text-muted-foreground">Page {index + 1}</span>
          <Button variant="outline" size="sm" disabled={!page.hasMore || !page.nextCursor || loading} onClick={() => page.nextCursor && go([...stack, page.nextCursor])}>Older <ChevronRight className="size-4" aria-hidden /></Button>
        </nav>
      )}
    </div>
  );
}

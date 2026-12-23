/* eslint-disable @typescript-eslint/no-explicit-any */
// Phase 3 screens as a person sees them: the JSA references on an incident / finding / inspection, the related records and
// review trail of a JSA, and the risk monitor. Real React over happy-dom; the database is a scripted RPC so each test can check
// exactly what is asked and how the screen behaves when the answer is empty, slow, long or refused.
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";

type Call = { name: string; args: any };
let calls: Call[] = [];
let rpcHandler: (name: string, args: any) => Promise<{ data: any; error: any }> = async () => ({ data: null, error: null });
let tableCalls: { table: string; op: string; payload?: any; filters: [string, any][] }[] = [];
let updateResult: { data: any; error: any } = { data: [{ id: "x" }], error: null };
let listResult: { data: any; error: any } = { data: [], error: null };

const chain = (table: string, op: string, payload?: any) => {
  const rec = { table, op, payload, filters: [] as [string, any][] }; tableCalls.push(rec);
  const c: any = {
    eq: (k: string, v: any) => { rec.filters.push([k, v]); return c; }, neq: (k: string, v: any) => { rec.filters.push([`!${k}`, v]); return c; },
    order: () => c, limit: () => c, select: () => c,
    then: (res: any, rej: any) => Promise.resolve(op === "update" ? updateResult : listResult).then(res, rej),
  };
  return c;
};
// bun's module mocks are process-wide: keep every other export of the real module (other test files need them) and replace only `supabase`.
const realSupabaseModule = await import("../src/lib/supabase");
mock.module("../src/lib/supabase", () => ({
  ...realSupabaseModule,
  supabase: {
    auth: { getSession: async () => ({ data: { session: null } }) },
    rpc: (name: string, args: any) => { calls.push({ name, args }); return rpcHandler(name, args); },
    from: (table: string) => ({ select: () => chain(table, "select"), update: (payload: any) => chain(table, "update", payload) }),
  },
}));

let RecordJsaLinks: typeof import("../src/components/jsa/RecordJsaLinks").default;
let JsaRelatedRecords: typeof import("../src/components/jsa/JsaRelatedRecords").default;
let JsaReviewTrail: typeof import("../src/components/jsa/JsaReviewTrail").default;
let JsaRiskMonitor: typeof import("../src/components/jsa/JsaRiskMonitor").default;
let EMPTY_FILTERS: typeof import("../src/lib/jsa-register").EMPTY_FILTERS;
let MemoryRouter: typeof import("react-router").MemoryRouter;
let root: Root; let host: HTMLElement;

beforeAll(async () => {
  GlobalRegistrator.register();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = await import("react-dom/client");
  RecordJsaLinks = (await import("../src/components/jsa/RecordJsaLinks")).default;
  JsaRelatedRecords = (await import("../src/components/jsa/JsaRelatedRecords")).default;
  JsaReviewTrail = (await import("../src/components/jsa/JsaReviewTrail")).default;
  JsaRiskMonitor = (await import("../src/components/jsa/JsaRiskMonitor")).default;
  EMPTY_FILTERS = (await import("../src/lib/jsa-register")).EMPTY_FILTERS;
  MemoryRouter = (await import("react-router")).MemoryRouter;
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
});
afterAll(async () => { await act(async () => root.unmount()); await GlobalRegistrator.unregister(); delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT; });
beforeEach(() => { calls = []; tableCalls = []; updateResult = { data: [{ id: "x" }], error: null }; listResult = { data: [], error: null }; rpcHandler = async () => ({ data: null, error: null }); });

let seq = 0;
const wait = (ms = 25) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function render(el: any) { await act(async () => { root.render(createElement(MemoryRouter, { key: ++seq }, el)); }); await wait(); }
const btn = (t: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(t)) as HTMLButtonElement | undefined;
const click = async (el?: Element) => { if (!el) throw new Error("control not found"); await act(async () => { (el as HTMLElement).click(); }); await wait(); };
async function choose(id: string, value: string) {
  const el = host.querySelector(`#${id}`) as HTMLSelectElement;
  await act(async () => { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value); el.dispatchEvent(new Event("change", { bubbles: true })); });
}
const text = () => host.textContent ?? "";

const JSA = { id: "jsa-1", task: "Charge holes on bench four", job_date: "2026-11-10", status: "approved", auto_approved: false, top_risk: "high", site_id: "site-1" };

describe("JSA references on an incident / finding", () => {
  test("no JSA is the normal case, and is said plainly", async () => {
    rpcHandler = async () => ({ data: { explicit: [], contextual: [], unavailable: 0 }, error: null });
    await render(createElement(RecordJsaLinks, { kind: "incident", id: "inc-1", siteId: "site-1" }));
    expect(text()).toContain("No JSA is referenced.");
    expect(calls[0]).toEqual({ name: "mg_record_jsas", args: { p_kind: "incident", p_id: "inc-1" } });
  });
  test("a referenced JSA shows task, risk, job date and state, and opens the register on that site", async () => {
    rpcHandler = async () => ({ data: { explicit: [{ jsa: JSA, via: [] }], contextual: [], unavailable: 0 }, error: null });
    await render(createElement(RecordJsaLinks, { kind: "incident", id: "inc-1", siteId: "site-1" }));
    expect(text()).toContain("Charge holes on bench four"); expect(text()).toContain("high"); expect(text()).toContain("10 Nov 2026"); expect(text()).toContain("approved");
    expect(host.querySelector("a")!.getAttribute("href")).toBe("/portal/jsa?site=site-1&q=Charge%20holes%20on%20bench%20four");
  });
  test("a JSA the viewer cannot read is counted but never named", async () => {
    rpcHandler = async () => ({ data: { explicit: [], contextual: [], unavailable: 1 }, error: null });
    await render(createElement(RecordJsaLinks, { kind: "finding", id: "f-1", siteId: "site-1" }));
    expect(text()).toContain("One referenced JSA is not available to you.");
  });
  test("without edit rights there is no way to change the reference", async () => {
    rpcHandler = async () => ({ data: { explicit: [], contextual: [], unavailable: 0 }, error: null });
    await render(createElement(RecordJsaLinks, { kind: "incident", id: "inc-1", siteId: "site-1" }));
    expect(host.querySelector("select")).toBeNull(); expect(btn("Save reference")).toBeUndefined();
  });
  test("choosing a submitted JSA at the site saves it, then shows it; the choices exclude drafts", async () => {
    let linked = false;
    rpcHandler = async () => ({ data: { explicit: linked ? [{ jsa: JSA, via: [] }] : [], contextual: [], unavailable: 0 }, error: null });
    listResult = { data: [{ id: "jsa-1", task_description: "Charge holes on bench four", job_date: "2026-11-10", status: "approved" }], error: null };
    await render(createElement(RecordJsaLinks, { kind: "incident", id: "inc-1", siteId: "site-1", canEdit: true }));
    await act(async () => { (host.querySelector("select") as HTMLElement).dispatchEvent(new Event("focusin", { bubbles: true })); (host.querySelector("select") as any).focus?.(); }); await wait();
    const q = tableCalls.find((c) => c.table === "job_safety_analyses");
    expect(q?.filters).toContainEqual(["site_id", "site-1"]); expect(q?.filters).toContainEqual(["!status", "draft"]);
    expect(btn("Save reference")!.disabled).toBe(true);
    await choose("jsa-ref-incident-inc-1", "jsa-1");
    linked = true;
    await click(btn("Save reference"));
    const u = tableCalls.find((c) => c.op === "update")!;
    expect(u.table).toBe("incidents"); expect(u.payload).toEqual({ jsa_id: "jsa-1" }); expect(u.filters).toContainEqual(["id", "inc-1"]);
    expect(text()).toContain("JSA reference saved."); expect(text()).toContain("Charge holes on bench four");
    expect(text()).toContain("does not assign cause or responsibility");
  });
  test("the database's refusals are explained, and nothing is shown as saved", async () => {
    rpcHandler = async () => ({ data: { explicit: [], contextual: [], unavailable: 0 }, error: null });
    listResult = { data: [{ id: "jsa-9", task_description: "Other site job", job_date: "2026-11-01", status: "approved" }], error: null };
    await render(createElement(RecordJsaLinks, { kind: "finding", id: "f-1", siteId: "site-1", canEdit: true }));
    await act(async () => { (host.querySelector("select") as any).focus?.(); (host.querySelector("select") as HTMLElement).dispatchEvent(new Event("focusin", { bubbles: true })); }); await wait();
    await choose("jsa-ref-finding-f-1", "jsa-9");
    updateResult = { data: null, error: { message: "INVALID: a JSA can only be referenced from a record at the same site" } };
    await click(btn("Save reference"));
    expect(host.querySelector("[role='alert']")!.textContent).toContain("only be referenced from a record at the same site");
    expect(text()).not.toContain("JSA reference saved.");
    updateResult = { data: [], error: null };                                     // zero rows updated: not permitted to edit this record
    await click(btn("Save reference"));
    expect(host.querySelector("[role='alert']")!.textContent).toContain("not permitted to change this record");
  });
  test("a reference can be removed", async () => {
    rpcHandler = async () => ({ data: { explicit: [{ jsa: JSA, via: [] }], contextual: [], unavailable: 0 }, error: null });
    await render(createElement(RecordJsaLinks, { kind: "incident", id: "inc-1", siteId: "site-1", canEdit: true }));
    await click(btn("Remove reference"));
    const u = tableCalls.find((c) => c.op === "update")!;
    expect(u.payload).toEqual({ jsa_id: null });
    expect(text()).toContain("JSA reference removed.");
  });
  test("a load failure says so", async () => {
    rpcHandler = async () => ({ data: null, error: { message: "boom" } });
    await render(createElement(RecordJsaLinks, { kind: "incident", id: "inc-1", siteId: "site-1" }));
    expect(host.querySelector("[role='alert']")!.textContent).toContain("could not be loaded");
  });
});

describe("JSAs on an inspection", () => {
  test("explicit references (named by the finding) and same-day context are shown apart, and context is labelled as such", async () => {
    rpcHandler = async () => ({ data: { explicit: [{ jsa: JSA, via: [{ type: "finding", id: "f1", title: "Loose rock on bench" }] }], contextual: [{ ...JSA, id: "jsa-2", task: "Haul road maintenance" }], unavailable: 0, contextual_rule: "Same site and the JSA job date is the inspection date. This does not show the JSA was in use during the inspection." }, error: null });
    await render(createElement(RecordJsaLinks, { kind: "inspection", id: "n-1", siteId: "site-1", canEdit: true }));
    const t = text();
    expect(t).toContain("referenced by Loose rock on bench");
    expect(t).toContain("At this site on the inspection date"); expect(t).toContain("(context only)"); expect(t).toContain("Haul road maintenance");
    expect(t).toContain("does not show the JSA was in use during the inspection");
    expect(host.querySelector("select")).toBeNull();                                // an inspection has no reference of its own to edit
  });
  test("an inspection with no references says so without implying a JSA is missing", async () => {
    rpcHandler = async () => ({ data: { explicit: [], contextual: [], unavailable: 0 }, error: null });
    await render(createElement(RecordJsaLinks, { kind: "inspection", id: "n-1", siteId: "site-1" }));
    expect(text()).toContain("No finding in this inspection refers to a JSA.");
    expect(text()).not.toMatch(/missing|required|non-?compliant/i);
  });
});

describe("related records of a JSA", () => {
  const rel = { findings: [{ id: "f1", title: "Loose rock on bench", severity: "high", status: "open", inspection_id: "n1", created_at: "2026-11-11T00:00:00Z" }],
    corrective_actions: [{ id: "c1", finding_id: "f1", status: "open", due_at: "2026-12-30T00:00:00Z", description: "Scale the face" }],
    incidents: [{ id: "i1", type: "injury", severity: "low", status: "reported", occurred_at: "2026-11-12T00:00:00Z" }],
    inspections: [{ id: "n1", status: "approved", when: "2026-11-11T00:00:00Z" }], contextual_inspections: [{ id: "n2", status: "approved", when: "2026-11-10T00:00:00Z" }] };
  test("findings, their corrective actions, incidents and inspections link to the existing screens", async () => {
    rpcHandler = async () => ({ data: rel, error: null });
    await render(createElement(JsaRelatedRecords, { jsaId: "jsa-1" }));
    expect(calls[0]).toEqual({ name: "mg_jsa_related", args: { p_jsa: "jsa-1" } });
    const hrefs = [...host.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/portal/inspections/n1"); expect(hrefs).toContain("/portal/incidents/i1"); expect(hrefs).toContain("/portal/corrective-actions"); expect(hrefs).toContain("/portal/inspections/n2");
    const t = text();
    expect(t).toContain("Corrective action: Scale the face"); expect(t).toContain("managed in Corrective actions");
    expect(t).toContain("does not show that the JSA caused or contributed"); expect(t).toContain("(context only)");
  });
  test("corrective actions are only linked to, never edited here", async () => {
    rpcHandler = async () => ({ data: rel, error: null });
    await render(createElement(JsaRelatedRecords, { jsaId: "jsa-1" }));
    expect([...host.querySelectorAll("button")].length).toBe(0);
    expect(host.querySelector("input, select, textarea")).toBeNull();
  });
  test("nothing referenced: an explanation, not an alarm", async () => {
    rpcHandler = async () => ({ data: { findings: [], corrective_actions: [], incidents: [], inspections: [], contextual_inspections: [] }, error: null });
    await render(createElement(JsaRelatedRecords, { jsaId: "jsa-1" }));
    expect(text()).toContain("No inspection finding or incident refers to this JSA");
  });
  test("a failure is reported and the page keeps working", async () => {
    rpcHandler = async () => ({ data: null, error: { message: "NOT_FOUND" } });
    await render(createElement(JsaRelatedRecords, { jsaId: "jsa-1" }));
    expect(host.querySelector("[role='alert']")!.textContent).toContain("could not be loaded");
  });
});

describe("review trail", () => {
  test("who, what, when, the reviewer's comment, and previous → revised values", async () => {
    rpcHandler = async () => ({ data: [
      { at: "2026-11-10T09:00:00Z", by: "Wendy Worker", event: "submitted", note: null, changes: [] },
      { at: "2026-11-11T10:30:00Z", by: "Sam Supervisor", event: "returned", note: "Add a rock-fall control", changes: [{ field: "status", before: "submitted", after: "rejected" }, { field: "review_note", before: null, after: "Add a rock-fall control" }] },
      { at: "2026-11-12T08:00:00Z", by: "Wendy Worker", event: "edited", note: null, changes: [{ field: "task_description", before: "Charge holes", after: "Charge holes on bench 4" }, { field: "hazards", before: 1, after: 2, added: ["Flyrock"], removed: [] }] },
      { at: "2026-11-13T08:00:00Z", by: "Sam Supervisor", event: "approved", note: null, changes: [] }] , error: null });
    await render(createElement(JsaReviewTrail, { jsaId: "jsa-1" }));
    const t = text();
    for (const s of ["Submitted for review", "Wendy Worker", "10 Nov 2026", "Returned for changes", "Sam Supervisor", "Reviewer comment: Add a rock-fall control", "Approved by a reviewer",
      "was “Charge holes” now “Charge holes on bench 4”", "1 → 2 listed", "added: Flyrock", "UTC"]) expect(t).toContain(s);
    expect(t).not.toContain("Status: was");                         // the outcome is the entry itself; raw status plumbing is not repeated
    expect(host.querySelectorAll("ol > li").length).toBe(4);
  });
  test("empty and failed states", async () => {
    rpcHandler = async () => ({ data: [], error: null });
    await render(createElement(JsaReviewTrail, { jsaId: "jsa-1" }));
    expect(text()).toContain("No history is recorded.");
    rpcHandler = async () => ({ data: null, error: { message: "FORBIDDEN" } });
    await render(createElement(JsaReviewTrail, { jsaId: "jsa-2" }));
    expect(host.querySelector("[role='alert']")!.textContent).toContain("could not be loaded");
  });
});

describe("risk monitor", () => {
  const report = { range: { from: null, to: null }, total: 6, by_risk: { critical: 2, high: 2, medium: 1, low: 1 }, high_critical: { total: 4, approved: 1, pending: 2, returned: 1 },
    by_county: [{ county: "Bomi", total: 4, critical: 1, high: 2, medium: 1, low: 0 }, { county: "Grand Cape Mount", total: 2, critical: 1, high: 0, medium: 0, low: 1 }],
    by_company: [{ organization_id: "org-a", name: "AgriLib Mining", total: 4, critical: 1, high: 2, medium: 1, low: 0 }],
    by_site: [{ site_id: "site-a", name: "Bomi River Wash Plant", code: "MGL-BOMI-0001", county: "Bomi", total: 4, critical: 1, high: 2, medium: 1, low: 0 }],
    trend: { grain: "month", points: [{ period: "2026-10-01", total: 2, high_critical: 2 }, { period: "2026-11-01", total: 3, high_critical: 2 }] },
    recurring_hazards: [{ hazard: "fall of ground", jsas: 4, sites: 2, companies: 2, top_risk: "critical" }] };
  const mount = async (onPick = () => {}, filters = EMPTY_FILTERS) => render(createElement(JsaRiskMonitor, { filters, onPick }));

  test("shows the headline figures, geography, company, site, trend and recurring hazards from the report", async () => {
    rpcHandler = async () => ({ data: report, error: null });
    await mount();
    const t = text();
    for (const s of ["High or critical", "…approved", "…awaiting review", "1 returned for changes", "By county", "Bomi", "By mining company", "AgriLib Mining", "By mining site", "MGL-BOMI-0001",
      "Oct 2026", "Nov 2026", "fall of ground", "4 JSAs · 2 sites · 2 companies", "1 critical · 2 high · 1 medium · 0 low"]) expect(t).toContain(s);
  });
  test("it says what the numbers are not: no incident rates, no safety scores", async () => {
    rpcHandler = async () => ({ data: report, error: null });
    await mount();
    expect(text()).toMatch(/Not incident rates or safety-performance figures/);
    expect(text()).not.toMatch(/\bLTIFR\b|safety score|risk score|incidents per|per 1,?000/i);
  });
  test("every bar has a text equivalent for screen readers", async () => {
    rpcHandler = async () => ({ data: report, error: null });
    await mount();
    const labels = [...host.querySelectorAll("[role='img']")].map((e) => e.getAttribute("aria-label"));
    expect(labels).toContain("Bomi: 4 JSAs. 1 critical, 2 high, 1 medium, 0 low.");
    expect(labels.some((l) => l?.startsWith("Oct 2026: 2 JSAs"))).toBe(true);
  });
  test("clicking a figure or a row narrows the register through the same filters", async () => {
    rpcHandler = async () => ({ data: report, error: null });
    const picks: any[] = [];
    await mount((p: any) => picks.push(p));
    await click(btn("Bomi"));
    await click(btn("AgriLib Mining"));
    await click(btn("Bomi River Wash Plant"));
    await click([...host.querySelectorAll("button")].find((b) => b.textContent?.includes("…awaiting review")));
    await click([...host.querySelectorAll("button")].find((b) => b.textContent?.includes("…approved")));
    await click(btn("fall of ground"));
    expect(picks).toEqual([{ county: "Bomi" }, { company: "org-a" }, { site: "site-a" }, { risk: ["high", "critical"], status: ["submitted"] }, { risk: ["high", "critical"], status: ["approved"] }, { q: "fall of ground" }]);
  });
  test("the report is requested for the register's current filters, and the date range is stated", async () => {
    rpcHandler = async () => ({ data: report, error: null });
    await mount(() => {}, { ...EMPTY_FILTERS, county: "Bomi", risk: ["critical"], from: "2026-10-01", to: "2026-10-31" });
    expect(calls[0]).toEqual({ name: "mg_jsa_risk_report", args: { p_filters: { county: "Bomi", risk: ["critical"], from: "2026-10-01", to: "2026-10-31" } } });
    expect(text()).toContain("Submitted 1 Oct 2026 – 31 Oct 2026");
    await mount();
    expect(text()).toContain("All submission dates");
  });
  test("an empty scope gets an explanation, not empty charts", async () => {
    rpcHandler = async () => ({ data: { ...report, total: 0, by_risk: {}, high_critical: { total: 0, approved: 0, pending: 0, returned: 0 }, by_county: [], by_company: [], by_site: [], trend: { grain: "month", points: [] }, recurring_hazards: [] }, error: null });
    await mount();
    expect(text()).toContain("No submitted JSAs match these filters within your scope");
    expect(host.querySelector("[role='img']")).toBeNull();
  });
  test("a failure offers Try again, and recovers", async () => {
    let fail = true;
    rpcHandler = async () => (fail ? { data: null, error: { message: "FORBIDDEN" } } : { data: report, error: null });
    await mount();
    expect(host.querySelector("[role='alert']")!.textContent).toContain("could not be loaded");
    fail = false;
    await click(btn("Try again"));
    expect(text()).toContain("By county");
  });
  test("while new figures load, the previous ones stay on screen", async () => {
    let release: (v: any) => void = () => {};
    const gate = new Promise<any>((r) => { release = r; });
    let n = 0;
    rpcHandler = async () => (++n === 1 ? { data: report, error: null } : gate);
    await mount();
    await act(async () => { root.render(createElement(MemoryRouter, { key: seq }, createElement(JsaRiskMonitor, { filters: { ...EMPTY_FILTERS, county: "Bomi" }, onPick: () => {} }))); }); await wait();
    expect(text()).toContain("By county");
    expect(host.querySelector("[aria-busy='true']")).not.toBeNull();
    await act(async () => { release({ data: { ...report, total: 4 }, error: null }); }); await wait();
    expect(host.querySelector("[aria-busy='true']")).toBeNull();
  });
});

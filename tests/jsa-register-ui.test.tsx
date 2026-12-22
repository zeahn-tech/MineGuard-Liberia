// ---------------------------------------------------------------------------
// The Ministry JSA register screen, through real React over happy-dom, with the real client code in
// src/lib/jsa-register.ts and a stand-in for the database. What the database itself allows is proved in
// tests/jsa-register.test.ts; here: what is shown, what is asked for, paging, errors, and URL hygiene.
// ---------------------------------------------------------------------------
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";

type Call = { name: string; args: Record<string, unknown> };
let calls: Call[] = [];
let handler: (c: Call) => { data?: unknown; error?: { message: string } } = () => ({ data: null });
mock.module("../src/lib/supabase", () => ({
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) }, rpc: async (name: string, args: Record<string, unknown>) => { const c = { name, args: args ?? {} }; calls.push(c); const r = handler(c); return { data: r.data ?? null, error: r.error ?? null }; } },
}));

const CO = "11111111-1111-4111-8111-111111111111";
const SITE = "22222222-2222-4222-8222-222222222222";
const hz = [{ hazard: "Fall from bench edge", consequence: "Serious injury", risk_level: "critical", control: "Barricade the edge", source: "person" }];
const row = (n: number, over: Record<string, unknown> = {}) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`, status: "submitted", auto_approved: false, task: `Blast preparation ${n}`, area: "Pit 3", job_date: "2026-12-01",
  hazards: hz, ppe: ["ref:ppe:hard-hat"], ai_assisted: false, submitted_at: `2026-12-0${(n % 9) + 1}T08:00:00+00:00`, created_at: "2026-12-01T07:00:00+00:00", reviewed_at: null, review_note: null,
  revision: 1, top_risk: "critical", sort_ts: `2026-12-0${(n % 9) + 1}T08:00:00+00:00`, prepared_by_name: "Wale Worker", reviewed_by_name: null,
  site: { id: SITE, name: "Bomi River Wash Plant", code: "MGL-BOMI-0001", county: "Bomi", district: "Klay" }, company: { id: CO, name: "AgriLib Mining" }, ...over,
});
const page = (rows: unknown[], over: Record<string, unknown> = {}) => ({ has_more: false, next_cursor: null, rows, ...over });
const counts = (total: number, over: Record<string, unknown> = {}) => ({ total, by_status: { submitted: total }, by_risk: { critical: total }, by_route: {}, ...over });
const facets = { companies: [{ id: CO, name: "AgriLib Mining" }], sites: [{ id: SITE, name: "Bomi River Wash Plant", code: "MGL-BOMI-0001", county: "Bomi", district: "Klay", company_id: CO }], counties: ["Bomi", "Nimba"], districts: [{ county: "Bomi", district: "Klay" }] };

let Page: typeof import("../src/pages/safety/JsaPage").default;
let MemoryRouter: typeof import("react-router").MemoryRouter;
let root: Root;
let host: HTMLElement;
beforeAll(async () => {
  GlobalRegistrator.register();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = await import("react-dom/client");
  Page = (await import("../src/pages/safety/JsaPage")).default;
  MemoryRouter = (await import("react-router")).MemoryRouter;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterAll(async () => { await act(async () => root.unmount()); await GlobalRegistrator.unregister(); });
beforeEach(() => { calls = []; handler = (c) => (c.name === "mg_jsa_register_facets" ? { data: facets } : c.name === "mg_jsa_register" ? { data: page([row(1)]) } : c.name === "mg_jsa_register_counts" ? { data: counts(1) } : { data: [] }); });

let seq = 0;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
async function show(path = "/portal/jsa") {
  await act(async () => { root.render(createElement(MemoryRouter, { key: ++seq, initialEntries: [path] }, createElement(Page))); });
  await settle();
}
const registerCalls = () => calls.filter((c) => c.name === "mg_jsa_register");
const lastFilters = () => registerCalls().at(-1)!.args.p_filters as Record<string, unknown>;
const countCalls = () => calls.filter((c) => c.name === "mg_jsa_register_counts");
const btn = (text: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(text)) as HTMLButtonElement | undefined;
async function click(el: Element | undefined) { expect(el).toBeDefined(); await act(async () => { (el as HTMLElement).click(); }); await settle(); }
async function choose(id: string, value: string) {
  const el = host.querySelector(`#${id}`) as HTMLSelectElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

describe("what the register shows", () => {
  test("Ministry staff get the register, not the company page", async () => {
    await show();
    expect(host.textContent).toContain("Job Safety Analysis register");
    expect(btn("New JSA")).toBeUndefined();
    expect(calls.some((c) => c.name === "mg_jsa_register")).toBe(true);
  });

  test("each card names company, site, county, task, date, preparer, risk and status", async () => {
    await show();
    const t = host.textContent!;
    for (const s of ["AgriLib Mining", "Bomi River Wash Plant (MGL-BOMI-0001)", "Bomi · Klay", "Blast preparation 1", "1 Dec 2026", "Wale Worker", "Critical risk", "Awaiting review"]) expect(t).toContain(s);
  });

  test("missing related records and unnamed people are shown plainly, not as a blank or a crash", async () => {
    handler = (c) => (c.name === "mg_jsa_register_facets" ? { data: facets } : { data: c.name === "mg_jsa_register_counts" ? counts(1) : page([row(2, { company: null, site: null, prepared_by_name: null, status: "approved", reviewed_by_name: null })]) });
    await show();
    const t = host.textContent!;
    expect(t).toContain("Company not recorded");
    expect(t).toContain("Site no longer available");
    expect(t).toContain("Former or unnamed staff member");
  });

  test("details show hazards, consequence, control, PPE and the review history (who, when, comment, previous and revised values)", async () => {
    handler = (c) => c.name === "mg_jsa_register_facets" ? { data: facets } : c.name === "mg_jsa_review_history"
      ? { data: [
          { at: "2026-12-01T07:00:00+00:00", event: "prepared", by: "Wendy Worker", note: null, changes: [] },
          { at: "2026-12-02T08:00:00+00:00", event: "returned", by: "Sam Supervisor", note: "Add a barricade", changes: [] },
          { at: "2026-12-03T08:00:00+00:00", event: "edited", by: "Wendy Worker", note: null, changes: [
            { field: "task_description", before: "Charge holes", after: "Charge holes on bench 4" },
            { field: "hazards", before: 1, after: 2, added: ["Flyrock"], removed: [] }] },
        ] }
      : { data: c.name === "mg_jsa_register_counts" ? counts(1) : page([row(3, { status: "approved", auto_approved: true, review_note: "Looks fine" })]) };
    await show();
    await click(btn("Show details"));
    const t = host.textContent!;
    for (const s of ["Fall from bench edge", "Serious injury", "Barricade the edge", "Hard Hat", "Looks fine", "Approved automatically", "Prepared as a draft", "Add a barricade",
      "Sam Supervisor", "Wendy Worker", "Task:", "Charge holes on bench 4", "1 → 2 listed", "added: Flyrock"]) expect(t).toContain(s);
    expect(calls.some((c) => c.name === "mg_jsa_review_history")).toBe(true);
    expect(calls.some((c) => c.name === "mg_jsa_related")).toBe(true);     // related records are loaded with the details, not before
    expect(btn("Hide details")?.getAttribute("aria-expanded")).toBe("true");
  });
  test("related records are not fetched until a JSA is opened", async () => {
    handler = (c) => c.name === "mg_jsa_register_facets" ? { data: facets } : { data: c.name === "mg_jsa_register_counts" ? counts(1) : page([row(3)]) };
    await show();
    expect(calls.some((c) => c.name === "mg_jsa_related" || c.name === "mg_jsa_review_history")).toBe(false);
  });
});

describe("filters", () => {
  test("a link from an overview opens the register already filtered", async () => {
    await show(`/portal/jsa?company=${CO}&status=submitted`);
    expect(lastFilters()).toEqual({ organization_id: CO, status: ["submitted"] });
  });

  test("filters combine: company, county and critical risk are sent together", async () => {
    await show();
    await choose("reg-company", CO);
    await choose("reg-county", "Bomi");
    await click(btn("Critical"));
    expect(lastFilters()).toEqual({ organization_id: CO, county: "Bomi", risk: ["critical"] });
  });

  test("anything odd in the address is dropped before it reaches the database", async () => {
    await show(`/portal/jsa?company=not-a-uuid&status=draft,approved,'%3B%20drop&risk=extreme&route=x&from=yesterday&q=${"a".repeat(200)}&evil=1&site=${SITE}`);
    const f = lastFilters();
    expect(f.status).toEqual(["approved"]);
    expect(f.site_id).toBe(SITE);
    expect(f.organization_id).toBeUndefined();
    expect(f.risk).toBeUndefined();
    expect(f.route).toBeUndefined();
    expect(f.from).toBeUndefined();
    expect((f.q as string).length).toBe(80);
    expect(Object.keys(f).sort()).toEqual(["q", "site_id", "status"]);
  });

  test("an empty result says why and offers one way out", async () => {
    handler = (c) => (c.name === "mg_jsa_register_facets" ? { data: facets } : { data: c.name === "mg_jsa_register_counts" ? counts(0) : page([]) });
    await show(`/portal/jsa?status=rejected`);
    expect(host.textContent).toContain("No JSAs match these filters");
    handler = (c) => (c.name === "mg_jsa_register_facets" ? { data: facets } : { data: c.name === "mg_jsa_register_counts" ? counts(1) : page([row(4)]) });
    await click(btn("Clear all filters"));
    expect(lastFilters()).toEqual({});
    expect(host.textContent).toContain("Blast preparation 4");
  });

  test("with no filters and no records it explains that nothing has been submitted", async () => {
    handler = (c) => (c.name === "mg_jsa_register_facets" ? { data: facets } : { data: c.name === "mg_jsa_register_counts" ? counts(0) : page([]) });
    await show();
    expect(host.textContent).toContain("No JSAs have been submitted yet");
  });
});

describe("paging and failures", () => {
  test("Older uses the cursor the database gave; Newer goes back; counts stay consistent", async () => {
    const next = { ts: "2026-12-01T08:00:00.123456+00:00", id: "00000000-0000-4000-8000-000000000025" };
    handler = (c) => {
      if (c.name === "mg_jsa_register_facets") return { data: facets };
      if (c.name === "mg_jsa_register_counts") return { data: counts(26) };
      return { data: c.args.p_after_ts ? page([row(26)]) : page([row(25)], { has_more: true, next_cursor: next }) };
    };
    await show();
    expect(host.textContent).toContain("Showing 1–1 of 26 JSAs");
    expect(btn("Newer")?.disabled).toBe(true);
    await click(btn("Older"));
    const c = registerCalls().at(-1)!.args;
    expect(c.p_after_ts).toBe(next.ts);
    expect(c.p_after_id).toBe(next.id);
    expect(host.textContent).toContain("Blast preparation 26");
    expect(host.textContent).toContain("Page 2");
    await click(btn("Newer"));
    expect(registerCalls().at(-1)!.args.p_after_ts).toBeNull();
    expect(host.textContent).toContain("Blast preparation 25");
  });

  test("turning pages does not recount; changing a filter does", async () => {
    const next = { ts: "2026-12-01T08:00:00+00:00", id: "00000000-0000-4000-8000-000000000025" };
    handler = (c) => (c.name === "mg_jsa_register_facets" ? { data: facets } : { data: c.name === "mg_jsa_register_counts" ? counts(60) : page([row(25)], { has_more: true, next_cursor: next }) });
    await show();
    expect(countCalls()).toHaveLength(1);
    await click(btn("Older"));
    expect(registerCalls()).toHaveLength(2);
    expect(countCalls()).toHaveLength(1);
    await click(btn("High"));
    expect(countCalls()).toHaveLength(2);
    expect(host.textContent).toContain("of 60");
  });

  test("the rows appear even if the counts fail", async () => {
    handler = (c) => c.name === "mg_jsa_register_facets" ? { data: facets } : c.name === "mg_jsa_register_counts" ? { error: { message: "slow" } } : { data: page([row(6)]) };
    await show();
    expect(host.textContent).toContain("Blast preparation 6");
    expect(host.textContent).toContain("Counts could not be loaded");
  });

  test("changing a filter returns to the first page", async () => {
    const next = { ts: "2026-12-01T08:00:00+00:00", id: "00000000-0000-4000-8000-000000000025" };
    handler = (c) => (c.name === "mg_jsa_register_facets" ? { data: facets } : { data: c.name === "mg_jsa_register_counts" ? counts(60) : page([row(25)], { has_more: true, next_cursor: next }) });
    await show();
    await click(btn("Older"));
    expect(registerCalls().at(-1)!.args.p_after_ts).toBe(next.ts);
    await click(btn("High"));
    expect(registerCalls().at(-1)!.args.p_after_ts).toBeNull();
    expect(lastFilters()).toEqual({ risk: ["high"] });
  });

  test("a failed load shows a plain message and Try again recovers", async () => {
    let fail = true;
    handler = (c) => c.name === "mg_jsa_register_facets" ? { data: facets } : c.name === "mg_jsa_register_counts" ? { data: counts(1) } : fail ? { error: { message: "network down: failed to fetch" } } : { data: page([row(5)]) };
    await show();
    expect(host.querySelector("[role='alert']")?.textContent).toContain("could not be reached");
    fail = false;
    await click(btn("Try again"));
    expect(host.textContent).toContain("Blast preparation 5");
  });

  test("a refusal is explained, not shown as a raw database message", async () => {
    handler = (c) => c.name === "mg_jsa_register_facets" ? { error: { message: "FORBIDDEN: x" } } : { error: { message: "FORBIDDEN: Ministry job safety oversight only" } };
    await show();
    expect(host.textContent).toContain("not permitted to view the JSA register");
    expect(host.textContent).not.toContain("Ministry job safety oversight only");
  });
});

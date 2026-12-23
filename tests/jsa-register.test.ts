// ---------------------------------------------------------------------------
// Migration 0115 — the Ministry JSA register: scope, identity, filters, paging. Real Postgres (PGlite).
// Covers: Ministry scope (county/national), Registrar and company exclusion, identity on every row,
// combined filters that cannot widen access, keyset paging, consistent counts, history.
// ---------------------------------------------------------------------------
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ADD_JSA_PHOTOS_SQL, getDb, getFixture, withRole, type Runner } from "./helpers/pglite-db";

let f: Awaited<ReturnType<typeof getFixture>>;
const XA = "aaaaaaaa-0000-4000-8000-0000000000a1"; // AgriLib company admin
const SM = "aaaaaaaa-0000-4000-8000-0000000000b1"; // AgriLib site manager (assigned siteA)
const WK = "aaaaaaaa-0000-4000-8000-0000000000c1"; // AgriLib worker (assigned siteA)
const OTH = "aaaaaaaa-0000-4000-8000-0000000000d1"; // other company's administrator

beforeAll(async () => { f = await getFixture(); });
beforeEach(async () => {
  const db = await getDb();
  for (const m of ["0040_emergency_alerts", "0041_emergency_authority_corrections", "0043_jsa_with_human_review", "0076_jsa_auto_approve_site_leads", "0109_jsa_supervisor_review_and_admin_auto_approve", "0115_ministry_jsa_register"]) {
    await db.exec(readFileSync(join(import.meta.dir, "..", "supabase", "migrations", `${m}.sql`), "utf8"));
  }
});

const as = (run: Runner, uid: string) => run(`select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true)`);
async function fails(p: Promise<unknown>): Promise<string> {
  try { await p; } catch (e) { return String((e as Error).message); }
  return "";
}
async function owner(run: Runner, sql: string, params: unknown[] = []) {
  const claims = String((await run("select coalesce(current_setting('request.jwt.claims', true), '') as c"))[0].c);
  await run("reset role");
  await run("select set_config('request.jwt.claims', '', true)");
  const rows = await run(sql, params);
  await run("select set_config('request.jwt.claims', $1, true)", [claims]);
  await run("set local role authenticated");
  return rows;
}

async function world<T>(fn: (run: Runner, c: { siteA: string; siteB: string }) => Promise<T>) {
  return withRole("postgres", null, async (run) => {
    await run(`insert into auth.users (id, email, raw_user_meta_data) values
      ('${XA}','xa@agrilib.test','{"name":"Xavier Admin"}'), ('${SM}','sm@agrilib.test','{"name":"Sia Manager"}'),
      ('${WK}','wk@agrilib.test','{"name":"Wale Worker"}'), ('${OTH}','oth@ore.test','{"name":"Olu Other"}')`);
    const orgA = (await run("select id from public.organizations where name = 'AgriLib Mining'"))[0].id as string;
    const orgB = (await run("select id from public.organizations where name = 'OreCo Liberia'"))[0]?.id as string | undefined;
    await run(`update public.sites set organization_id = '${orgA}' where id = '${f.siteA}'`);
    if (orgB) await run(`update public.sites set organization_id = '${orgB}' where id = '${f.siteB}'`);
    await run("set local role authenticated");
    const accept = async (uid: string, org: string, email: string, role: string | null) => {
      await as(run, role ? XA : f.admin); // roles below administrator are assigned by the company administrator
      const id = role
        ? (await run(`select public.mg_create_org_invitation('${org}', '${email}', '${role}') as id`))[0].id
        : (await run(`select public.mg_create_company_admin_invitation('${org}', '${email}') as id`))[0].id;
      await as(run, uid);
      await run(`select public.mg_accept_invitation('${id}')`);
    };
    await accept(XA, orgA, "xa@agrilib.test", null);
    await accept(SM, orgA, "sm@agrilib.test", "site_manager");
    await accept(WK, orgA, "wk@agrilib.test", "worker");
    if (orgB) await accept(OTH, orgB, "oth@ore.test", null);
    await as(run, XA);
    for (const u of [SM, WK]) {
      const m = (await run(`select id from public.organization_members where user_id = '${u}'`))[0].id;
      await run(`select public.mg_assign_member_site('${m}', '${f.siteA}', 'test fixture reason')`);
    }
    await as(run, f.admin);
    return fn(run, { siteA: f.siteA, siteB: f.siteB });
  });
}

const H = (extra: Record<string, unknown> = {}) => [{ hazard: "Fall from bench edge", risk_level: "high", control: "Barricade the edge", ...extra }];
let n = 0;
const save = (run: Runner, site: string, hazards: unknown = H(), id: string | null = null) =>
  run("select public.mg_jsa_save($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8) as id", [
    site, "Inspect the bench edge before drilling", "2026-11-07", JSON.stringify(hazards), JSON.stringify(["ref:ppe:hard-hat"]), `idem-key-${++n}-${Math.random()}`, "Pit 3", id,
  ]).then((r) => r[0].id as string);


const REG = (filters: Record<string, unknown> = {}, limit = 25, after: { ts: string; id: string } | null = null) =>
  ["select public.mg_jsa_register($1::jsonb, $2, $3::timestamptz, $4::uuid) as r", [JSON.stringify(filters), limit, after?.ts ?? null, after?.id ?? null]] as const;
type RegPage = {
  total: number; has_more: boolean; next_cursor: { ts: string; id: string } | null;
  by_status: Record<string, number>; by_risk: Record<string, number>; by_route: Record<string, number>;
  rows: { id: string; status: string; top_risk: string | null; task: string; auto_approved: boolean; site: { name: string; county: string; code: string } | null; company: { id: string; name: string } | null; prepared_by_name: string | null; reviewed_by_name: string | null; hazards: { risk_level: string }[] }[];
};
/** The rows (one call) and the counts (a second call) as the screen asks for them, joined for the tests. */
const register = async (run: Runner, uid: string, filters: Record<string, unknown> = {}, limit = 25, after: { ts: string; id: string } | null = null) => {
  await as(run, uid);
  const [sql, params] = REG(filters, limit, after);
  const page = (await run(sql, [...params]))[0].r as Omit<RegPage, "total" | "by_status" | "by_risk" | "by_route">;
  const counts = (await run("select public.mg_jsa_register_counts($1::jsonb) as r", [JSON.stringify(filters)]))[0].r as Pick<RegPage, "total" | "by_status" | "by_risk" | "by_route">;
  return { ...page, ...counts } as RegPage;
};
const SUP = f_national();
function f_national() { return "aaaaaaaa-0000-4000-8000-000000000005"; }

/** Owner-side insert of a submitted/approved/rejected JSA with chosen time, risk and reviewer. */
async function plant(run: Runner, o: { site: string; by: string; task: string; status: "submitted" | "approved" | "rejected"; at: string; risk?: string; reviewer?: string; auto?: boolean }) {
  const hz = JSON.stringify([{ hazard: "Fall from edge", risk_level: o.risk ?? "high", control: "Barricade", source: "person" }]);
  const rev = o.status === "submitted" ? "null" : `'${o.auto ? o.by : (o.reviewer ?? SM)}'`;
  const revAt = o.status === "submitted" ? "null" : `'${o.at}'`;
  const note = o.status === "rejected" ? "'Add controls'" : "null";
  const rows = await owner(run, `insert into public.job_safety_analyses
      (site_id, prepared_by, task_description, job_date, hazards, ppe, status, idempotency_key, submitted_at, reviewed_by, reviewed_at, review_note, auto_approved)
    values ('${o.site}', '${o.by}', '${o.task}', '2026-12-01', '${hz}'::jsonb, '[]'::jsonb, '${o.status}', 'plant-${Math.random()}-${o.task}', '${o.at}', ${rev}, ${revAt}, ${note}, ${o.auto ? "true" : "false"}) returning id`);
  return rows[0].id as string;
}
const asRegistrar = (run: Runner, id: string) => owner(run, `update public.profiles set role = 'registrar', scope = 'national' where id = '${id}'`);

describe("who can use the register", () => {
  test("inspector and supervisor can; registrar, company users and signed-out callers cannot", async () => {
    await world(async (run, c) => {
      await as(run, WK); const id = await save(run, c.siteA); await run(ADD_JSA_PHOTOS_SQL, [id]); await run("select public.mg_jsa_submit($1)", [id]);
      expect((await register(run, f.county)).total).toBe(1);
      expect((await register(run, SUP)).total).toBe(1);
      expect((await register(run, f.admin)).total).toBe(1);
      await asRegistrar(run, f.guest);
      expect(await fails(register(run, f.guest))).toContain("FORBIDDEN");
      for (const who of [XA, SM, WK, OTH]) expect(await fails(register(run, who))).toContain("FORBIDDEN");
      await run("select set_config('request.jwt.claims', '', true)");
      expect(await fails(run(...(REG() as unknown as [string, unknown[]])))).not.toBe("");
    });
  });
});

describe("scope and identity", () => {
  test("a county inspector sees only that county; a national supervisor sees every county; nothing widens it", async () => {
    await world(async (run, c) => {
      await plant(run, { site: c.siteA, by: WK, task: "Bomi blast check", status: "submitted", at: "2026-12-01T08:00:00Z" });
      await plant(run, { site: c.siteB, by: OTH, task: "Cape Mount haul road", status: "submitted", at: "2026-12-01T09:00:00Z", risk: "critical" });
      const county = await register(run, f.county);
      expect(county.rows.map((r) => r.task)).toEqual(["Bomi blast check"]);
      expect(county.total).toBe(1);
      expect((await register(run, SUP)).total).toBe(2);
      // Asking for what is out of scope narrows to nothing; it never reveals it.
      expect((await register(run, f.county, { county: "Grand Cape Mount" })).total).toBe(0);
      expect((await register(run, f.county, { site_id: c.siteB })).total).toBe(0);
      const orgB = (await owner(run, `select organization_id as o from public.sites where id = '${c.siteB}'`))[0].o;
      expect((await register(run, f.county, { organization_id: orgB })).rows).toEqual([]);
      expect((await register(run, f.county, { county: "Grand Cape Mount" })).by_status).toEqual({});
      expect((await register(run, f.county, { risk: ["critical"] })).total).toBe(0);
      expect((await register(run, f.county, { q: "Cape Mount" })).total).toBe(0);
    });
  });

  test("each row names the company, site, county, preparer and reviewer; missing links degrade to null", async () => {
    await world(async (run, c) => {
      await plant(run, { site: c.siteA, by: WK, task: "Drill bench", status: "approved", at: "2026-12-02T08:00:00Z", reviewer: SM });
      const r = (await register(run, f.county)).rows[0];
      expect(r.company?.name).toBe("AgriLib Mining");
      expect(r.site?.county).toBe("Bomi");
      expect(r.site?.name).toBe("Bomi River Wash Plant");
      expect(r.prepared_by_name).toBe("Wale Worker");
      expect(r.reviewed_by_name).toBe("Sia Manager");
      expect(r.top_risk).toBe("high");
      // a site with no registered company, and a preparer whose profile is gone
      // Sites cannot lose their company through normal updates; bypass the guard here to prove the screen copes if one ever does.
      await owner(run, "set local session_replication_role = replica");
      await owner(run, `update public.sites set organization_id = null where id = '${c.siteA}'`);
      await owner(run, "set local session_replication_role = origin");
      await owner(run, `update public.profiles set name = null where id = '${WK}'`);
      const g = (await register(run, f.admin)).rows[0];
      expect(g.company).toBeNull();
      expect(g.prepared_by_name).toBeNull();
      expect(g.site?.name).toBe("Bomi River Wash Plant");
    });
  });

  test("drafts are not part of the register or its counts", async () => {
    await world(async (run, c) => {
      await as(run, WK); await save(run, c.siteA); // a draft
      await plant(run, { site: c.siteA, by: WK, task: "Real one JSA entry", status: "submitted", at: "2026-12-02T08:00:00Z" });
      const r = await register(run, f.county);
      expect(r.total).toBe(1);
      expect(r.by_status).toEqual({ submitted: 1 });
    });
  });

  test("names can only be looked up for people on JSAs the caller may read", async () => {
    await world(async (run, c) => {
      const inScope = await plant(run, { site: c.siteA, by: WK, task: "Task A for Bomi", status: "approved", at: "2026-12-02T08:00:00Z", reviewer: SM });
      await plant(run, { site: c.siteB, by: OTH, task: "Task B for Cape Mount", status: "submitted", at: "2026-12-02T09:00:00Z" });
      expect(inScope).toBeTruthy();
      await as(run, f.county);
      const names = async (ids: string[]) => (await run("select user_id, name from public.mg_jsa_person_names($1::uuid[])", [`{${ids.join(",")}}`])).map((x) => x.name);
      expect((await names([WK, SM]))).toEqual(expect.arrayContaining(["Wale Worker", "Sia Manager"]));
      expect(await names([OTH])).toEqual([]); // other county's preparer
      expect(await names([f.admin, XA])).toEqual([]); // not on any readable JSA
      await as(run, WK);
      expect(await names([SM])).toEqual([]); // company staff have no jsa.read
    });
  });
});

describe("filters combine", () => {
  test("company + county + critical risk + status + date + text all apply together", async () => {
    await world(async (run, c) => {
      const orgA = (await owner(run, `select organization_id as o from public.sites where id = '${c.siteA}'`))[0].o as string;
      await plant(run, { site: c.siteA, by: WK, task: "Crusher guard removal", status: "submitted", at: "2026-12-10T08:00:00Z", risk: "critical" });
      await plant(run, { site: c.siteA, by: WK, task: "Crusher belt change", status: "approved", at: "2026-12-11T08:00:00Z", risk: "critical" });
      await plant(run, { site: c.siteA, by: WK, task: "Crusher walkway", status: "submitted", at: "2026-12-12T08:00:00Z", risk: "low" });
      await plant(run, { site: c.siteB, by: OTH, task: "Crusher on the coast", status: "submitted", at: "2026-12-10T08:00:00Z", risk: "critical" });
      const all = { organization_id: orgA, county: "Bomi", risk: ["critical"] };
      expect((await register(run, f.admin, all)).total).toBe(2);
      expect((await register(run, f.admin, { ...all, status: ["submitted"] })).rows.map((r) => r.task)).toEqual(["Crusher guard removal"]);
      expect((await register(run, f.admin, { ...all, from: "2026-12-11", to: "2026-12-11" })).rows.map((r) => r.task)).toEqual(["Crusher belt change"]);
      expect((await register(run, f.admin, { ...all, q: "belt" })).total).toBe(1);
      expect((await register(run, f.admin, { q: "crusher", county: "Grand Cape Mount" })).total).toBe(1);
      // wildcard characters are literal, not patterns
      expect((await register(run, f.admin, { q: "%" })).total).toBe(0);
      expect((await register(run, f.admin, { q: "_" })).total).toBe(0);
    });
  });

  test("counts describe the whole filtered set, and each facet ignores its own filter", async () => {
    await world(async (run, c) => {
      await plant(run, { site: c.siteA, by: WK, task: "Task number one", status: "submitted", at: "2026-12-01T01:00:00Z", risk: "critical" });
      await plant(run, { site: c.siteA, by: WK, task: "Task number two", status: "approved", at: "2026-12-01T02:00:00Z", risk: "high" });
      await plant(run, { site: c.siteA, by: SM, task: "Task number three", status: "approved", at: "2026-12-01T03:00:00Z", risk: "low", auto: true });
      await plant(run, { site: c.siteA, by: WK, task: "Task number four", status: "rejected", at: "2026-12-01T04:00:00Z", risk: "medium" });
      const r = await register(run, f.admin, { status: ["approved"] });
      expect(r.total).toBe(2);
      expect(r.by_status).toEqual({ submitted: 1, approved: 2, rejected: 1 }); // status facet ignores the status filter
      expect(r.by_risk).toEqual({ high: 1, low: 1 }); // risk facet respects it
      expect(r.by_route).toEqual({ reviewed: 1, automatic: 1 });
      expect((await register(run, f.admin, { route: "automatic" })).rows.map((x) => x.task)).toEqual(["Task number three"]);
      // the register agrees with a plain count of what the same person can read
      await as(run, f.county);
      const direct = Number((await run("select count(*) n from public.job_safety_analyses where status <> 'draft'"))[0].n);
      expect((await register(run, f.county)).total).toBe(direct);
    });
  });

  test("bad input is refused, not guessed", async () => {
    await world(async (run) => {
      for (const bad of [{ status: ["draft"] }, { risk: ["extreme"] }, { route: "x" }, { organization_id: "nope" }, { from: "yesterday" }, { q: "x".repeat(81) }]) {
        expect(await fails(register(run, f.admin, bad))).toContain("INVALID");
      }
      expect(await fails(register(run, f.admin, {}, 25, { ts: "2026-12-01T00:00:00Z", id: null as unknown as string }))).toContain("INVALID");
      expect((await register(run, f.admin, {}, 9999)).rows.length).toBeLessThanOrEqual(50);
    });
  });
});

describe("paging through history", () => {
  test("every record is reachable, once, in a stable order, even with ties and new arrivals", async () => {
    await world(async (run, c) => {
      const ids: string[] = [];
      // 130 JSAs; groups of 5 share the same submission time (ties).
      for (let i = 0; i < 130; i++) {
        const at = new Date(Date.UTC(2026, 10, 1) + Math.floor(i / 5) * 3_600_000).toISOString();
        ids.push(await plant(run, { site: i % 2 ? c.siteA : c.siteB, by: i % 2 ? WK : OTH, task: `bulk entry number ${i}`, status: "submitted", at }));
      }
      const first = await register(run, f.admin, {}, 25);
      expect(first.total).toBe(130);
      const seen: string[] = first.rows.map((r) => r.id);
      let cursor = first.next_cursor;
      expect(cursor).not.toBeNull();
      // a brand-new JSA arrives while the person is paging: it must not shift or duplicate older pages
      const fresh = await plant(run, { site: c.siteA, by: WK, task: "arrived mid-paging", status: "submitted", at: "2026-12-15T00:00:00Z" });
      let guard = 0;
      while (cursor && guard++ < 20) {
        const page = await register(run, f.admin, {}, 25, cursor);
        seen.push(...page.rows.map((r) => r.id));
        cursor = page.next_cursor;
      }
      expect(new Set(seen).size).toBe(seen.length); // no duplicates
      expect(seen.sort()).toEqual([...ids].sort()); // none missing
      expect(seen).not.toContain(fresh);
      // county-scoped paging gives exactly the county's share, also without gaps
      let n = 0; let cur: { ts: string; id: string } | null = null; let g = 0;
      do { const p: Awaited<ReturnType<typeof register>> = await register(run, f.county, { status: ["submitted"] }, 20, cur); n += p.rows.length; cur = p.next_cursor; } while (cur && g++ < 20);
      expect(n).toBe(66); // the 65 in county plus the one that arrived mid-paging
    });
  });
});

describe("history of one JSA", () => {
  test("prepared, submitted, returned, revised, approved: in order, scoped, without e-mail addresses", async () => {
    await world(async (run, c) => {
      // One test transaction gives every audit row the same clock time. After each step, move the rows it just wrote
      // (the only ones still carrying the transaction time) one second further on, as real separate requests would be.
      let step = 0;
      const stamp = (jsa: string) => owner(run, `update public.audit_log set created_at = now() + ($1::int * interval '1 second') where entity_id = '${jsa}' and created_at = now()`, [++step]);
      await as(run, WK); const id = await save(run, c.siteA); await stamp(id);
      await run(ADD_JSA_PHOTOS_SQL, [id]); await run("select public.mg_jsa_submit($1)", [id]); await stamp(id);
      await as(run, SM); await run("select public.mg_jsa_review($1,'reject','REJECT','Add a barricade')", [id]); await stamp(id);
      await as(run, WK); await save(run, c.siteA, H(), id); await stamp(id);
      await run(ADD_JSA_PHOTOS_SQL, [id]); await run("select public.mg_jsa_submit($1)", [id]); await stamp(id);
      await as(run, SM); await run("select public.mg_jsa_review($1,'approve','APPROVE')", [id]); await stamp(id);
      await as(run, f.county);
      const h = (await run("select public.mg_jsa_history($1) as h", [id]))[0].h as { event: string; note: string | null }[];
      const events = h.map((e) => e.event);
      expect(events[0]).toBe("submitted");
      expect(events).toEqual(expect.arrayContaining(["submitted", "returned", "approved"]));
      expect(events).not.toContain("prepared"); // draft states are not shown to Ministry (0122)
      expect(events).not.toContain("revised");
      expect(events.at(-1)).toBe("approved");
      expect(h.find((e) => e.event === "returned")?.note).toBe("Add a barricade");
      expect(JSON.stringify(h)).not.toMatch(/@/);
      // out of scope or not permitted: nothing
      const other = await (async () => { await as(run, OTH); return save(run, c.siteB); })();
      await run(ADD_JSA_PHOTOS_SQL, [other]); await run("select public.mg_jsa_submit($1)", [other]);
      await as(run, f.county);
      expect((await run("select public.mg_jsa_history($1) as h", [other]))[0].h).toEqual([]);
      await as(run, WK);
      expect(await fails(run("select public.mg_jsa_history($1)", [id]))).toContain("FORBIDDEN");
    });
  });
});

describe("facets and the surface", () => {
  test("filter menus list only what the caller can read", async () => {
    await world(async (run, c) => {
      await plant(run, { site: c.siteA, by: WK, task: "Task A for site A", status: "submitted", at: "2026-12-02T08:00:00Z" });
      await plant(run, { site: c.siteB, by: OTH, task: "Task B for site B", status: "submitted", at: "2026-12-02T09:00:00Z" });
      await as(run, f.county);
      const x = (await run("select public.mg_jsa_register_facets() as x"))[0].x as { companies: { name: string }[]; sites: { name: string }[]; counties: string[] };
      expect(x.companies.map((c2) => c2.name)).toEqual(["AgriLib Mining"]);
      expect(x.counties).toEqual(["Bomi"]);
      await as(run, f.admin);
      expect(((await run("select public.mg_jsa_register_facets() as x"))[0].x as { counties: string[] }).counties.length).toBe(2);
      await as(run, WK);
      expect(await fails(run("select public.mg_jsa_register_facets()"))).toContain("FORBIDDEN");
    });
  });

  test("no table or policy changed: clients still cannot write, anon cannot call anything new", async () => {
    await world(async (run) => {
      const fns = ["mg_jsa_register(jsonb,integer,timestamptz,uuid)", "mg_jsa_register_counts(jsonb)", "mg_jsa_register_facets()", "mg_jsa_history(uuid)", "mg_jsa_person_names(uuid[])", "mg_jsa_risk_rank(jsonb)", "mg_jsa_register_args(jsonb)"];
      for (const fn of fns) {
        const r = (await owner(run, `select has_function_privilege('anon', 'public.${fn}', 'execute') as a, has_function_privilege('authenticated', 'public.${fn}', 'execute') as u`))[0];
        expect(r.a).toBe(false);
        expect(r.u).toBe(true);
      }
      const pols = await owner(run, "select policyname from pg_policies where tablename = 'job_safety_analyses' and policyname <> 'mg_aal2_required'");
      expect(pols.map((p) => p.policyname)).toEqual(["jsa read"]);
    });
  });
});

// ---------------------------------------------------------------------------
// Migration 0068 — atomic site-request approval, duplicate-site guard, request position check.
// (Audit of company registration / site registration / site-request approval, 2026-12-02.)
// ---------------------------------------------------------------------------
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, getFixture, withRole, type Runner } from "./helpers/pglite-db";

let f: Awaited<ReturnType<typeof getFixture>>;
const XA = "aaaaaaaa-0000-4000-8000-0000000000a1"; // AgriLib company administrator
const WK = "aaaaaaaa-0000-4000-8000-0000000000c1"; // AgriLib worker
const YA = "aaaaaaaa-0000-4000-8000-0000000000b1"; // OreCo company administrator
const REG = "aaaaaaaa-0000-4000-8000-000000000091"; // registrar
const ROOT = join(import.meta.dir, "..");

beforeAll(async () => {
  f = await getFixture();
  // other test files re-apply older migrations on the shared database (idempotency checks) and can leave pre-0068 definitions
  // behind: restore the final state of 0068 first, exactly as grace-period-control.test.ts does for 0067.
  const db = await getDb();
  for (const m of ["0068_atomic_site_approval.sql", "0069_request_note_not_on_site.sql"]) {
    await db.exec(readFileSync(join(ROOT, "supabase", "migrations", m), "utf8"));
  }
});

const as = (run: Runner, uid: string) =>
  run(`select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true)`);
async function fails(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return String((e as Error).message);
  }
  return "";
}

async function world<T>(fn: (run: Runner, c: { orgA: string; orgB: string }) => Promise<T>) {
  return withRole("postgres", null, async (run) => {
    await run(`insert into auth.users (id, email) values ('${XA}','xa@agrilib.test'), ('${YA}','ya@oreco.test'), ('${WK}','wk@agrilib.test'), ('${REG}','reg@ministry.test')`);
    await run(`update public.profiles set role = 'registrar', scope = 'national', profile_complete = true where id = '${REG}'`);
    const orgA = (await run("select id from public.organizations where name = 'AgriLib Mining'"))[0].id as string;
    const orgB = (await run("select id from public.organizations where name = 'OreCo Liberia'"))[0].id as string;
    await run("set local role authenticated");
    for (const [org, uid, email] of [[orgA, XA, "xa@agrilib.test"], [orgB, YA, "ya@oreco.test"]] as const) {
      await as(run, f.admin);
      const inv = (await run(`select public.mg_create_company_admin_invitation('${org}', '${email}') as id`))[0].id;
      await as(run, uid);
      await run(`select public.mg_accept_invitation('${inv}')`);
    }
    await as(run, XA);
    return fn(run, { orgA, orgB });
  });
}

const REQ = (org: string, name = "Bomi North Pit", county = "Bomi", lat = "6.9", lng = "-10.9") =>
  `select public.mg_request_site('${org}', '${name}', '${county}', 'Senjeh', 'Bomi Hills', 'Gold', ${lat}, ${lng}, 'near the river') as id`;
const idOf = (rows: Record<string, unknown>[]) => String(rows[0].id);
const sitesOf = async (run: Runner, org: string) =>
  (await run(`select id, code, name, county, status, latitude, longitude, geo_source, operator_name, created_by from public.sites where organization_id = '${org}' order by created_at, name`)) as Record<string, unknown>[];
const request = async (run: Runner, id: string) =>
  (await run(`select status, site_id, decided_by, decision_note, name, county from public.site_registration_requests where id = '${id}'`))[0];

describe("approving a request is ONE transaction", () => {
  test("the site is created for the request's company, linked, decided and announced together", async () => {
    await world(async (run, { orgA }) => {
      const id = idOf(await run(REQ(orgA)));
      await as(run, f.admin);
      const before = (await sitesOf(run, orgA)).length;
      const site = String((await run(`select public.mg_approve_site_request('${id}') as s`))[0].s);
      const sites = await sitesOf(run, orgA);
      expect(sites.length).toBe(before + 1);
      const created = sites.find((s) => s.id === site)!;
      expect(created).toMatchObject({ name: "Bomi North Pit", county: "Bomi", status: "pending_verification", operator_name: "AgriLib Mining", latitude: 6.9, longitude: -10.9, geo_source: "manual_entry", created_by: f.admin });
      expect(String(created.code)).toMatch(/^MGL-BOMI-\d{4}$/); // allocated by the database (0065)
      expect(await request(run, id)).toMatchObject({ status: "approved", site_id: site, decided_by: f.admin, decision_note: null });
      await as(run, XA);
      const n = await run("select title, body, link_to from public.notifications where kind = 'org_site_request' and title = 'Site request approved'");
      expect(n.length).toBe(1);
      expect(String(n[0].body)).toContain(String(created.code));
      expect(n[0].link_to).toBe("/operate/site-requests");
    });
  });

  test("the Ministry can correct the details first; the request keeps what the company submitted, and the change is recorded", async () => {
    await world(async (run, { orgA }) => {
      const id = idOf(await run(REQ(orgA)));
      await as(run, f.admin);
      const edits = JSON.stringify({ name: "Bomi North Pit (Phase 1)", county: "nimba", district: "", latitude: "6.5", longitude: "-9.4", geo_source: "map_pick", mineral_type: "Iron ore" });
      const site = String((await run(`select public.mg_approve_site_request('${id}', '${edits}'::jsonb, null) as s`))[0].s);
      const created = (await sitesOf(run, orgA)).find((s) => s.id === site)!;
      expect(created).toMatchObject({ name: "Bomi North Pit (Phase 1)", county: "Nimba", latitude: 6.5, longitude: -9.4, geo_source: "map_pick" });
      expect(String(created.code)).toMatch(/^MGL-NIMBA-\d{4}$/);
      const extra = (await run(`select district, community, mineral_type from public.sites where id = '${site}'`))[0];
      expect(extra).toEqual({ district: null, community: "Bomi Hills", mineral_type: "Iron ore" }); // cleared / kept / changed
      const q = await request(run, id);
      expect(q).toMatchObject({ status: "approved", name: "Bomi North Pit", county: "Bomi" }); // as submitted
      expect(String(q.decision_note)).toMatch(/^Approved with changes by the Ministry: name, county, district, mineral type, position\./);
      // an explicit note wins
      const id2 = idOf(await run(REQ(orgA, "Second Pit")).catch(async () => { await as(run, XA); return run(REQ(orgA, "Second Pit")); }));
      await as(run, f.admin);
      await run(`select public.mg_approve_site_request('${id2}', '{"name":"Second Pit 2"}'::jsonb, 'Renamed to match the licence') as s`);
      expect((await request(run, id2)).decision_note).toBe("Renamed to match the licence");
    });
  });

  test("any problem rolls EVERYTHING back: no orphan site, the request stays pending and can still be decided", async () => {
    await world(async (run, { orgA }) => {
      const id = idOf(await run(REQ(orgA)));
      await as(run, f.admin);
      const before = (await sitesOf(run, orgA)).length;
      const bad: [string, RegExp][] = [
        ['{"latitude":"51.5","longitude":"-0.1"}', /INVALID_POSITION.*outside Liberia/],
        ['{"longitude":"10.9"}', /INVALID_POSITION/], // lost its minus sign: Nigeria
        ['{"latitude":"abc","longitude":"-9"}', /INVALID_POSITION.*numbers/],
        ['{"latitude":null,"longitude":"-9.4"}', /INVALID_POSITION.*both/],
        ['{"county":"Atlantis"}', /INVALID_COUNTY/],
        ['{"county":"Bo1mi"}', /INVALID_COUNTY/],
        ['{"name":"x"}', /INVALID_NAME/],
        ['{"geo_source":"guess"}', /INVALID_SOURCE/],
        ['{"notes":"' + "n".repeat(1001) + '"}', /INVALID_TEXT/],
        ["[1,2]", /INVALID_EDITS/],
      ];
      for (const [edits, re] of bad) {
        expect(await fails(run(`select public.mg_approve_site_request('${id}', '${edits}'::jsonb)`)), edits).toMatch(re);
      }
      expect(await fails(run(`select public.mg_approve_site_request('${id}', '{}'::jsonb, '${"n".repeat(501)}')`))).toMatch(/INVALID_NOTE/);
      expect((await sitesOf(run, orgA)).length).toBe(before);
      expect(await request(run, id)).toMatchObject({ status: "pending", site_id: null, decided_by: null });
      // and the request is still approvable afterwards
      await run(`select public.mg_approve_site_request('${id}') as s`);
      expect((await sitesOf(run, orgA)).length).toBe(before + 1);
    });
  });

  test("a second approval (another administrator, a double click, a retry) creates nothing", async () => {
    await world(async (run, { orgA }) => {
      const id = idOf(await run(REQ(orgA)));
      await as(run, f.admin);
      const before = (await sitesOf(run, orgA)).length;
      await run(`select public.mg_approve_site_request('${id}')`);
      expect(await fails(run(`select public.mg_approve_site_request('${id}')`))).toMatch(/REQUEST_NOT_PENDING/);
      expect(await fails(run(`select public.mg_approve_site_request('${id}', '{"name":"Another name"}'::jsonb)`))).toMatch(/REQUEST_NOT_PENDING/);
      expect((await sitesOf(run, orgA)).length).toBe(before + 1);
      // a declined request cannot be approved either
      await as(run, XA);
      const id2 = idOf(await run(REQ(orgA, "Declined Pit")));
      await as(run, f.admin);
      await run(`select public.mg_decide_site_request('${id2}', 'rejected', 'not inside Bomi')`);
      expect(await fails(run(`select public.mg_approve_site_request('${id2}')`))).toMatch(/REQUEST_NOT_PENDING/);
      expect(await fails(run("select public.mg_approve_site_request('00000000-0000-4000-8000-000000000000')"))).toMatch(/NOT_FOUND/);
    });
  });

  test("the company must still be approved at the moment of approval", async () => {
    await world(async (run, { orgA }) => {
      const id = idOf(await run(REQ(orgA)));
      await as(run, f.admin);
      const before = (await sitesOf(run, orgA)).length;
      await run(`select public.mg_set_company_status('${orgA}', 'suspended', 'licence under review')`);
      expect(await fails(run(`select public.mg_approve_site_request('${id}')`))).toMatch(/COMPANY_NOT_APPROVED/);
      expect((await sitesOf(run, orgA)).length).toBe(before);
      expect((await request(run, id)).status).toBe("pending");
      await run(`select public.mg_set_company_status('${orgA}', 'approved')`);
      await run(`select public.mg_approve_site_request('${id}')`);
      expect((await request(run, id)).status).toBe("approved");
    });
  });

  test("only a Ministry administrator (sites.insert) can approve; anon cannot even call it", async () => {
    await world(async (run, { orgA }) => {
      const id = idOf(await run(REQ(orgA)));
      for (const uid of [XA, YA, WK, REG, f.opA]) {
        await as(run, uid);
        expect(await fails(run(`select public.mg_approve_site_request('${id}')`)), String(uid)).toMatch(/FORBIDDEN/);
      }
      expect((await run("select 1 as x"))[0].x).toBe(1);
      await run("reset role");
      const g = await run(`select has_function_privilege('anon', 'public.mg_approve_site_request(uuid, jsonb, text)', 'execute') as a,
                                  has_function_privilege('authenticated', 'public.mg_approve_site_request(uuid, jsonb, text)', 'execute') as u,
                                  has_function_privilege('authenticated', 'public.mg_sites_duplicate_guard()', 'execute') as d`);
      expect(g[0]).toEqual({ a: false, u: true, d: false });
      await run("set local role authenticated");
      await as(run, f.admin);
      expect((await request(run, id)).status).toBe("pending");
    });
  });
});

describe("one company cannot have the same site twice", () => {
  const INSERT = (name: string, county: string, op = "AgriLib Mining") =>
    `insert into public.sites (name, operator_name, county, created_by, mineral_type) values ('${name}', '${op}', '${county}', '${f.admin}', 'Gold') returning code`;

  test("direct registration: same name (case, spaces, punctuation ignored) in the same county is refused with the existing code", async () => {
    await world(async (run) => {
      await as(run, f.admin);
      const first = String((await run(INSERT("Zorzor Corridor Operation", "Lofa")))[0].code);
      for (const again of ["zorzor corridor operation", "  ZORZOR   Corridor-Operation! ", "Zorzor Corridor Operation"]) {
        const m = await fails(run(INSERT(again, "lofa")));
        expect(m, again).toMatch(/DUPLICATE_SITE/);
        expect(m).toContain(first);
      }
      // a different county, a different name, or another company is fine
      await run(INSERT("Zorzor Corridor Operation", "Bong"));
      await run(INSERT("Zorzor Corridor Operation 2", "Lofa"));
      await run(INSERT("Zorzor Corridor Operation", "Lofa", "OreCo Liberia"));
    });
  });

  test("renaming or moving a site into a duplicate is refused; an unrelated edit of any site is never blocked", async () => {
    await world(async (run) => {
      await as(run, f.admin);
      await run(INSERT("Pit One", "Bomi"));
      const two = String((await run(INSERT("Pit Two", "Bomi")))[0].code);
      expect(await fails(run(`update public.sites set name = 'pit  one' where code = '${two}'`))).toMatch(/DUPLICATE_SITE/);
      await run(`update public.sites set county = 'Bong' where code = '${two}'`);
      expect(await fails(run(`update public.sites set county = 'bomi', name = 'PIT ONE' where code = '${two}'`))).toMatch(/DUPLICATE_SITE/);
      await run(`update public.sites set notes = 'unrelated edit' where code = '${two}'`);
    });
  });

  test("approval of a request for a site the company already has is refused and changes nothing", async () => {
    await world(async (run, { orgA }) => {
      // the company asks while the site does not exist yet; the Ministry registers it directly in the meantime
      const id = idOf(await run(REQ(orgA, "Race Pit")));
      await as(run, f.admin);
      await run(INSERT("Race Pit", "Bomi"));
      const before = (await sitesOf(run, orgA)).length;
      expect(await fails(run(`select public.mg_approve_site_request('${id}')`))).toMatch(/DUPLICATE_SITE/);
      expect((await sitesOf(run, orgA)).length).toBe(before);
      expect((await request(run, id)).status).toBe("pending");
      // the Ministry can still correct the name and approve, or decline
      await run(`select public.mg_approve_site_request('${id}', '{"name":"Race Pit East"}'::jsonb)`);
      expect((await request(run, id)).status).toBe("approved");
    });
  });
});

describe("company requests are validated up front", () => {
  test("a position outside Liberia is refused when the company asks, so every request can be approved", async () => {
    await world(async (run, { orgA }) => {
      expect(await fails(run(REQ(orgA, "Abroad", "Bomi", "51.5", "-0.12")))).toMatch(/INVALID_POSITION.*outside Liberia/);
      expect(await fails(run(REQ(orgA, "Nigeria side", "Bomi", "6.9", "10.9")))).toMatch(/INVALID_POSITION.*outside Liberia/);
      expect(await fails(run(`select public.mg_request_site('${orgA}', 'One axis', 'Bomi', null, null, null, 6.9, null, null)`))).toMatch(/INVALID_POSITION/);
      await run(REQ(orgA, "Edge south-west", "Bomi", "4.3", "-11.6"));
      await run(REQ(orgA, "Edge north-east", "Bomi", "8.6", "-7.3"));
      await run(`select public.mg_request_site('${orgA}', 'No position', 'Bomi', null, null, null, null, null, null)`);
    });
  });

  test("a request for a site the company already has is refused; a still-pending identical request is returned, not duplicated", async () => {
    await world(async (run, { orgA }) => {
      await as(run, f.admin);
      const code = String((await run(`insert into public.sites (name, operator_name, county, created_by, mineral_type) values ('Existing Pit', 'AgriLib Mining', 'Bomi', '${f.admin}', 'Gold') returning code`))[0].code);
      await as(run, XA);
      const m = await fails(run(REQ(orgA, "existing  PIT", "Bomi")));
      expect(m).toMatch(/DUPLICATE_SITE/);
      expect(m).toContain(code);
      await run(REQ(orgA, "Existing Pit", "Bong")); // another county is another site
      const a = idOf(await run(REQ(orgA, "Pending Pit")));
      expect(idOf(await run(REQ(orgA, "pending pit")))).toBe(a);
      // same rule as the duplicate guard: spacing and punctuation are ignored ...
      expect(idOf(await run(REQ(orgA, "  PENDING   pit! ")))).toBe(a);
      // ... but the same name in another county is a different request
      const other = idOf(await run(REQ(orgA, "Pending Pit", "Bong")));
      expect(other).not.toBe(a);
      expect(idOf(await run(REQ(orgA, "pending-pit", "bong")))).toBe(other);
    });
  });
});

describe("rollout safety", () => {
  const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

  test("applying 0068 twice changes nothing (idempotent) and leaves the legacy decide function untouched", async () => {
    const db = await getDb();
    const sql = read("supabase/migrations/0068_atomic_site_approval.sql");
    const snapshot = async () =>
      (await db.query<{ h: string }>(
        `select md5(string_agg(pg_get_functiondef(p.oid), '|' order by p.proname)) as h from pg_proc p
          where p.pronamespace = 'public'::regnamespace and p.proname in ('mg_approve_site_request','mg_sites_duplicate_guard','mg_request_site','mg_decide_site_request')`,
      )).rows[0].h;
    const decide = async () =>
      (await db.query<{ h: string }>(`select md5(pg_get_functiondef('public.mg_decide_site_request(uuid,text,text,uuid)'::regprocedure)) as h`)).rows[0].h;
    const decideBefore = await decide();
    try {
      await db.exec(sql);
      const once = await snapshot();
      await db.exec(sql);
      expect(await snapshot()).toBe(once);
      expect(await decide()).toBe(decideBefore);
      const idx = await db.query(`select 1 from pg_indexes where indexname = 'sites_company_name_county_uq'`);
      expect(idx.rows.length).toBe(1);
      const trg = await db.query(`select 1 from pg_trigger where tgname = 'sites_org_duplicate_guard' and tgrelid = 'public.sites'::regclass`);
      expect(trg.rows.length).toBe(1);
    } finally {
      // 0069 replaces mg_approve_site_request again: leave the database in its final state for the files that run after this one
      await db.exec(read("supabase/migrations/0069_request_note_not_on_site.sql"));
    }
  });

  test("the trigger fires AFTER the company is bound and the county is canonical (trigger name order)", async () => {
    const db = await getDb();
    const names = (await db.query<{ n: string }>(`select tgname as n from pg_trigger where tgrelid = 'public.sites'::regclass and not tgisinternal and (tgtype & 2) = 2 and (tgtype & 4) = 4 order by tgname`)).rows.map((r) => r.n);
    expect(names.indexOf("sites_org_duplicate_guard")).toBeGreaterThan(names.indexOf("sites_org"));
    expect(names.indexOf("sites_org_duplicate_guard")).toBeGreaterThan(names.indexOf("sites_code_guard"));
  });

  test("the rollback script exists, removes the new objects and restores the 0065 request function", () => {
    const r = read("supabase/maintenance/rollback_0068_atomic_site_approval.sql");
    expect(r).toContain("drop function if exists public.mg_approve_site_request(uuid, jsonb, text)");
    expect(r).toContain("drop index if exists public.sites_company_name_county_uq");
    expect(r).toContain("create or replace function public.mg_request_site(");
    expect(r).not.toContain("outside Liberia"); // the 0065 body, without the 0068 checks
  });

  test("0069 is idempotent, has a rollback, and only changes the approve function and the copied notes", async () => {
    const db = await getDb();
    const sql = read("supabase/migrations/0069_request_note_not_on_site.sql");
    const fn = async () =>
      (await db.query<{ h: string }>(`select md5(pg_get_functiondef('public.mg_approve_site_request(uuid,jsonb,text)'::regprocedure)) as h`)).rows[0].h;
    const other = async () =>
      (await db.query<{ h: string }>(
        `select md5(string_agg(pg_get_functiondef(p.oid), '|' order by p.proname)) as h from pg_proc p
          where p.pronamespace = 'public'::regnamespace and p.proname in ('mg_sites_duplicate_guard','mg_request_site','mg_decide_site_request')`,
      )).rows[0].h;
    const before = await fn();
    const otherBefore = await other();
    await db.exec(sql);
    await db.exec(sql);
    expect(await fn()).toBe(before);
    expect(await other()).toBe(otherBefore);
    const r = read("supabase/maintenance/rollback_0069_request_note_not_on_site.sql");
    expect(r).toContain("create or replace function public.mg_approve_site_request(");
    expect(r).toContain("else q.notes end"); // the 0068 behaviour it restores
    expect(sql).not.toContain("else q.notes end");
    expect(sql).not.toMatch(/\bdrop\b|\btruncate\b|\bdelete from\b/i);
  });

  test("the app approves through the one database call and shows the database's own sentences", () => {
    const b = read("src/lib/backend.ts");
    expect(b).toContain('supabase.rpc("mg_approve_site_request"');
    expect(b).toContain("siteWriteError");
    const page = read("src/pages/SiteRequests.tsx");
    expect(page).toContain("ApproveDialog");
    expect(page).toContain("Review and approve");
    expect(page).not.toContain("api.sites.create");
    expect(read("src/pages/operate/OperatorSiteRequests.tsx")).toContain("parsePositionInput");
  });
});

describe("the company's request note stays on the request (migration 0069)", () => {
  test("approval does not copy the request note to the site; the Ministry's own site note is stored only when typed", async () => {
    await world(async (run, { orgA }) => {
      const a = idOf(await run(`select public.mg_request_site('${orgA}', 'Note Pit A', 'Bomi', null, null, 'Gold', 6.9, -10.9, 'Please register this site') as id`));
      const b = idOf(await run(`select public.mg_request_site('${orgA}', 'Note Pit B', 'Bomi', null, null, 'Gold', null, null, 'Please register this too') as id`));
      await as(run, f.admin);
      const siteA = String((await run(`select public.mg_approve_site_request('${a}') as s`))[0].s);
      const siteB = String((await run(`select public.mg_approve_site_request('${b}', '{"notes":"Licence NL-2291 verified on 3 Dec"}'::jsonb) as s`))[0].s);
      const notes = async (id: string) => (await run(`select notes from public.sites where id = '${id}'`))[0].notes;
      expect(await notes(siteA)).toBeNull();
      expect(await notes(siteB)).toBe("Licence NL-2291 verified on 3 Dec");
      // the request keeps the company's message (its card still shows it) and is not reported as "changed"
      const qa = (await run(`select notes, decision_note from public.site_registration_requests where id = '${a}'`))[0];
      expect(qa).toEqual({ notes: "Please register this site", decision_note: null });
      const qb = (await run(`select notes, decision_note from public.site_registration_requests where id = '${b}'`))[0];
      expect(qb).toEqual({ notes: "Please register this too", decision_note: null });
      // an over-long site note is still refused and nothing is created
      const c = idOf(await (async () => { await as(run, XA); return run(REQ(orgA, "Note Pit C")); })());
      await as(run, f.admin);
      expect(await fails(run(`select public.mg_approve_site_request('${c}', '{"notes":"${"n".repeat(1001)}"}'::jsonb)`))).toMatch(/INVALID_TEXT/);
      expect((await run(`select status from public.site_registration_requests where id = '${c}'`))[0].status).toBe("pending");
    });
  });

  test("the one-time cleanup clears only site notes that are exact copies of their request's note", async () => {
    await world(async (run, { orgA }) => {
      const ids: string[] = [];
      for (const [name, note] of [["Copy Pit", "Please register this site"], ["Edited Pit", "Please register this too"], ["Own Pit", "Dry season access only"]] as const) {
        ids.push(idOf(await run(`select public.mg_request_site('${orgA}', '${name}', 'Bomi', null, null, 'Gold', null, null, '${note}') as id`)));
      }
      await as(run, f.admin);
      const sites: string[] = [];
      for (const id of ids) sites.push(String((await run(`select public.mg_approve_site_request('${id}') as s`))[0].s));
      const direct = String((await run(`insert into public.sites (name, operator_name, county, notes, created_by, mineral_type) values ('Direct Pit', 'AgriLib Mining', 'Bomi', 'Registered directly', '${f.admin}', 'Gold') returning id`))[0].id);
      // reproduce what 0068 and the earlier app did: the request note copied to the site, and one copy edited afterwards by the Ministry
      await run("reset role");
      await run(`update public.sites s set notes = r.notes from public.site_registration_requests r where r.site_id = s.id and s.id = any(array['${sites.join("','")}']::uuid[])`);
      await run(`update public.sites set notes = 'Please register this too - checked on site' where id = '${sites[1]}'`);
      await run(`update public.sites set notes = 'Dry season access only' where id = '${sites[2]}'`); // same wording as its request: indistinguishable from a copy
      const cleanup = readFileSync(join(ROOT, "supabase/migrations/0069_request_note_not_on_site.sql"), "utf8").split("-- B ----")[1].replace(/-+\n/, "").replace(/\ncommit;\s*$/, "");
      expect(cleanup).toContain("update public.sites s");
      await run(cleanup);
      await run(cleanup); // a second run finds nothing to clear
      const notes = async (id: string) => (await run(`select notes from public.sites where id = '${id}'`))[0].notes;
      expect(await notes(sites[0])).toBeNull(); // exact copy: cleared
      expect(await notes(sites[1])).toBe("Please register this too - checked on site"); // edited by the Ministry: kept
      expect(await notes(sites[2])).toBeNull(); // a note with exactly the request's wording cannot be told from a copy, so it is cleared too
      expect(await notes(direct)).toBe("Registered directly"); // no request: never touched
      const reqNotes = await run(`select notes from public.site_registration_requests where id = any(array['${ids.join("','")}']::uuid[]) order by notes`);
      expect(reqNotes.map((r) => r.notes)).toEqual(["Dry season access only", "Please register this site", "Please register this too"]); // requests keep their notes
    });
  });
});

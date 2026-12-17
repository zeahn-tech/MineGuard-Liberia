// ---------------------------------------------------------------------------
// Migration 0111 — licence EXPIRY: who records it, the guard, the audit trail, and the 30-day warning.
// Real Postgres (PGlite) on a PRIVATE database built from every migration (other test files rewind the shared one).
// ---------------------------------------------------------------------------
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { IDS, MIGRATIONS, PLATFORM_STUB, SEED_SQL, type Row } from "./helpers/pglite-db";

type Runner = (sql: string, params?: unknown[]) => Promise<Row[]>;
const REG = "cccccccc-1000-4000-8000-0000000000a1"; // company registrar
const CA = "cccccccc-1000-4000-8000-0000000000b1";  // company administrator of AgriLib Mining
const DAY = 86400000;

let db: PGlite;
beforeAll(async () => {
  db = new PGlite({ extensions: { pgcrypto, pg_trgm } });
  await db.exec(PLATFORM_STUB);
  for (const file of MIGRATIONS) await db.exec(readFileSync(join(import.meta.dir, "..", "supabase", "migrations", file), "utf8"));
  await db.exec(SEED_SQL);
}, 120000);

async function runIn(sql: string, params?: unknown[]): Promise<Row[]> {
  const head = sql.trim().replace(/;+\s*$/, "").split(/\s/)[0]?.toUpperCase();
  if (head && ["BEGIN", "COMMIT", "ROLLBACK", "SET", "RESET"].includes(head)) { await db.exec(sql); return []; }
  await db.exec("savepoint mg_sp");
  try { const r = await db.query(sql, params); await db.exec("release savepoint mg_sp"); return r.rows as Row[]; }
  catch (e) { await db.exec("rollback to savepoint mg_sp").catch(() => {}); throw e; }
}
async function world<T>(fn: (run: Runner, org: string) => Promise<T>): Promise<T> {
  await db.exec("begin");
  try {
    const run: Runner = runIn;
    await run(`insert into auth.users (id, email, raw_user_meta_data) values
      ('${REG}','reg@expiry.test','{"name":"Rita Registrar"}'), ('${CA}','ca@expiry.test','{"name":"Carl Admin"}')`);
    const org = (await run("select id from public.organizations where name = 'AgriLib Mining'"))[0].id as string;
    await run(`update public.profiles set role = 'registrar', profile_complete = true where id = '${REG}'`);
    await run(`insert into public.organization_members (organization_id, user_id, org_role, status) values ('${org}', '${CA}', 'company_admin', 'active')`);
    await run("set local role authenticated");
    const out = await fn(run, org);
    await db.exec("rollback");
    return out;
  } catch (e) { await db.exec("rollback").catch(() => {}); throw e; }
}
const as = (run: Runner, uid: string) => run(`select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true)`);
async function fails(p: Promise<unknown>): Promise<string> { try { await p; } catch (e) { return String((e as Error).message); } return ""; }
const iso = (offsetDays: number) => new Date(Date.now() + offsetDays * DAY).toISOString().slice(0, 10);
const set = (run: Runner, org: string, date: string | null, reason: string | null = null) =>
  run("select public.mg_set_licence_expiry($1, $2::date, $3)", [org, date, reason]);
const expiry = async (run: Runner, org: string) => {
  await as(run, IDS.admin); // not every role that may SET the date may read the organizations table
  return (await run("select to_char(licence_expires_on,'YYYY-MM-DD') as d from public.organizations where id = $1", [org]))[0].d as string | null;
};
const notes = async (run: Runner, like: string) =>
  run("select user_id, severity, title from public.notifications where source_key like $1 order by user_id", [like]);

describe("who may record an expiry date", () => {
  test("the Ministry administrator, the registrar and the supervisor can; inspectors, company staff and guests cannot", async () => {
    await world(async (run, org) => {
      await as(run, IDS.admin); await set(run, org, iso(200));
      expect(await expiry(run, org)).toBe(iso(200));
      await as(run, REG); await set(run, org, iso(300), "licence renewed early");
      expect(await expiry(run, org)).toBe(iso(300));
      await as(run, IDS.national); await set(run, org, iso(400), "registrar corrected the year");
      expect(await expiry(run, org)).toBe(iso(400));
      for (const uid of [IDS.county, IDS.opA, CA, IDS.guest]) {
        await as(run, uid);
        const msg = await fails(set(run, org, iso(10), "should not work"));
        expect([uid, msg.slice(0, 40)]).toEqual([uid, expect.stringContaining("FORBIDDEN")]);
      }
      expect(await expiry(run, org)).toBe(iso(400));
    });
  });

  test("an expiry date needs a licence number; a change needs a reason; the date must be plausible", async () => {
    await world(async (run, org) => {
      await run("reset role");
      const bare = (await run("insert into public.organizations (name, status) values ('No Licence Co', 'approved') returning id"))[0].id as string;
      await run("set local role authenticated"); await as(run, IDS.admin);
      expect(await fails(set(run, bare, iso(100)))).toContain("NO_LICENCE");
      await set(run, org, iso(100)); // first entry: no reason needed
      expect(await fails(set(run, org, iso(120)))).toContain("REASON_REQUIRED");
      expect(await fails(set(run, org, null, "x"))).toContain("REASON_REQUIRED");
      expect(await fails(set(run, org, iso(9000), "far too far ahead"))).toContain("INVALID_DATE");
      expect(await fails(set(run, org, iso(-4000), "far too far back"))).toContain("INVALID_DATE");
      await set(run, org, null, "licence withdrawn pending review");
      expect(await expiry(run, org)).toBeNull();
    });
  });

  test("the date cannot be written around the function, but owner scripts are not blocked", async () => {
    await world(async (run, org) => {
      await as(run, IDS.admin);
      expect(await fails(run("update public.organizations set licence_expires_on = $2::date where id = $1", [org, iso(50)]))).toContain("FORBIDDEN");
      await run("reset role");
      await run("select set_config('request.jwt.claims', '', true)");
      await run("update public.organizations set licence_expires_on = $2::date where id = $1", [org, iso(50)]);
      expect(await expiry(run, org)).toBe(iso(50));
    });
  });

  test("every change is audited with who, from, to and why", async () => {
    await world(async (run, org) => {
      await as(run, REG); await set(run, org, iso(60));
      await set(run, org, iso(90), "renewal certificate received");
      await run("reset role");
      const rows = await run("select summary, details from public.audit_log where entity_type = 'organization' and entity_id = $1 and action = 'organization.licence_expiry' order by details->>'after'", [org]);
      expect(rows.length).toBe(2);
      expect(String((rows[1] as { summary: string }).summary)).toContain("changed from " + iso(60) + " to " + iso(90));
      expect(JSON.stringify((rows[1] as { details: unknown }).details)).toContain("renewal certificate received");
    });
  });
});

describe("the 30-day warning", () => {
  test("the window: 31 days out is valid; 30 days, the last valid day and 1 day ago are warning/warning/expired", async () => {
    await world(async (run) => {
      await run("reset role"); // the helpers are internal: not callable by clients, so call them as the owner
      const st = async (d: number) => (await run("select public.mg_licence_expiry_state($1::date) as s", [iso(d)]))[0].s;
      expect(await run("select public.mg_licence_warn_days() as n")).toEqual([{ n: 30 }]);
      expect(await st(31)).toBe("valid");
      expect(await st(30)).toBe("expiring_soon");
      expect(await st(0)).toBe("expiring_soon");
      expect(await st(-1)).toBe("expired");
      expect((await run("select public.mg_licence_expiry_state(null) as s"))[0].s).toBe("none");
    });
  });

  test("recording a date inside the window warns the company administrator and the Ministry once; a distant date warns nobody", async () => {
    await world(async (run, org) => {
      await as(run, IDS.admin);
      await set(run, org, iso(200));
      expect((await notes(run, "licence-exp:%")).length).toBe(0);
      await set(run, org, iso(20), "renewal date brought forward");
      await run("reset role");
      const got = await notes(run, "licence-exp:%");
      const ids = got.map((r) => r.user_id);
      expect(ids).toContain(CA);
      expect(ids).toContain(IDS.admin);
      expect(ids).toContain(REG);
      expect(got.every((r) => r.severity === "warning")).toBe(true);
      await run("select public.mg_licence_expiry_sweep()"); // the daily job re-running changes nothing
      expect((await notes(run, "licence-exp:%")).length).toBe(got.length);
    });
  });

  test("the sweep warns when the window opens and again, as urgent, after the licence expires", async () => {
    await world(async (run, org) => {
      await run("reset role"); await run("select set_config('request.jwt.claims', '', true)");
      await run("update public.organizations set licence_expires_on = $2::date where id = $1", [org, iso(30)]);
      expect((await run("select public.mg_licence_expiry_sweep() as n"))[0].n).toBeGreaterThanOrEqual(1);
      expect((await notes(run, `licence-exp:${org}:%:soon`)).length).toBeGreaterThan(0);
      await run("update public.organizations set licence_expires_on = $2::date where id = $1", [org, iso(-1)]);
      await run("select public.mg_licence_expiry_sweep()");
      const exp = await notes(run, `licence-exp:${org}:%:expired`);
      expect(exp.length).toBeGreaterThan(0);
      expect(exp.every((r) => r.severity === "urgent")).toBe(true);
    });
  });
});

describe("what each side sees", () => {
  test("the company administrator's status keeps its old keys and adds the expiry", async () => {
    await world(async (run, org) => {
      await run("reset role"); await run("select set_config('request.jwt.claims', '', true)");
      await run("update public.organizations set licence_expires_on = $2::date where id = $1", [org, iso(12)]);
      await run("set local role authenticated"); await as(run, CA);
      const s = (await run("select public.mg_company_licence_status() as s"))[0].s as Record<string, unknown>;
      expect(s.has_licence).toBe(true);
      expect(s.state).toBe("licensed");
      expect(s.expires_on).toBe(iso(12));
      expect(s.expiry_state).toBe("expiring_soon");
      expect(s.expiry_days_left).toBe(12);
    });
  });

  test("the register lists expired first, then expiring soon, then not recorded, then valid; only the three roles can read it", async () => {
    await world(async (run, org) => {
      await run("reset role"); await run("select set_config('request.jwt.claims', '', true)");
      await run("update public.organizations set licence_expires_on = $2::date where id = $1", [org, iso(-3)]);
      await run("set local role authenticated"); await as(run, REG);
      const list = (await run("select public.mg_licence_expiry_list() as l"))[0].l as { name: string; state: string }[];
      expect(list.find((r) => r.name === "AgriLib Mining")?.state).toBe("expired");
      const order = list.map((r) => r.state);
      const rank = { expired: 0, expiring_soon: 1, none: 2, valid: 3 } as Record<string, number>;
      expect(order.map((s) => rank[s])).toEqual([...order.map((s) => rank[s])].sort((a, b) => a - b));
      for (const uid of [IDS.county, IDS.opA, CA]) {
        await as(run, uid);
        expect(await fails(run("select public.mg_licence_expiry_list()"))).toContain("FORBIDDEN");
      }
    });
  });

  test("helpers and the sweep are not callable by clients", async () => {
    for (const fn of ["mg_licence_expiry_notify(uuid)", "mg_licence_expiry_sweep()", "mg_licence_expiry_state(date)", "mg_licence_warn_days()", "mg_guard_licence_expiry()"]) {
      const r = await db.query(`select has_function_privilege('authenticated', 'public.${fn}', 'EXECUTE') as a, has_function_privilege('anon', 'public.${fn}', 'EXECUTE') as b`);
      expect(r.rows[0]).toEqual({ a: false, b: false });
    }
  });
});

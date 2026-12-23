// ---------------------------------------------------------------------------
// Migration 0109 — who reviews a JSA and who is approved automatically. Real Postgres (PGlite).
// Owner rule: company administrators, site managers, safety officers and (company) supervisors approve;
// JSAs written by a company administrator, site manager or safety officer are approved automatically;
// a supervisor's own JSA is not. Emergency-contact authority must be exactly what it was.
// ---------------------------------------------------------------------------
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { ADD_JSA_PHOTOS_SQL, IDS, MIGRATIONS, PLATFORM_STUB, SEED_SQL, type Row } from "./helpers/pglite-db";

type Runner = (sql: string, params?: unknown[]) => Promise<Row[]>;
const f = IDS;
const XA = "bbbbbbbb-0000-4000-8000-0000000000a1"; // company administrator
const SM = "bbbbbbbb-0000-4000-8000-0000000000b1"; // site manager (assigned)
const WK = "bbbbbbbb-0000-4000-8000-0000000000c1"; // worker (assigned)
const SU = "bbbbbbbb-0000-4000-8000-0000000000d1"; // company supervisor (assigned)
const SU2 = "bbbbbbbb-0000-4000-8000-0000000000e1"; // company supervisor (NOT assigned to the site)

// A PRIVATE database: other test files rewind functions and constraints on the shared one (they re-run older
// migrations), and this file is about the final state of the JSA predicates after every migration.
let db: PGlite;
beforeAll(async () => {
  db = new PGlite({ extensions: { pgcrypto, pg_trgm } });
  await db.exec(PLATFORM_STUB);
  for (const file of MIGRATIONS) await db.exec(readFileSync(join(import.meta.dir, "..", "supabase", "migrations", file), "utf8"));
  await db.exec(SEED_SQL);
}, 120000);

/** Every statement in its own savepoint, so an expected refusal does not poison the transaction. */
async function runIn(sql: string, params?: unknown[]): Promise<Row[]> {
  const head = sql.trim().replace(/;+\s*$/, "").split(/\s/)[0]?.toUpperCase();
  if (head && ["BEGIN", "COMMIT", "ROLLBACK", "SET", "RESET"].includes(head)) { await db.exec(sql); return []; }
  await db.exec("savepoint mg_sp");
  try { const r = await db.query(sql, params); await db.exec("release savepoint mg_sp"); return r.rows as Row[]; }
  catch (e) { await db.exec("rollback to savepoint mg_sp").catch(() => {}); throw e; }
}
async function withRole<T>(fn: (run: Runner) => Promise<T>): Promise<T> {
  await db.exec("begin");
  try { const out = await fn(runIn); await db.exec("rollback"); return out; }
  catch (e) { await db.exec("rollback").catch(() => {}); throw e; }
}
const getDb = async () => db;

const as = (run: Runner, uid: string) => run(`select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true)`);
async function fails(p: Promise<unknown>): Promise<string> {
  try { await p; } catch (e) { return String((e as Error).message); }
  return "";
}

async function world<T>(fn: (run: Runner, c: { siteA: string; orgA: string }) => Promise<T>) {
  return withRole(async (run) => {
    await run(`insert into auth.users (id, email, raw_user_meta_data) values
      ('${XA}','xa@roles.test','{"name":"Xavier Admin"}'), ('${SM}','sm@roles.test','{"name":"Sia Manager"}'),
      ('${WK}','wk@roles.test','{"name":"Wale Worker"}'), ('${SU}','su@roles.test','{"name":"Sam Supervisor"}'),
      ('${SU2}','su2@roles.test','{"name":"Sue Supervisor"}')`);
    const orgA = (await run("select id from public.organizations where name = 'AgriLib Mining'"))[0].id as string;
    await run(`update public.sites set organization_id = '${orgA}' where id = '${f.siteA}'`);
    // Members and assignments are inserted directly (as the table owner): other test files leave the shared
    // database with older invitation functions, and this file is about the JSA predicates, not onboarding.
    const roles: [string, string][] = [[XA, "company_admin"], [SM, "site_manager"], [WK, "worker"], [SU, "supervisor"], [SU2, "supervisor"]];
    for (const [uid, role] of roles) {
      await run(`insert into public.organization_members (organization_id, user_id, org_role, status) values ('${orgA}', '${uid}', '${role}', 'active')`);
    }
    for (const uid of [SM, WK, SU]) { // SU2 is deliberately left unassigned
      await run(`insert into public.site_assignments (user_id, site_id) values ('${uid}', '${f.siteA}')`);
    }
    await run("set local role authenticated");
    await as(run, f.admin);
    return fn(run, { siteA: f.siteA, orgA });
  });
}

const H = [{ hazard: "Fall from bench edge", risk_level: "high", control: "Barricade the edge" }];
let n = 0;
const save = (run: Runner, site: string) =>
  run("select public.mg_jsa_save($1,$2,$3,$4::jsonb,$5::jsonb,$6,$7,$8) as id", [
    site, "Inspect the bench edge before drilling", "2026-11-07", JSON.stringify(H), JSON.stringify(["ref:ppe:hard-hat"]),
    `roles-key-${++n}-${Math.random()}`, "Pit 3", null,
  ]).then((r) => r[0].id as string);
const submit = async (run: Runner, uid: string, site: string) => {
  await as(run, uid);
  const id = await save(run, site);
  await run(ADD_JSA_PHOTOS_SQL, [id]);
  const out = (await run("select public.mg_jsa_submit($1) as r", [id]))[0].r as { status: string; auto_approved: boolean };
  return { id, ...out };
};
const status = async (run: Runner, id: string) =>
  (await run("select status, auto_approved, reviewed_by from public.job_safety_analyses where id = $1", [id]))[0] as
    { status: string; auto_approved: boolean; reviewed_by: string | null };

describe("who may approve", () => {
  test("a supervisor assigned to the site approves a worker's JSA", async () => {
    await world(async (run, c) => {
      const { id, status: st } = await submit(run, WK, c.siteA);
      expect(st).toBe("submitted");
      await as(run, SU);
      await run("select public.mg_jsa_review($1,'approve','APPROVE',null)", [id]);
      expect((await status(run, id)).status).toBe("approved");
      expect((await status(run, id)).auto_approved).toBe(false);
    });
  });

  test("a supervisor NOT assigned to the site cannot approve", async () => {
    await world(async (run, c) => {
      const { id } = await submit(run, WK, c.siteA);
      await as(run, SU2);
      expect(await fails(run("select public.mg_jsa_review($1,'approve','APPROVE',null)", [id]))).toContain("FORBIDDEN");
      await as(run, XA); // the unassigned supervisor cannot even read it, so check as the administrator
      expect((await status(run, id)).status).toBe("submitted");
    });
  });

  test("a worker still cannot approve; a supervisor cannot approve their own JSA", async () => {
    await world(async (run, c) => {
      const w = await submit(run, SM, c.siteA); // approved automatically; use a fresh worker JSA instead
      expect(w.status).toBe("approved");
      const mine = await submit(run, SU, c.siteA);
      expect(mine.status).toBe("submitted"); // supervisors are NOT auto-approved
      await as(run, SU);
      expect(await fails(run("select public.mg_jsa_review($1,'approve','APPROVE',null)", [mine.id]))).toContain("FORBIDDEN");
      const wk = await submit(run, WK, c.siteA);
      await as(run, WK);
      expect(await fails(run("select public.mg_jsa_review($1,'approve','APPROVE',null)", [wk.id]))).toContain("FORBIDDEN");
    });
  });

  test("someone else (the site manager) can approve the supervisor's JSA", async () => {
    await world(async (run, c) => {
      const mine = await submit(run, SU, c.siteA);
      await as(run, SM);
      await run("select public.mg_jsa_review($1,'approve','APPROVE',null)", [mine.id]);
      expect((await status(run, mine.id)).status).toBe("approved");
    });
  });
});

describe("who is approved automatically", () => {
  test("a company administrator's JSA is approved on submit and says so", async () => {
    await world(async (run, c) => {
      const r = await submit(run, XA, c.siteA);
      expect(r.status).toBe("approved");
      expect(r.auto_approved).toBe(true);
      expect((await status(run, r.id)).reviewed_by).toBe(XA);
    });
  });

  test("a site manager's JSA is still approved on submit; a worker's and a supervisor's are not", async () => {
    await world(async (run, c) => {
      expect((await submit(run, SM, c.siteA)).status).toBe("approved");
      expect((await submit(run, WK, c.siteA)).status).toBe("submitted");
      expect((await submit(run, SU, c.siteA)).status).toBe("submitted");
    });
  });
});

describe("nothing else moved", () => {
  test("a supervisor does NOT gain emergency-contact authority; the site manager and administrator keep it", async () => {
    await world(async (run, c) => {
      const can = async (uid: string) => { await as(run, uid); return (await run("select public.mg_can_manage_emergency_contacts($1,$2) as ok", [c.orgA, c.siteA]))[0].ok as boolean; };
      expect(await can(SU)).toBe(false);
      expect(await can(WK)).toBe(false);
      expect(await can(SM)).toBe(true);
      expect(await can(XA)).toBe(true);
    });
  });

  test("the new helper functions are not callable by clients (the pinned allowlist is unchanged)", async () => {
    const db = await getDb();
    for (const fn of ["mg_jsa_auto_approves(uuid)", "mg_is_site_safety_authority(uuid)"]) {
      const r = await db.query(`select has_function_privilege('authenticated', 'public.${fn}', 'EXECUTE') as ok, has_function_privilege('anon', 'public.${fn}', 'EXECUTE') as anon_ok`);
      expect((r.rows[0] as { ok: boolean; anon_ok: boolean }).ok).toBe(false);
      expect((r.rows[0] as { ok: boolean; anon_ok: boolean }).anon_ok).toBe(false);
    }
  });
});

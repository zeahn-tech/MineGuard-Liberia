// ---------------------------------------------------------------------------
// Migration 0112 — scheduled exports by email: who may schedule what, the run-time maths, the claim/build/report cycle,
// and that clients can never reach the server-side functions or the table. Real Postgres (PGlite), private database.
// ---------------------------------------------------------------------------
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { IDS, MIGRATIONS, PLATFORM_STUB, SEED_SQL, type Row } from "./helpers/pglite-db";

type Runner = (sql: string, params?: unknown[]) => Promise<Row[]>;
const REG = "dddddddd-1000-4000-8000-0000000000a1"; // registrar
const SUP = "dddddddd-1000-4000-8000-0000000000b1"; // supervisor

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
async function world<T>(fn: (run: Runner) => Promise<T>): Promise<T> {
  await db.exec("begin");
  try {
    await runIn(`insert into auth.users (id, email, raw_user_meta_data) values
      ('${REG}','reg@export.test','{"name":"Rita Registrar"}'), ('${SUP}','sup@export.test','{"name":"Sam Supervisor"}')`);
    await runIn(`update public.profiles set role = 'registrar', profile_complete = true where id = '${REG}'`);
    await runIn(`update public.profiles set role = 'supervisor', profile_complete = true where id = '${SUP}'`);
    await runIn("set local role authenticated");
    const out = await fn(runIn);
    await db.exec("rollback");
    return out;
  } catch (e) { await db.exec("rollback").catch(() => {}); throw e; }
}
const as = (run: Runner, uid: string) => run(`select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true)`);
const owner = async (run: Runner) => { await run("reset role"); await run("select set_config('request.jwt.claims', '', true)"); };
const service = async (run: Runner) => { await run("reset role"); await run("set local role service_role"); };
async function fails(p: Promise<unknown>): Promise<string> { try { await p; } catch (e) { return String((e as Error).message); } return ""; }
const save = (run: Runner, report: string, freq: string, weekday: number | null, monthDay: number | null) =>
  run("select public.mg_export_schedule_save($1,$2,$3,$4) as id", [report, freq, weekday, monthDay]).then((r) => r[0].id as string);
const mine = async (run: Runner) => (await run("select public.mg_export_schedules_mine() as s"))[0].s as Record<string, unknown>[];

describe("who may schedule which report", () => {
  test("the administrator both; the registrar and supervisor only the licence register; inspectors, company staff and guests nothing", async () => {
    await world(async (run) => {
      await as(run, IDS.admin);
      await save(run, "company_oversight", "weekly", 1, null);
      await save(run, "licence_expiry", "monthly", null, 5);
      for (const uid of [REG, SUP]) {
        await as(run, uid);
        await save(run, "licence_expiry", "weekly", 3, null);
        expect(await fails(save(run, "company_oversight", "weekly", 3, null))).toContain("FORBIDDEN");
      }
      for (const uid of [IDS.county, IDS.opA, IDS.guest]) {
        await as(run, uid);
        expect(await fails(save(run, "licence_expiry", "weekly", 2, null))).toContain("FORBIDDEN");
        expect(await fails(save(run, "company_oversight", "weekly", 2, null))).toContain("FORBIDDEN");
      }
    });
  });

  test("shape rules, duplicates, and at most five per person", async () => {
    await world(async (run) => {
      await as(run, IDS.admin);
      expect(await fails(save(run, "company_oversight", "daily", null, null))).toContain("INVALID");
      expect(await fails(save(run, "company_oversight", "weekly", 9, null))).toContain("INVALID");
      expect(await fails(save(run, "company_oversight", "monthly", null, 31))).toContain("INVALID");
      await save(run, "company_oversight", "weekly", 1, null);
      expect(await fails(save(run, "company_oversight", "weekly", 1, null))).toContain("DUPLICATE");
      for (const d of [2, 3, 4, 5]) await save(run, "company_oversight", "weekly", d, null);
      expect(await fails(save(run, "licence_expiry", "weekly", 1, null))).toContain("LIMIT");
    });
  });

  test("people see and change only their own schedules", async () => {
    await world(async (run) => {
      await as(run, IDS.admin);
      const a = await save(run, "company_oversight", "weekly", 1, null);
      await as(run, REG);
      expect((await mine(run)).length).toBe(0);
      expect(await fails(run("select public.mg_export_schedule_delete($1)", [a]))).toContain("NOT_FOUND");
      expect(await fails(run("select public.mg_export_schedule_set_enabled($1, false)", [a]))).toContain("NOT_FOUND");
      await as(run, IDS.admin);
      expect((await mine(run)).length).toBe(1);
      await run("select public.mg_export_schedule_set_enabled($1, false)", [a]);
      expect((await mine(run))[0].enabled).toBe(false);
      await run("select public.mg_export_schedule_delete($1)", [a]);
      expect((await mine(run)).length).toBe(0);
      await owner(run);
      const log = await run("select action from public.audit_log where entity_type = 'export_schedule' order by action");
      expect(log.map((r) => r.action)).toEqual(["export_schedule.create", "export_schedule.delete"]);
    });
  });
});

describe("run times (06:00 UTC, strictly after now)", () => {
  const next = async (run: Runner, f: string, wd: number | null, md: number | null, from: string) =>
    (await run("select to_char(public.mg_export_next_run($1,$2,$3,$4::timestamptz) at time zone 'utc', 'YYYY-MM-DD HH24:MI') as t", [f, wd, md, from]))[0].t;
  test("weekly: the next chosen weekday; today only if 06:00 has not passed", async () => {
    await world(async (run) => {
      await owner(run);
      // 2026-12-17 is a Thursday (isodow 4)
      expect(await next(run, "weekly", 4, null, "2026-12-17T05:59:00Z")).toBe("2026-12-17 06:00");
      expect(await next(run, "weekly", 4, null, "2026-12-17T06:00:00Z")).toBe("2026-12-24 06:00");
      expect(await next(run, "weekly", 1, null, "2026-12-17T12:00:00Z")).toBe("2026-12-21 06:00");
      expect(await next(run, "weekly", 7, null, "2026-12-17T12:00:00Z")).toBe("2026-12-20 06:00");
    });
  });
  test("monthly: this month if still ahead, else next month, across the year end", async () => {
    await world(async (run) => {
      await owner(run);
      expect(await next(run, "monthly", null, 20, "2026-12-17T12:00:00Z")).toBe("2026-12-20 06:00");
      expect(await next(run, "monthly", null, 17, "2026-12-17T12:00:00Z")).toBe("2027-01-17 06:00");
      expect(await next(run, "monthly", null, 1, "2026-12-17T12:00:00Z")).toBe("2027-01-01 06:00");
      expect(await next(run, "monthly", null, 28, "2027-02-10T00:00:00Z")).toBe("2027-02-28 06:00");
    });
  });
});

describe("the claim, build and report cycle", () => {
  test("a due schedule is claimed once, goes to the owner's own address, and its next run is already advanced", async () => {
    await world(async (run) => {
      await as(run, IDS.admin);
      const id = await save(run, "company_oversight", "weekly", 1, null);
      await owner(run);
      await run("update public.export_schedules set next_run_at = now() - interval '1 minute' where id = $1", [id]);
      await service(run);
      const claimed = (await run("select public.mg_export_claim_due(20) as c"))[0].c as { schedule_id: string; email: string; report: string }[];
      expect(claimed.length).toBe(1);
      expect(claimed[0].schedule_id).toBe(id);
      expect(claimed[0].report).toBe("company_oversight");
      await owner(run);
      const adminEmail = (await run("select email from auth.users where id = $1", [IDS.admin]))[0].email;
      expect(claimed[0].email).toBe(adminEmail);
      const row = (await run("select next_run_at > now() as future, last_status from public.export_schedules where id = $1", [id]))[0];
      expect(row).toEqual({ future: true, last_status: "sending" });
      await service(run);
      expect(((await run("select public.mg_export_claim_due(20) as c"))[0].c as unknown[]).length).toBe(0);
      await run("select public.mg_export_report_result($1, true, null)", [id]);
      await owner(run);
      expect((await run("select last_status from public.export_schedules where id = $1", [id]))[0].last_status).toBe("sent");
      await service(run);
      await run("select public.mg_export_report_result($1, false, 'late result')", [id]); // not 'sending' any more: ignored
      await owner(run);
      expect((await run("select last_status from public.export_schedules where id = $1", [id]))[0].last_status).toBe("sent");
    });
  });

  test("a failed send is recorded with its reason", async () => {
    await world(async (run) => {
      await as(run, REG);
      const id = await save(run, "licence_expiry", "monthly", null, 3);
      await owner(run);
      await run("update public.export_schedules set next_run_at = now() - interval '1 minute' where id = $1", [id]);
      await service(run);
      await run("select public.mg_export_claim_due(5)");
      await run("select public.mg_export_report_result($1, false, 'Mail provider refused the request')", [id]);
      await owner(run);
      expect(await run("select last_status, last_error from public.export_schedules where id = $1", [id])).toEqual([{ last_status: "failed", last_error: "Mail provider refused the request" }]);
    });
  });

  test("the emailed oversight file equals what the administrator sees on screen", async () => {
    await world(async (run) => {
      await as(run, IDS.admin);
      const id = await save(run, "company_oversight", "weekly", 1, null);
      const screen = await run("select name, status, sites, open_actions, overdue_actions, incidents_30d, to_char(last_inspection at time zone 'utc','YYYY-MM-DD') as li from public.mg_company_oversight()");
      expect(screen.length).toBeGreaterThan(0);
      await service(run);
      const built = (await run("select public.mg_export_build($1) as b", [id]))[0].b as { blocked: boolean; columns: string[]; rows: unknown[][]; filename: string };
      expect(built.blocked).toBe(false);
      expect(built.filename).toMatch(/^company-oversight-\d{4}-\d{2}-\d{2}\.csv$/);
      expect(built.columns[0]).toBe("Company");
      expect(built.rows.map((r) => [r[0], r[1], r[2], r[3], r[4], r[5], r[6]])).toEqual(
        screen.map((r) => [r.name, r.status, r.sites, r.open_actions, r.overdue_actions, r.incidents_30d, r.li ?? ""]));
    });
  });

  test("the licence register file lists every licensed company with its date and state", async () => {
    await world(async (run) => {
      await owner(run);
      const org = (await run("select id from public.organizations where name = 'AgriLib Mining'"))[0].id;
      await run("update public.organizations set licence_expires_on = current_date + 10 where id = $1", [org]);
      await as(run, SUP);
      await run("set local role authenticated");
      const id = await save(run, "licence_expiry", "weekly", 2, null);
      await service(run);
      const built = (await run("select public.mg_export_build($1) as b", [id]))[0].b as { columns: string[]; rows: string[][] };
      const row = built.rows.find((r) => r[0] === "AgriLib Mining")!;
      expect(row[4]).toBe("expiring_soon");
      expect(row[5]).toBe("10");
      expect(built.columns).toContain("Last valid day");
    });
  });

  test("if the owner loses the right (or the account), the run is blocked and the schedule switches itself off", async () => {
    await world(async (run) => {
      await as(run, SUP);
      const id = await save(run, "licence_expiry", "weekly", 5, null);
      await owner(run);
      await run("update public.profiles set role = 'inspector' where id = $1", [SUP]);
      await service(run);
      const built = (await run("select public.mg_export_build($1) as b", [id]))[0].b as { blocked: boolean };
      expect(built.blocked).toBe(true);
      await owner(run);
      expect(await run("select enabled, last_status from public.export_schedules where id = $1", [id])).toEqual([{ enabled: false, last_status: "blocked" }]);
    });
  });
});

describe("the boundary", () => {
  test("clients have no table access and cannot call the server-side functions; service_role can", async () => {
    await world(async (run) => {
      await as(run, IDS.admin);
      expect(await fails(run("select * from public.export_schedules"))).toContain("permission denied");
      expect(await fails(run("insert into public.export_schedules (owner_id, report, frequency, weekday, next_run_at) values ($1,'licence_expiry','weekly',1,now())", [IDS.admin]))).toContain("permission denied");
      for (const fn of ["mg_export_claim_due(integer)", "mg_export_build(uuid)", "mg_export_report_result(uuid, boolean, text)", "mg_export_report_allowed(uuid, text)", "mg_export_next_run(text, integer, integer, timestamptz)"]) {
        await owner(run);
        const r = (await run(`select has_function_privilege('authenticated','public.${fn}','EXECUTE') as c, has_function_privilege('anon','public.${fn}','EXECUTE') as a, has_function_privilege('service_role','public.${fn}','EXECUTE') as s`))[0];
        expect(r.c).toBe(false);
        expect(r.a).toBe(false);
        if (!fn.startsWith("mg_export_report_allowed") && !fn.startsWith("mg_export_next_run")) expect(r.s).toBe(true);
      }
    });
  });
});

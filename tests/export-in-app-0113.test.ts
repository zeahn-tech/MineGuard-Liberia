// ---------------------------------------------------------------------------
// Migration 0113 — scheduled exports delivered IN THE APP (notification + content-free push) instead of by email:
// the delivery channel, the two channels never colliding, the sweep, the push category and its delivery-time audience check,
// and the owner-only, audited, rate-limited download. Real Postgres (PGlite), private database; every case rolls back.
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
    const out = await fn(runIn);
    await db.exec("rollback");
    return out;
  } catch (e) { await db.exec("rollback").catch(() => {}); throw e; }
}
/** Sign in as a client (authenticated role + the person's claims). */
const client = async (run: Runner, uid: string) => {
  await run("reset role");
  await run("set local role authenticated");
  await run(`select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true)`);
};
const owner = async (run: Runner) => { await run("reset role"); await run("select set_config('request.jwt.claims', '', true)"); };
const service = async (run: Runner) => { await run("reset role"); await run("set local role service_role"); };
async function fails(p: Promise<unknown>): Promise<string> { try { await p; } catch (e) { return String((e as Error).message); } return ""; }

const save = (run: Runner, report: string, freq: string, weekday: number | null, monthDay: number | null, delivery?: string) =>
  (delivery === undefined
    ? run("select public.mg_export_schedule_save($1,$2,$3,$4) as id", [report, freq, weekday, monthDay])
    : run("select public.mg_export_schedule_save($1,$2,$3,$4,$5) as id", [report, freq, weekday, monthDay, delivery])).then((r) => r[0].id as string);
const makeDue = async (run: Runner, id: string) => { await owner(run); await run("update public.export_schedules set next_run_at = now() - interval '1 minute' where id = $1", [id]); };
const sweep = async (run: Runner) => { await service(run); const r = (await run("select public.mg_export_notify_sweep(50) as s"))[0].s as { notified: number; blocked: number; failed: number }; await owner(run); return r; };
const notes = (run: Runner, uid: string) => run("select id, kind, source_key, link_to, title, body, severity from public.notifications where user_id = $1 and kind = 'export_ready' order by created_at", [uid]);

describe("the delivery channel", () => {
  test("a schedule is 'email' unless in-app is chosen; four-argument callers behave exactly as before; bad values are refused", async () => {
    await world(async (run) => {
      await client(run, IDS.admin);
      const a = await save(run, "company_oversight", "weekly", 1, null);          // the old call
      const b = await save(run, "licence_expiry", "weekly", 2, null, "in_app");
      expect(await fails(save(run, "licence_expiry", "weekly", 3, null, "sms"))).toContain("INVALID");
      expect(await fails(save(run, "licence_expiry", "weekly", 3, null, ""))).toContain("INVALID");
      const mine = (await run("select public.mg_export_schedules_mine() as s"))[0].s as { id: string; delivery: string }[];
      expect(mine.find((s) => s.id === a)?.delivery).toBe("email");
      expect(mine.find((s) => s.id === b)?.delivery).toBe("in_app");
    });
  });

  test("choosing in-app switches the push preference on once, and never overwrites the person's own later choice", async () => {
    await world(async (run) => {
      await client(run, IDS.admin);
      await save(run, "company_oversight", "weekly", 1, null, "email");
      await owner(run);
      expect(await run("select enabled from public.push_preferences where user_id = $1 and category = 'export_ready'", [IDS.admin])).toEqual([]);
      await client(run, IDS.admin);
      await save(run, "company_oversight", "weekly", 2, null, "in_app");
      await owner(run);
      expect((await run("select enabled from public.push_preferences where user_id = $1 and category = 'export_ready'", [IDS.admin]))[0].enabled).toBe(true);
      await run("update public.push_preferences set enabled = false where user_id = $1 and category = 'export_ready'", [IDS.admin]);
      await client(run, IDS.admin);
      await save(run, "company_oversight", "weekly", 3, null, "in_app");
      await owner(run);
      expect((await run("select enabled from public.push_preferences where user_id = $1 and category = 'export_ready'", [IDS.admin]))[0].enabled).toBe(false);
    });
  });

  test("the email function's claim takes email schedules only; the in-app sweep takes in-app schedules only", async () => {
    await world(async (run) => {
      await client(run, IDS.admin);
      const mail = await save(run, "company_oversight", "weekly", 1, null, "email");
      const app = await save(run, "company_oversight", "weekly", 2, null, "in_app");
      await makeDue(run, mail); await makeDue(run, app);
      await service(run);
      const claimed = (await run("select public.mg_export_claim_due(20) as c"))[0].c as { schedule_id: string }[];
      expect(claimed.map((c) => c.schedule_id)).toEqual([mail]);
      await owner(run);
      expect((await run("select last_status from public.export_schedules where id = $1", [app]))[0].last_status).toBeNull();
      expect(await sweep(run)).toEqual({ notified: 1, blocked: 0, failed: 0 });
      expect((await run("select last_status from public.export_schedules where id = $1", [mail]))[0].last_status).toBe("sending");
      expect((await notes(run, IDS.admin)).length).toBe(1);
    });
  });
});

describe("the in-app sweep", () => {
  test("a due schedule makes one notification for its owner, links to the right export page, advances its next run, and never repeats", async () => {
    await world(async (run) => {
      await client(run, REG); const r = await save(run, "licence_expiry", "weekly", 1, null, "in_app");
      await client(run, SUP); const s = await save(run, "licence_expiry", "weekly", 2, null, "in_app");
      await client(run, IDS.admin); const a = await save(run, "company_oversight", "monthly", null, 4, "in_app");
      for (const id of [r, s, a]) await makeDue(run, id);
      expect(await sweep(run)).toEqual({ notified: 3, blocked: 0, failed: 0 });
      const reg = (await notes(run, REG))[0]; const sup = (await notes(run, SUP))[0]; const adm = (await notes(run, IDS.admin))[0];
      expect(reg.link_to).toBe("/registry/exports");
      expect(sup.link_to).toBe("/portal/exports");
      expect(adm.link_to).toBe("/portal/exports");
      expect(adm.title).toBe("Your scheduled export is ready");
      expect(String(adm.body)).toContain("Company oversight");
      expect(String(adm.body)).not.toMatch(/@|\.csv/);            // no address, no file: it only says the export is ready
      expect(adm.source_key).toMatch(new RegExp(`^export:${a}:\\d{4}-\\d{2}-\\d{2}$`));
      const row = (await run("select next_run_at > now() as future, last_status, last_error from public.export_schedules where id = $1", [a]))[0];
      expect(row).toEqual({ future: true, last_status: "sent", last_error: null });
      expect(await sweep(run)).toEqual({ notified: 0, blocked: 0, failed: 0 });   // advanced up front: a second tick finds nothing due
      expect((await notes(run, IDS.admin)).length).toBe(1);
    });
  });

  test("the same slot is never notified twice, even if a schedule is made due again for the same day", async () => {
    await world(async (run) => {
      await client(run, IDS.admin);
      const id = await save(run, "company_oversight", "weekly", 1, null, "in_app");
      const dueToday = "date_trunc('day', now() at time zone 'utc') at time zone 'utc' + interval '1 second'";   // same UTC day both times
      await owner(run); await run(`update public.export_schedules set next_run_at = ${dueToday} where id = $1`, [id]);
      expect(await sweep(run)).toEqual({ notified: 1, blocked: 0, failed: 0 });
      await run(`update public.export_schedules set next_run_at = ${dueToday} where id = $1`, [id]);
      expect(await sweep(run)).toEqual({ notified: 1, blocked: 0, failed: 0 });   // the slot is claimed again, but the notification already exists
      expect((await notes(run, IDS.admin)).length).toBe(1);
    });
  });

  test("an off schedule is ignored; a person no longer allowed the report is switched off with a reason and told nothing", async () => {
    await world(async (run) => {
      await client(run, SUP);
      const off = await save(run, "licence_expiry", "weekly", 1, null, "in_app");
      const gone = await save(run, "licence_expiry", "weekly", 2, null, "in_app");
      await run("select public.mg_export_schedule_set_enabled($1, false)", [off]);
      await makeDue(run, off); await makeDue(run, gone);
      await run("update public.profiles set role = 'inspector' where id = $1", [SUP]);
      expect(await sweep(run)).toEqual({ notified: 0, blocked: 1, failed: 0 });
      expect(await notes(run, SUP)).toEqual([]);
      expect(await run("select enabled, last_status, last_error from public.export_schedules where id = $1", [gone]))
        .toEqual([{ enabled: false, last_status: "blocked", last_error: "The owner is no longer allowed to receive this report." }]);
    });
  });

  test("clients cannot run the sweep; service_role can", async () => {
    await world(async (run) => {
      await client(run, IDS.admin);
      expect(await fails(run("select public.mg_export_notify_sweep(5)"))).toContain("permission denied");
      await run("reset role"); await run("set local role anon");
      expect(await fails(run("select public.mg_export_notify_sweep(5)"))).toContain("permission denied");
      await service(run);
      expect((await run("select public.mg_export_notify_sweep(5) as s"))[0].s).toEqual({ notified: 0, blocked: 0, failed: 0 });
    });
  });
});

describe("push: the fourteenth category", () => {
  test("the category list, the mapping and the settings RPC know export_ready", async () => {
    await world(async (run) => {
      await owner(run);
      const cats = (await run("select public.mg_push_categories() as c"))[0].c as string[];
      expect(cats.length).toBeGreaterThanOrEqual(14);   // 0120 adds a fifteenth (jsa_review); its own test pins the full list
      expect(cats).toContain("export_ready");
      expect((await run("select public.mg_push_category_for('export_ready', 'export:abc') as c"))[0].c).toBe("export_ready");
      expect((await run("select public.mg_push_category_for('export_ready', 'other:abc') as c"))[0].c).toBeNull();
      await client(run, IDS.admin);
      await run("select public.mg_push_prefs_set($1::jsonb)", [JSON.stringify({ export_ready: false })]);
      expect(await fails(run("select public.mg_push_prefs_set($1::jsonb)", [JSON.stringify({ not_a_category: true })]))).toContain("INVALID");
    });
  });

  test("a notification queues exactly one content-free push for a person who has it on, and none for a person who turned it off", async () => {
    await world(async (run) => {
      await client(run, IDS.admin); const a = await save(run, "company_oversight", "weekly", 1, null, "in_app");
      await client(run, SUP); const s = await save(run, "licence_expiry", "weekly", 1, null, "in_app");
      await client(run, SUP); await run("select public.mg_push_prefs_set($1::jsonb)", [JSON.stringify({ export_ready: false })]);
      await makeDue(run, a); await makeDue(run, s); await sweep(run);
      const q = await run("select user_id, category from public.general_push_outbox where category = 'export_ready'");
      expect(q).toEqual([{ user_id: IDS.admin, category: "export_ready" }]);
    });
  });

  test("delivery-time audience: pushed only while the schedule is still an enabled in-app schedule of an allowed owner", async () => {
    await world(async (run) => {
      await client(run, SUP); const id = await save(run, "licence_expiry", "weekly", 1, null, "in_app");
      await makeDue(run, id); await sweep(run);
      const nid = (await notes(run, SUP))[0].id as string;
      const ok = async () => (await run("select public.mg_push_audience_ok($1, $2) as ok", [SUP, nid]))[0].ok as boolean;
      expect(await ok()).toBe(true);
      await run("update public.export_schedules set enabled = false where id = $1", [id]);
      expect(await ok()).toBe(false);                                        // switched off after the notification: not pushed late
      await run("update public.export_schedules set enabled = true where id = $1", [id]);
      expect(await ok()).toBe(true);
      await run("update public.profiles set role = 'inspector' where id = $1", [SUP]);
      expect(await ok()).toBe(false);                                        // no longer allowed the report
      await run("update public.profiles set role = 'supervisor' where id = $1", [SUP]);
      await run("delete from public.export_schedules where id = $1", [id]);
      expect(await ok()).toBe(false);                                        // schedule deleted
      expect((await run("select public.mg_push_audience_ok($1, $2) as ok", [IDS.admin, nid]))[0].ok).toBe(false); // someone else's notification
    });
  });
});

describe("the in-app download", () => {
  test("the owner gets the same file the email would carry, and it is audited", async () => {
    await world(async (run) => {
      await client(run, IDS.admin);
      const id = await save(run, "company_oversight", "weekly", 1, null, "in_app");
      const screen = await run("select name, status, sites, open_actions, overdue_actions, incidents_30d, to_char(last_inspection at time zone 'utc','YYYY-MM-DD') as li from public.mg_company_oversight()");
      expect(screen.length).toBeGreaterThan(0);
      const got = (await run("select public.mg_export_download($1) as d", [id]))[0].d as { blocked: boolean; filename: string; columns: string[]; rows: unknown[][] };
      expect(got.blocked).toBe(false);
      expect(got.filename).toMatch(/^company-oversight-\d{4}-\d{2}-\d{2}\.csv$/);
      expect(got.columns[0]).toBe("Company");
      expect(got.rows.map((r) => r.slice(0, 7))).toEqual(screen.map((r) => [r.name, r.status, r.sites, r.open_actions, r.overdue_actions, r.incidents_30d, r.li ?? ""]));
      await owner(run);
      const audit = await run("select action, entity_type, entity_id, summary from public.audit_log where actor_id = $1 and action = 'export_schedule.download'", [IDS.admin]);
      expect(audit).toEqual([{ action: "export_schedule.download", entity_type: "export_schedule", entity_id: id, summary: "Scheduled export downloaded: company_oversight" }]);
    });
  });

  test("nobody else can download it; email schedules cannot be downloaded this way; a guest cannot; losing the right stops it", async () => {
    await world(async (run) => {
      await client(run, SUP);
      const mine = await save(run, "licence_expiry", "weekly", 1, null, "in_app");
      const mail = await save(run, "licence_expiry", "weekly", 2, null, "email");
      await client(run, REG);
      expect(await fails(run("select public.mg_export_download($1)", [mine]))).toContain("NOT_FOUND");   // another person's schedule
      await client(run, SUP);
      expect(await fails(run("select public.mg_export_download($1)", [mail]))).toContain("NOT_FOUND");   // the email channel is email only
      expect(await fails(run("select public.mg_export_download($1)", ["00000000-0000-4000-8000-00000000ffff"]))).toContain("NOT_FOUND");
      await client(run, IDS.guest);
      expect(await fails(run("select public.mg_export_download($1)", [mine]))).toContain("NOT_FOUND");
      await run("reset role"); await run("set local role anon");
      expect(await fails(run("select public.mg_export_download($1)", [mine]))).toContain("permission denied");
      await owner(run);
      await run("update public.profiles set role = 'inspector' where id = $1", [SUP]);
      await client(run, SUP);
      expect(await fails(run("select public.mg_export_download($1)", [mine]))).toContain("FORBIDDEN");
    });
  });

  test("at most six downloads a minute", async () => {
    await world(async (run) => {
      await client(run, REG);
      const id = await save(run, "licence_expiry", "weekly", 1, null, "in_app");
      for (let i = 0; i < 6; i++) await run("select public.mg_export_download($1)", [id]);
      expect(await fails(run("select public.mg_export_download($1)", [id]))).toContain("LIMIT");
    });
  });
});

describe("the rollback script restores the 0108 + 0112 state", () => {
  test("in-app data is removed, email schedules survive, and the older functions work again", async () => {
    const d = new PGlite({ extensions: { pgcrypto, pg_trgm } });
    const dir = join(import.meta.dir, "..", "supabase");
    await d.exec(PLATFORM_STUB);
    for (const file of MIGRATIONS) await d.exec(readFileSync(join(dir, "migrations", file), "utf8"));
    await d.exec(SEED_SQL);
    const as = async (uid: string) => { await d.exec("reset role; set local role authenticated"); await d.exec(`select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true)`); };
    await d.exec("begin");
    await as(IDS.admin);
    const mail = (await d.query("select public.mg_export_schedule_save('company_oversight','weekly',1,null,'email') as id")).rows[0] as { id: string };
    const app = (await d.query("select public.mg_export_schedule_save('company_oversight','weekly',2,null,'in_app') as id")).rows[0] as { id: string };
    await d.exec("reset role; select set_config('request.jwt.claims', '', true)");
    await d.query("update public.export_schedules set next_run_at = now() - interval '1 minute' where id = $1", [app.id]);
    await d.exec("select public.mg_export_notify_sweep(10)");
    expect((await d.query("select count(*)::int as n from public.notifications where kind = 'export_ready'")).rows[0]).toEqual({ n: 1 });
    await d.exec("commit");

    await d.exec(readFileSync(join(dir, "maintenance", "rollback_0113_export_in_app_delivery.sql"), "utf8"));
    for (const m of ["0108_help_ticket_notifications.sql", "0112_export_schedules.sql"]) await d.exec(readFileSync(join(dir, "migrations", m), "utf8"));

    const q = async (sql: string) => (await d.query(sql)).rows as Row[];
    expect(await q("select count(*)::int as n from information_schema.columns where table_name = 'export_schedules' and column_name = 'delivery'")).toEqual([{ n: 0 }]);
    expect(await q("select id from public.export_schedules")).toEqual([{ id: mail.id }]);                                  // email schedule kept, in-app deleted
    expect(await q("select count(*)::int as n from public.notifications where kind = 'export_ready'")).toEqual([{ n: 0 }]);
    expect((await q("select cardinality(public.mg_push_categories()) as n"))[0].n).toBe(13);
    expect((await q("select count(*)::int as n from pg_proc where proname in ('mg_export_download','mg_export_notify_sweep')"))[0].n).toBe(0);
    expect((await q("select count(*)::int as n from pg_proc where proname = 'mg_export_schedule_save'"))[0].n).toBe(1);   // only the 0112 signature
    await d.exec("update public.export_schedules set next_run_at = now() - interval '1 minute'");
    await d.exec("set local role service_role");
    expect(((await q("select public.mg_export_claim_due(5) as c"))[0].c as unknown[]).length).toBe(1);                   // the email claim works again
    await d.close();
  }, 120000);
});

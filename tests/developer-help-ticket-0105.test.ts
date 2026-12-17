// ---------------------------------------------------------------------------
// Migration 0105 — "Report a problem" ticket form: name, email, summary, behaviour, category, optional attachment.
// Same access rules as 0104 (any signed-in non-anonymous account writes; only developers read). Every case rolls back.
// ---------------------------------------------------------------------------
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, getFixture, restoreBaselineFunctions, withRole, type Runner } from "./helpers/pglite-db";

let f: Awaited<ReturnType<typeof getFixture>>;
const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const strip = (s: string) => s.replace(/^begin;$/m, "").replace(/^commit;$/m, "");

const DEV = "aaaaaaaa-0000-4000-8000-0000000000d4"; // allowlisted developer
const PUB = "aaaaaaaa-0000-4000-8000-0000000000b4"; // an ordinary signed-in account (no role)
const SHOT = (uid: string, n = "1") => `${uid}/0000000${n}-0000-4000-8000-000000000000.png`;

beforeAll(async () => {
  f = await getFixture();
  const db = await getDb();
  await db.exec(strip(read("supabase/migrations/0104_developer_help_requests.sql"))); // idempotent
  await db.exec(strip(read("supabase/migrations/0105_help_request_ticket_fields.sql"))); // idempotent
});

const as = (run: Runner, uid: string) =>
  run(`select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true)`);
async function fails(p: Promise<unknown>): Promise<string> {
  try { await p; } catch (e) { return String((e as Error).message); }
  return "";
}
async function world<T>(fn: (run: Runner) => Promise<T>) {
  return withRole("postgres", null, async (run) => {
    await run(`insert into auth.users (id, email, raw_user_meta_data) values
      ('${DEV}','dev@owner.test','{"name":"Dev Owner"}'), ('${PUB}','pub@example.test','{"name":"Pat Public"}')`);
    await run(`insert into public.platform_developers (user_id) values ('${DEV}')`);
    await run("set local role authenticated");
    return fn(run);
  });
}
const ticket = (run: Runner, over: Partial<Record<string, string | null>> = {}) => {
  const a = {
    name: "Pat Public", email: "pat@example.com", summary: "Emergency tab is blank",
    desc: "The Emergency tab shows a blank screen; I expect the contacts list.", cat: "incidents_emergency",
    shot: null as string | null, ...over,
  };
  return run("select public.mg_submit_help_ticket($1,$2,$3,$4,$5,'/operate','test-agent',$6) as r",
    [a.name, a.email, a.summary, a.desc, a.cat, a.shot]);
};

describe("ticket form submit", () => {
  test("a public account, a company operator and Ministry staff can; an anonymous guest cannot", async () => {
    await world(async (run) => {
      for (const uid of [PUB, f.opA, f.admin]) {
        await as(run, uid);
        expect((await ticket(run))[0].r).toBeTruthy();
      }
      await run(`select set_config('request.jwt.claims', '{"sub":"${f.guest}","role":"authenticated","is_anonymous":true}', true)`);
      expect(await fails(ticket(run))).toMatch(/UNAUTHENTICATED/);
    });
  });

  test("every field is validated", async () => {
    await world(async (run) => {
      await as(run, PUB);
      expect(await fails(ticket(run, { name: "  " }))).toMatch(/enter your name/);
      expect(await fails(ticket(run, { email: "not-an-email" }))).toMatch(/valid email/);
      expect(await fails(ticket(run, { summary: "abc" }))).toMatch(/summarise/);
      expect(await fails(ticket(run, { desc: "too short" }))).toMatch(/describe the problem/);
      expect(await fails(ticket(run, { cat: "bogus" }))).toMatch(/choose a category/);
      expect(await fails(ticket(run, { cat: "" }))).toMatch(/choose a category/);
    });
  });

  test("the 6th report in an hour is rate limited (shared with the old form)", async () => {
    await world(async (run) => {
      await as(run, PUB);
      for (let i = 0; i < 5; i++) await ticket(run, { summary: `Problem number ${i}` });
      expect(await fails(ticket(run))).toMatch(/RATE_LIMITED/);
    });
  });

  test("only the caller's own, existing, not-yet-used attachment is accepted", async () => {
    await world(async (run) => {
      await as(run, PUB);
      expect(await fails(ticket(run, { shot: SHOT(f.opA) }))).toMatch(/not valid/);
      expect(await fails(ticket(run, { shot: SHOT(PUB) }))).toMatch(/was not uploaded/);
      await run("reset role");
      await run(`insert into storage.objects (bucket_id, name, owner) values ('help-screenshots', '${SHOT(PUB)}', '${PUB}')`);
      await run("set local role authenticated");
      await as(run, PUB);
      expect((await ticket(run, { shot: SHOT(PUB) }))[0].r).toBeTruthy();
      expect(await fails(ticket(run, { shot: SHOT(PUB) }))).toMatch(/already attached/);
    });
  });
});

describe("developer inbox", () => {
  test("a developer sees the ticket fields; everyone else is refused", async () => {
    await world(async (run) => {
      await as(run, PUB);
      await ticket(run);
      for (const uid of [PUB, f.admin, f.opA]) {
        await as(run, uid);
        expect(await fails(run("select * from public.mg_developer_help_tickets()"))).toMatch(/FORBIDDEN: developers only/);
      }
      await as(run, DEV);
      const rows = await run("select * from public.mg_developer_help_tickets()");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        reporter_name: "Pat Public", summary: "Emergency tab is blank", category: "incidents_emergency",
        contact_name: "Pat Public", contact_email: "pat@example.com", status: "new",
      });
    });
  });

  test("reports sent by the 0104 function still list, with empty ticket fields", async () => {
    await world(async (run) => {
      await as(run, PUB);
      await run("select public.mg_submit_help_request('An older report without ticket fields', '/x', 'ua', null)");
      await as(run, DEV);
      const rows = await run("select * from public.mg_developer_help_tickets()");
      expect(rows[0]).toMatchObject({ summary: null, category: null, contact_email: null });
    });
  });
});

describe("security posture", () => {
  test("the posture check still passes", async () => {
    const db = await getDb();
    await restoreBaselineFunctions(db); // drop functions leaked by other files' migration replays
    await db.exec(read("supabase/checks/security_posture.sql"));
  });
});

// ---------------------------------------------------------------------------
// Migration 0104 — "Report a problem": any signed-in, non-anonymous account can send a report with an optional
// screenshot; ONLY developers can read the reports and the screenshots. Every case rolls back.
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
});

const as = (run: Runner, uid: string, extra = "") =>
  run(`select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"${extra}}', true)`);
async function fails(p: Promise<unknown>): Promise<string> {
  try { await p; } catch (e) { return String((e as Error).message); }
  return "";
}
async function owner<T = Record<string, unknown>[]>(run: Runner, sql: string) {
  const claims = String((await run("select coalesce(current_setting('request.jwt.claims', true), '') as c"))[0].c);
  await run("reset role");
  await run("select set_config('request.jwt.claims', '', true)");
  const rows = await run(sql);
  await run("select set_config('request.jwt.claims', $1, true)", [claims]);
  await run("set local role authenticated");
  return rows as T;
}
async function world<T>(fn: (run: Runner) => Promise<T>) {
  return withRole("postgres", null, async (run) => {
    // 0125 protects developer accounts; these scenarios revoke or delete one on purpose, as the authorized owner
    await run("select set_config('mg.developer_change_authorized', '1', true)");
    await run(`insert into auth.users (id, email, raw_user_meta_data) values
      ('${DEV}','dev@owner.test','{"name":"Dev Owner"}'), ('${PUB}','pub@example.test','{"name":"Pat Public"}')`);
    await run(`insert into public.platform_developers (user_id) values ('${DEV}')`);
    await run("set local role authenticated");
    return fn(run);
  });
}
const submit = (run: Runner, desc = "The Emergency tab shows a blank screen", shot: string | null = null) =>
  run("select public.mg_submit_help_request($1, '/operate', 'test-agent', $2) as r", [desc, shot]);

describe("who can send a report", () => {
  test("a public account, a company operator and Ministry staff can; an anonymous guest cannot", async () => {
    await world(async (run) => {
      for (const uid of [PUB, f.opA, f.admin]) {
        await as(run, uid);
        expect((await submit(run))[0].r).toBeTruthy();
      }
      await as(run, f.guest, ',"is_anonymous":true');
      expect(await fails(submit(run))).toMatch(/UNAUTHENTICATED/);
    });
  });

  test("description length is enforced and the 6th report in an hour is rate limited", async () => {
    await world(async (run) => {
      await as(run, PUB);
      expect(await fails(submit(run, "too short"))).toMatch(/INVALID_INPUT/);
      for (let i = 0; i < 5; i++) await submit(run, `Problem number ${i} on this screen`);
      expect(await fails(submit(run, "One report too many in an hour"))).toMatch(/RATE_LIMITED/);
    });
  });
});

describe("screenshots", () => {
  test("only the caller's own, existing, not-yet-used file can be attached", async () => {
    await world(async (run) => {
      await as(run, PUB);
      expect(await fails(submit(run, "Screenshot of someone else's folder", SHOT(f.opA)))).toMatch(/not valid/);
      expect(await fails(submit(run, "Screenshot that was never uploaded", SHOT(PUB)))).toMatch(/was not uploaded/);
      await owner(run, `insert into storage.objects (bucket_id, name, owner) values ('help-screenshots', '${SHOT(PUB)}', '${PUB}')`);
      expect((await submit(run, "Screenshot that exists in the bucket", SHOT(PUB)))[0].r).toBeTruthy();
      expect(await fails(submit(run, "Same screenshot a second time", SHOT(PUB)))).toMatch(/already attached/);
    });
  });

  test("uploads go only into the caller's own folder; only developers can read or delete files", async () => {
    await world(async (run) => {
      await as(run, PUB);
      expect(await fails(run(`insert into storage.objects (bucket_id, name, owner) values ('help-screenshots', '${SHOT(f.opA)}', '${PUB}')`))).toMatch(/row-level security/);
      expect(await fails(run(`insert into storage.objects (bucket_id, name, owner) values ('help-screenshots', '${PUB}/notes.html', '${PUB}')`))).toMatch(/row-level security/);
      await run(`insert into storage.objects (bucket_id, name, owner) values ('help-screenshots', '${SHOT(PUB)}', '${PUB}')`);
      // the person who uploaded it cannot read it back, nor can any other account
      expect(await run("select name from storage.objects where bucket_id = 'help-screenshots'")).toHaveLength(0);
      await as(run, f.admin);
      expect(await run("select name from storage.objects where bucket_id = 'help-screenshots'")).toHaveLength(0);
      await as(run, DEV);
      expect(await run("select name from storage.objects where bucket_id = 'help-screenshots'")).toHaveLength(1);
    });
  });
});

describe("developer-only inbox", () => {
  test("a developer reads and triages; everyone else (including Ministry admins) is refused", async () => {
    await world(async (run) => {
      await as(run, PUB);
      const id = (await submit(run))[0].r as { id: string };
      for (const uid of [PUB, f.admin, f.opA]) {
        await as(run, uid);
        expect(await fails(run("select * from public.mg_developer_help_requests()"))).toMatch(/FORBIDDEN: developers only/);
        expect(await fails(run(`select public.mg_developer_set_help_request('${id.id}', 'resolved', null)`))).toMatch(/FORBIDDEN/);
        expect(await fails(run("select * from public.help_requests"))).toMatch(/permission denied/);
      }
      await as(run, DEV);
      const rows = await run("select * from public.mg_developer_help_requests()");
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ reporter_name: "Pat Public", status: "new", page_path: "/operate" });
      await run(`select public.mg_developer_set_help_request('${id.id}', 'in_progress', 'Looking into it')`);
      expect((await run("select status, developer_note from public.mg_developer_help_requests('in_progress')"))[0])
        .toMatchObject({ status: "in_progress", developer_note: "Looking into it" });
      expect(await fails(run(`select public.mg_developer_set_help_request('${id.id}', 'bogus', null)`))).toMatch(/INVALID_INPUT/);
    });
  });

  test("a revoked developer loses access", async () => {
    await world(async (run) => {
      await owner(run, `update public.platform_developers set revoked_at = now() where user_id = '${DEV}'`);
      await as(run, DEV);
      expect(await fails(run("select * from public.mg_developer_help_requests()"))).toMatch(/FORBIDDEN/);
    });
  });
});

describe("security posture", () => {
  test("the posture check still passes with the new table", async () => {
    const db = await getDb();
    await restoreBaselineFunctions(db); // drop functions leaked by other files' migration replays
    await db.exec(read("supabase/checks/security_posture.sql"));
  });
});

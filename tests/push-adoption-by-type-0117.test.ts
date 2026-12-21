// ---------------------------------------------------------------------------
// Migration 0117 — push reach split by account type. Real Postgres (PGlite); every case rolls back.
// The function is read-only, administrator-only, and returns counts only.
// ---------------------------------------------------------------------------
import { beforeAll, describe, expect, test } from "bun:test";
import { asUser, getFixture, withRole, type Runner } from "./helpers/pglite-db";

let f: Awaited<ReturnType<typeof getFixture>>;
beforeAll(async () => { f = await getFixture(); });

const uid = (n: number) => `bbbbbbbb-1117-4000-8000-${String(n).padStart(12, "0")}`;
type Counts = { accounts: number; signed_in: number; signed_out_only: number };
type ByType = { ministry: Counts; company: Counts; public: Counts };

async function owner(run: Runner, sql: string, params?: unknown[]) {
  const claims = String((await run("select coalesce(current_setting('request.jwt.claims', true), '') as c"))[0].c);
  await run("reset role");
  await run("select set_config('request.jwt.claims', '', true)");
  const rows = await run(sql, params);
  await run("select set_config('request.jwt.claims', $1, true)", [claims]);
  await run("set local role authenticated");
  return rows;
}
const read = async (run: Runner) => (await run("select public.mg_push_adoption_by_type() as r"))[0].r as ByType;
const sub = (run: Runner, user: string, n: number, extra = "") =>
  owner(run, `insert into public.push_subscriptions (user_id, endpoint, p256dh, auth, device_trust ${extra ? ", " + extra.split("=")[0] : ""})
              values ($1, 'https://push.example/${n}', 'k', 'a', 'personal' ${extra ? ", " + extra.split("=")[1] : ""})`, [user]);
const person = (run: Runner, id: string, email: string | null) =>
  owner(run, "insert into auth.users (id, email) values ($1, $2)", [id, email]);

describe("mg_push_adoption_by_type (0117)", () => {
  test("an administrator gets counts only, in three named types", async () => {
    await asUser(f.admin, async (run) => {
      const r = await read(run);
      expect(Object.keys(r).sort()).toEqual(["company", "ministry", "public"]);
      for (const t of Object.values(r)) expect(Object.keys(t).sort()).toEqual(["accounts", "signed_in", "signed_out_only"]);
      expect(JSON.stringify(r)).not.toMatch(/@|https?:|endpoint/);
    });
  });

  test("every real account is counted once, in the right type; guests and deleted accounts are not counted", async () => {
    await asUser(f.admin, async (run) => {
      const before = await read(run);
      await person(run, uid(1), "p1@example.test");          // public, signed in
      await person(run, uid(2), "p2@example.test");          // public, signed out only
      await person(run, uid(3), "p3@example.test");          // public, no device
      await person(run, uid(4), null);                        // anonymous guest (no e-mail): never counted
      await person(run, uid(5), "p5@example.test");          // deleted account: never counted
      await person(run, uid(6), "p6@example.test");          // public, one signed-in AND one signed-out device
      await owner(run, "update public.profiles set deleted_at = now() where id = $1", [uid(5)]);
      await sub(run, uid(1), 1);
      await sub(run, uid(2), 2, "signed_out_at=now()");
      await sub(run, uid(4), 4);
      await sub(run, uid(5), 5);
      await sub(run, uid(6), 6);
      await sub(run, uid(6), 7, "signed_out_at=now()");
      const after = await read(run);
      expect(after.public.accounts - before.public.accounts).toBe(4);
      expect(after.public.signed_in - before.public.signed_in).toBe(2);       // p1 and p6 (a signed-in device wins)
      expect(after.public.signed_out_only - before.public.signed_out_only).toBe(1); // p2 only
      expect(after.ministry).toEqual(before.ministry);
      expect(after.company).toEqual(before.company);
    });
  });

  test("ministry roles, operators and active company members land in their own types", async () => {
    await asUser(f.admin, async (run) => {
      const before = await read(run);
      await person(run, uid(11), "m1@example.test");
      await person(run, uid(12), "m2@example.test");
      await person(run, uid(13), "m3@example.test");
      await owner(run, "update public.profiles set role = 'registrar', scope = 'national' where id = $1", [uid(11)]);
      await owner(run, "update public.profiles set role = 'operator', scope = 'operator' where id = $1", [uid(12)]);
      await sub(run, uid(11), 11);
      await sub(run, uid(12), 12);
      const after = await read(run);
      expect(after.ministry.accounts - before.ministry.accounts).toBe(1);
      expect(after.ministry.signed_in - before.ministry.signed_in).toBe(1);
      expect(after.company.accounts - before.company.accounts).toBe(1);
      expect(after.company.signed_in - before.company.signed_in).toBe(1);
      expect(after.public.accounts - before.public.accounts).toBe(1);        // m3: no role, no company
    });
  });

  test("a person with no role who is an active member of a company counts as a company user", async () => {
    await asUser(f.admin, async (run) => {
      const org = (await owner(run, "select organization_id as o from public.organization_members where status = 'active' limit 1"))[0]?.o as string | undefined;
      expect(org).toBeDefined(); // the fixture has company memberships to borrow
      const before = await read(run);
      await person(run, uid(21), "w1@example.test");
      await owner(run, "insert into public.organization_members (organization_id, user_id, org_role, status) values ($1, $2, 'worker', 'active')", [org, uid(21)]);
      const after = await read(run);
      expect(after.company.accounts - before.company.accounts).toBe(1);
      expect(after.public.accounts).toBe(before.public.accounts);
    });
  });

  test("everyone except an administrator is refused, and signed-out callers cannot reach it", async () => {
    for (const who of [f.opA, f.county, f.national]) {
      await asUser(who, async (run) => {
        await expect(run("select public.mg_push_adoption_by_type()")).rejects.toThrow(/FORBIDDEN/);
      });
    }
    await withRole("authenticated", null, async (run) => {
      await expect(run("select public.mg_push_adoption_by_type()")).rejects.toThrow(/UNAUTHENTICATED/);
    });
    await withRole("anon", null, async (run) => {
      await expect(run("select public.mg_push_adoption_by_type()")).rejects.toThrow(/permission denied/i);
    });
  });
});

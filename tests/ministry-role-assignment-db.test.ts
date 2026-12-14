// Migration 0101: last-admin guard, the one-transaction Ministry role assignment (county / site scopes), and
// revoked site assignments granting nothing. Every case rolls back.
import { beforeAll, describe, expect, test } from "bun:test";
import { getFixture, IDS, withRole, type Runner } from "./helpers/pglite-db";

beforeAll(async () => { await getFixture(); });

const as = (run: Runner, uid: string) =>
  run(`select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true)`);
async function fails(p: Promise<unknown>): Promise<string> {
  try { await p; } catch (e) { return String((e as Error).message); }
  return "";
}
async function asAdmin<T>(fn: (run: Runner) => Promise<T>) {
  return withRole("postgres", null, async (run) => {
    await run(`update public.profiles set email = 'guest@test.example' where id = '${IDS.guest}'`);
    await run("set local role authenticated");
    await as(run, IDS.admin);
    return fn(run);
  });
}
const provision = (run: Runner, email: string, role: string, scope: string, county: string | null, sites: string[] | null) =>
  run(`select public.mg_provision_ministry_user('${email}', '${role}', '${scope}', ${county ? `'${county}'` : "null"}, ${sites ? `array[${sites.map((s) => `'${s}'::uuid`).join(",")}]` : "null"})`);

describe("an administrator cannot be lowered by the assignment function", () => {
  test("an administrator cannot lower their own role; re-assigning admin and demoting another admin are allowed", async () => {
    await withRole("postgres", null, async (run) => {
      await run(`update public.profiles set email = 'admin@test.example' where id = '${IDS.admin}'`);
      await run(`update public.profiles set email = 'guest@test.example', role = 'admin', scope = 'national' where id = '${IDS.guest}'`);
      await run("set local role authenticated");
      await as(run, IDS.admin);
      expect(await fails(provision(run, "admin@test.example", "supervisor", "national", null, null))).toMatch(/lower your own access/);
      await provision(run, "admin@test.example", "admin", "national", null, null); // re-assigning admin is harmless
      await provision(run, "guest@test.example", "inspector", "national", null, null); // demoting ANOTHER admin is allowed
    });
  });
});

describe("mg_provision_ministry_user", () => {
  test("only an administrator can use it", async () => {
    await withRole("postgres", null, async (run) => {
      await run(`update public.profiles set email = 'guest@test.example' where id = '${IDS.guest}'`);
      await run("set local role authenticated");
      await as(run, IDS.national);
      expect(await fails(provision(run, "guest@test.example", "inspector", "national", null, null))).toMatch(/FORBIDDEN/);
    });
  });
  test("validates role, scope and county; trims the email; stores the canonical county", async () => {
    await asAdmin(async (run) => {
      expect(await fails(provision(run, "guest@test.example", "operator", "national", null, null))).toMatch(/INVALID_ROLE/);
      expect(await fails(provision(run, "guest@test.example", "inspector", "galaxy", null, null))).toMatch(/INVALID_SCOPE/);
      expect(await fails(provision(run, "guest@test.example", "registrar", "county", "Nimba", null))).toMatch(/INVALID_SCOPE/);
      expect(await fails(provision(run, "guest@test.example", "inspector", "county", null, null))).toMatch(/INVALID_COUNTY/);
      expect(await fails(provision(run, "guest@test.example", "inspector", "county", "Atlantis", null))).toMatch(/INVALID_COUNTY/);
      await provision(run, "  Guest@Test.Example ", "inspector", "county", "nimba", null);
      const r = await run(`select role::text, scope::text, county from public.profiles where id = '${IDS.guest}'`);
      expect(r[0]).toEqual({ role: "inspector", scope: "county", county: "Nimba" });
    });
  });
  test("site scope needs real sites and gives access to exactly those sites", async () => {
    await asAdmin(async (run) => {
      expect(await fails(provision(run, "guest@test.example", "inspector", "site", null, null))).toMatch(/INVALID_SITES/);
      expect(await fails(provision(run, "guest@test.example", "inspector", "site", null, ["00000000-0000-4000-8000-000000000000"]))).toMatch(/INVALID_SITES/);
      await provision(run, "guest@test.example", "inspector", "site", null, [IDS.siteA]);
      const can = async (site: string) => {
        await run("reset role"); // the helper is internal: not granted to signed-in sessions
        const ok = (await run(`select public.mg_staff_can_access_site('${IDS.guest}', '${site}') as ok`))[0].ok;
        await run("set local role authenticated");
        await as(run, IDS.admin);
        return ok;
      };
      expect(await can(IDS.siteA)).toBe(true);
      expect(await can(IDS.siteB)).toBe(false);
      // changing the list revokes the dropped site and keeps access honest
      await provision(run, "guest@test.example", "inspector", "site", null, [IDS.siteB]);
      expect(await can(IDS.siteA)).toBe(false);
      expect(await can(IDS.siteB)).toBe(true);
      // leaving the site scope revokes every site
      await provision(run, "guest@test.example", "inspector", "national", null, null);
      const left = await run(`select count(*)::int n from public.site_assignments where user_id = '${IDS.guest}' and revoked_at is null`);
      expect(left[0].n).toBe(0);
    });
  });
});

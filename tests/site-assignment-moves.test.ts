// ---------------------------------------------------------------------------
// Migration 0080 — site assignment changes: a reason is required, a move is one transaction,
// a person's last site is protected, and the people involved are notified. Every case rolls back.
// ---------------------------------------------------------------------------
import { beforeAll, describe, expect, test } from "bun:test";
import { getFixture, withRole, type Runner } from "./helpers/pglite-db";

let f: Awaited<ReturnType<typeof getFixture>>;
const XA = "aaaaaaaa-0000-4000-8000-0000000000a1"; // AgriLib company administrator
const SM = "aaaaaaaa-0000-4000-8000-0000000000d1"; // site manager (AgriLib)
const WK = "aaaaaaaa-0000-4000-8000-0000000000c1"; // worker (AgriLib)

beforeAll(async () => {
  f = await getFixture();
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

async function owner(run: Runner, sql: string) {
  const claims = String((await run("select coalesce(current_setting('request.jwt.claims', true), '') as c"))[0].c);
  await run("reset role");
  await run("select set_config('request.jwt.claims', '', true)");
  const rows = await run(sql);
  await run("select set_config('request.jwt.claims', $1, true)", [claims]);
  await run("set local role authenticated");
  return rows;
}
const memberId = async (run: Runner, uid: string) =>
  (await owner(run, `select id from public.organization_members where user_id = '${uid}' and status = 'active'`))[0].id as string;

/** AgriLib: administrator XA, site manager SM, worker WK; two sites (siteA + site2). Session starts as XA. */
async function world<T>(fn: (run: Runner, c: { siteA: string; site2: string }) => Promise<T>) {
  return withRole("postgres", null, async (run) => {
    await run(`insert into auth.users (id, email, raw_user_meta_data) values
      ('${XA}','xa@agrilib.test','{"name":"Xavier Admin"}'), ('${SM}','sm@agrilib.test','{"name":"Sia Manager"}'),
      ('${WK}','wk@agrilib.test','{"name":"Wale Worker"}')`);
    const orgA = (await run("select id from public.organizations where name = 'AgriLib Mining'"))[0].id as string;
    await run(`update public.sites set organization_id = '${orgA}' where id = '${f.siteA}'`);
    const site2 = (
      await run(
        `insert into public.sites (code, name, operator_name, mineral_type, county, district, community, status, latitude, longitude, created_by)
         values ('MGL-BOMI-0002','Bomi North Pit','AgriLib Mining','Gold','Bomi','Senjeh','Bomi Hills','active',6.9,-10.9,'${f.admin}')
         returning id`,
      )
    )[0].id as string;
    await run("set local role authenticated");
    const accept = async (uid: string, email: string, role: string | null) => {
      await as(run, role ? XA : f.admin);
      const id = role
        ? (await run(`select public.mg_create_org_invitation('${orgA}', '${email}', '${role}') as id`))[0].id
        : (await run(`select public.mg_create_company_admin_invitation('${orgA}', '${email}') as id`))[0].id;
      await as(run, uid);
      await run(`select public.mg_accept_invitation('${id}')`);
    };
    await accept(XA, "xa@agrilib.test", null);
    await accept(SM, "sm@agrilib.test", "site_manager");
    await accept(WK, "wk@agrilib.test", "worker");
    await as(run, XA);
    return fn(run, { siteA: f.siteA, site2 });
  });
}

const notes = async (run: Runner, uid: string) =>
  owner(run, `select title, body from public.notifications where user_id = '${uid}' and source_key like 'role:site:%' order by created_at`);

describe("reason is required", () => {
  test("assign and unassign refuse a missing or too-short reason; the reason is stored", async () => {
    await world(async (run, { site2 }) => {
      const mWK = await memberId(run, WK);
      expect(await fails(run(`select public.mg_assign_member_site('${mWK}', '${site2}', '')`))).toMatch(/INVALID/);
      expect(await fails(run(`select public.mg_assign_member_site('${mWK}', '${site2}', 'abc')`))).toMatch(/INVALID/);
      await run(`select public.mg_assign_member_site('${mWK}', '${site2}', 'Crew rotation to the north pit')`);
      const row = await owner(run, `select assign_reason from public.site_assignments where user_id = '${WK}' and site_id = '${site2}'`);
      expect(row[0].assign_reason).toBe("Crew rotation to the north pit");
    });
  });
});

describe("last-site guard", () => {
  test("removing a worker's only site is refused for a site manager and an administrator unless confirmed", async () => {
    await world(async (run, { site2 }) => {
      const mSM = await memberId(run, SM);
      const mWK = await memberId(run, WK);
      await run(`select public.mg_assign_member_site('${mSM}', '${site2}', 'Manager of the north pit')`);
      await run(`select public.mg_assign_member_site('${mWK}', '${site2}', 'Crew rotation to the north pit')`);
      const impact = await run(`select public.mg_member_site_impact('${mWK}', '${site2}') as i`);
      expect((impact[0].i as { last_site: boolean }).last_site).toBe(true);
      expect(await fails(run(`select public.mg_unassign_member_site('${mWK}', '${site2}', 'No longer needed here')`))).toMatch(/LAST_SITE/);
      await as(run, SM);
      expect(await fails(run(`select public.mg_unassign_member_site('${mWK}', '${site2}', 'No longer needed here')`))).toMatch(/LAST_SITE/);
      expect(await fails(run(`select public.mg_unassign_member_site('${mWK}', '${site2}', 'No longer needed here', true)`))).toMatch(/FORBIDDEN/);
      await as(run, XA);
      await run(`select public.mg_unassign_member_site('${mWK}', '${site2}', 'Leaving the company sites', true)`);
      const row = await owner(run, `select revoke_reason from public.site_assignments where user_id = '${WK}' and site_id = '${site2}'`);
      expect(row[0].revoke_reason).toBe("Leaving the company sites");
    });
  });
});

describe("move", () => {
  test("an administrator moves a worker in one step; reason, notifications and access follow", async () => {
    await world(async (run, { siteA, site2 }) => {
      const mWK = await memberId(run, WK);
      await run(`select public.mg_assign_member_site('${mWK}', '${siteA}', 'Original posting')`);
      await run(`select public.mg_move_member_site('${mWK}', '${siteA}', '${site2}', 'Shift to the north pit')`);
      const a = await owner(run, `select revoked_at, revoke_reason from public.site_assignments where user_id = '${WK}' and site_id = '${siteA}'`);
      const b = await owner(run, `select revoked_at, assign_reason from public.site_assignments where user_id = '${WK}' and site_id = '${site2}'`);
      expect(a[0].revoked_at).not.toBeNull();
      expect(a[0].revoke_reason).toBe("Shift to the north pit");
      expect(b[0].revoked_at).toBeNull();
      expect(b[0].assign_reason).toBe("Shift to the north pit");
      const wk = await notes(run, WK);
      expect(wk.some((n) => String(n.title).startsWith("You were moved to") && String(n.body).includes("Shift to the north pit"))).toBe(true);
      // the acting administrator is not notified about their own action
      expect((await notes(run, XA)).length).toBe(0);
    });
  });

  test("a site manager can move only between two sites they are both assigned to; reason required; same site refused", async () => {
    await world(async (run, { siteA, site2 }) => {
      const mSM = await memberId(run, SM);
      const mWK = await memberId(run, WK);
      await run(`select public.mg_assign_member_site('${mSM}', '${site2}', 'Manager of the north pit')`);
      await run(`select public.mg_assign_member_site('${mWK}', '${siteA}', 'Original posting')`);
      await as(run, SM);
      // SM manages site2 only: moving out of siteA (not theirs) is forbidden
      expect(await fails(run(`select public.mg_move_member_site('${mWK}', '${siteA}', '${site2}', 'Shift to the north pit')`))).toMatch(/FORBIDDEN/);
      await as(run, XA);
      await run(`select public.mg_assign_member_site('${mSM}', '${siteA}', 'Covers both pits')`);
      await as(run, SM);
      expect(await fails(run(`select public.mg_move_member_site('${mWK}', '${siteA}', '${site2}', '')`))).toMatch(/INVALID/);
      expect(await fails(run(`select public.mg_move_member_site('${mWK}', '${site2}', '${site2}', 'Shift to the north pit')`))).toMatch(/FORBIDDEN/);
      await run(`select public.mg_move_member_site('${mWK}', '${siteA}', '${site2}', 'Shift to the north pit')`);
      const now = await owner(run, `select site_id from public.site_assignments where user_id = '${WK}' and revoked_at is null`);
      expect(now.map((r) => r.site_id)).toEqual([site2]);
    });
  });

  test("a move needs the person to be on the source site; other site managers are told", async () => {
    await world(async (run, { siteA, site2 }) => {
      const mSM = await memberId(run, SM);
      const mWK = await memberId(run, WK);
      await run(`select public.mg_assign_member_site('${mSM}', '${site2}', 'Manager of the north pit')`);
      expect(await fails(run(`select public.mg_move_member_site('${mWK}', '${siteA}', '${site2}', 'Shift to the north pit')`))).toMatch(/CONFLICT/);
      await run(`select public.mg_assign_member_site('${mWK}', '${siteA}', 'Original posting')`);
      await run(`select public.mg_move_member_site('${mWK}', '${siteA}', '${site2}', 'Shift to the north pit')`);
      expect((await notes(run, SM)).some((n) => String(n.title).includes("moved to"))).toBe(true);
    });
  });
});

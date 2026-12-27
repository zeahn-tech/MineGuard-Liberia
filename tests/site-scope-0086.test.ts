// ---------------------------------------------------------------------------
// Migration 0086 — only a company's own administrator assigns people to its sites; the client write path on
// site_assignments is closed; developer accounts are edited by developers only.
// Also pins what was ALREADY true before 0086 (role changes, invitations, bulk import are company-administrator acts).
// ---------------------------------------------------------------------------
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, getFixture, withRole, type Runner } from "./helpers/pglite-db";

let f: Awaited<ReturnType<typeof getFixture>>;
const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const strip = (s: string) => s.replace(/^begin;$/m, "").replace(/^commit;$/m, "");

const XA = "aaaaaaaa-0000-4000-8000-0000000000a1"; // AgriLib company administrator
const WK = "aaaaaaaa-0000-4000-8000-0000000000c1"; // worker 1
const WK2 = "aaaaaaaa-0000-4000-8000-0000000000c2"; // worker 2
const SM = "aaaaaaaa-0000-4000-8000-0000000000b1"; // site manager
const ADM2 = "aaaaaaaa-0000-4000-8000-0000000000e9"; // another Ministry administrator
const DEV = "aaaaaaaa-0000-4000-8000-0000000000d1"; // developer

beforeAll(async () => {
  f = await getFixture();
  // Other files replay older migrations onto the shared database; this file states what it depends on, in order.
  const db = await getDb();
  for (const m of [
    "0024_self_service_tenant_lockdown.sql", "0025_company_status_membership_invitations.sql", "0026_company_workforce.sql",
    "0027_site_scoped_access.sql", "0028_account_names_invitation_cleanup.sql", "0029_onboarding_officer_bulk_import.sql",
    "0030_registrar_role_value.sql", "0031_company_registrar.sql", "0032_government_roles_hold_no_company.sql",
    "0033_companies_are_registered_not_typed.sql", "0034_company_notifications.sql", "0035_profile_settings_photo_deletion.sql",
    "0036_site_scoped_update_policies.sql", "0037_company_profile_and_site_requests.sql", "0038_company_activity_history.sql",
    "0039_oversight_and_admin_user_removal.sql", "0048_close_admin_bootstrap.sql", "0049_public_user_identity.sql",
    "0050_public_reports_feedback.sql", "0052_public_content.sql", "0054_company_supervisor_role.sql",
    "0055_company_member_discipline.sql", "0065_site_code_hardening.sql", "0066_county_reject_digits.sql",
    "0080_site_assignment_reason_move_notify.sql", "0085_developer_role_and_ministry_removal_scope.sql",
    "0086_ministry_site_scope_and_developer_profile_guard.sql",
  ]) {
    await db.exec(read(`supabase/migrations/${m}`));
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
async function owner<T = Record<string, unknown>[]>(run: Runner, sql: string) {
  const claims = String((await run("select coalesce(current_setting('request.jwt.claims', true), '') as c"))[0].c);
  await run("reset role");
  await run("select set_config('request.jwt.claims', '', true)");
  const rows = await run(sql);
  await run("select set_config('request.jwt.claims', $1, true)", [claims]);
  await run("set local role authenticated");
  return rows as T;
}

type World = { org: string; m1: string; m2: string; sm: string; siteA: string; siteB: string };
async function world<T>(fn: (run: Runner, w: World) => Promise<T>) {
  return withRole("postgres", null, async (run) => {
    // 0125 protects developer accounts; this file revokes one on purpose, as the authorized owner
    await run("select set_config('mg.developer_change_authorized', '1', true)");
    await run(`insert into auth.users (id, email, raw_user_meta_data) values
      ('${XA}','xa@agrilib.test','{"name":"Xavier Admin"}'), ('${WK}','wk@agrilib.test','{"name":"Wale Worker"}'),
      ('${WK2}','wk2@agrilib.test','{"name":"Wanda Worker"}'), ('${SM}','sm@agrilib.test','{"name":"Sam Manager"}'),
      ('${ADM2}','adm2@ministry.test','{"name":"Second Admin"}'), ('${DEV}','dev@owner.test','{"name":"Dev Owner"}')`);
    await run(`update public.profiles set role = 'admin', scope = 'national', profile_complete = true where id in ('${ADM2}','${DEV}')`);
    await run(`insert into public.platform_developers (user_id) values ('${DEV}')`);
    const org = (await run("select id from public.organizations where name = 'AgriLib Mining'"))[0].id as string;
    await run(`update public.sites set organization_id = '${org}' where id in ('${f.siteA}','${f.siteB}')`);
    await run("set local role authenticated");
    await as(run, f.admin);
    const inv = (await run(`select public.mg_create_company_admin_invitation('${org}', 'xa@agrilib.test') as id`))[0].id;
    await as(run, XA);
    await run(`select public.mg_accept_invitation('${inv}')`);
    for (const [email, uid, role] of [["wk@agrilib.test", WK, "worker"], ["wk2@agrilib.test", WK2, "worker"], ["sm@agrilib.test", SM, "site_manager"]]) {
      await as(run, XA);
      const i = (await run(`select public.mg_create_org_invitation('${org}', '${email}', '${role}') as id`))[0].id;
      await as(run, uid);
      await run(`select public.mg_accept_invitation('${i}')`);
    }
    const ids = await owner(run, `select user_id, id from public.organization_members where user_id in ('${WK}','${WK2}','${SM}')`);
    const idOf = (u: string) => (ids as { user_id: string; id: string }[]).find((r) => r.user_id === u)!.id;
    const w = { org, m1: idOf(WK), m2: idOf(WK2), sm: idOf(SM), siteA: f.siteA, siteB: f.siteB };
    await as(run, XA);
    await run(`select public.mg_assign_member_site('${w.sm}', '${w.siteA}', 'Appointed site manager')`);
    await run(`select public.mg_assign_member_site('${w.m1}', '${w.siteA}', 'Rostered for day shift')`);
    await as(run, f.admin);
    return fn(run, w);
  });
}
const active = async (run: Runner, user: string, site: string) =>
  Number((await owner(run, `select count(*)::int n from public.site_assignments where user_id='${user}' and site_id='${site}' and revoked_at is null`))[0].n);

describe("a Ministry administrator no longer assigns company workers to sites", () => {
  test("assign, unassign and move are refused, and nothing changes", async () => {
    await world(async (run, w) => {
      const msg = /FORBIDDEN: only the company's own administrator assigns people to sites/;
      expect(await fails(run(`select public.mg_assign_member_site('${w.m2}', '${w.siteA}', 'Ministry rostering')`))).toMatch(msg);
      expect(await fails(run(`select public.mg_unassign_member_site('${w.m1}', '${w.siteA}', 'Ministry removal from site', true)`))).toMatch(msg);
      expect(await fails(run(`select public.mg_move_member_site('${w.m1}', '${w.siteA}', '${w.siteB}', 'Ministry reshuffle')`))).toMatch(msg);
      expect(await active(run, WK, f.siteA)).toBe(1);
      expect(await active(run, WK2, f.siteA)).toBe(0);
      expect(await active(run, WK, f.siteB)).toBe(0);
    });
  });

  test("the Ministry still reads the roster, the impact preview and the workforce (oversight)", async () => {
    await world(async (run, w) => {
      expect((await run(`select * from public.mg_site_roster('${w.siteA}')`)).length).toBeGreaterThan(0);
      expect(await fails(run(`select public.mg_member_site_impact('${w.m1}', '${w.siteA}')`))).toBe("");
      expect((await run(`select * from public.mg_company_workforce('${w.org}')`)).length).toBeGreaterThan(0);
    });
  });

  test("already true before 0086: the Ministry cannot change a role, invite a worker, or import people", async () => {
    await world(async (run, w) => {
      expect(await fails(run(`select public.mg_set_member_role('${w.m1}', 'safety_officer')`))).toMatch(/only a company administrator can change a role/);
      expect(await fails(run(`select public.mg_create_org_invitation('${w.org}', 'new@x.test', 'worker')`))).toMatch(/only a company administrator or onboarding officer can add a worker/);
      const imp = (await run(`select public.mg_import_start('${w.org}', gen_random_uuid(), 'f.csv', 1) as id`))[0].id;
      const res = await run(`select public.mg_import_apply('${imp}', '[{"row":1,"email":"imp@x.test","role":"worker","full_name":"Imp Worker"}]'::jsonb) as r`);
      expect(JSON.stringify(res[0].r)).toMatch(/"outcome": ?"error"/);
      const inv = await owner(run, "select count(*)::int n from public.organization_invitations where email = 'imp@x.test'");
      expect(inv[0].n).toBe(0);
    });
  });
});

describe("who still assigns", () => {
  test("the company's own administrator: assign, move, unassign", async () => {
    await world(async (run, w) => {
      await as(run, XA);
      await run(`select public.mg_assign_member_site('${w.m2}', '${w.siteA}', 'Rostered for day shift')`);
      await run(`select public.mg_assign_member_site('${w.m1}', '${w.siteB}', 'Second site')`);
      await run(`select public.mg_move_member_site('${w.m2}', '${w.siteA}', '${w.siteB}', 'Moved to the wash plant')`);
      await run(`select public.mg_unassign_member_site('${w.m1}', '${w.siteB}', 'Rotation ended', false)`);
      expect(await active(run, WK2, f.siteB)).toBe(1);
      expect(await active(run, WK, f.siteB)).toBe(0);
    });
  });

  test("an assigned site manager assigns workers of their own site, as before", async () => {
    await world(async (run, w) => {
      await as(run, SM);
      await run(`select public.mg_assign_member_site('${w.m2}', '${w.siteA}', 'Added to my site')`);
      expect(await active(run, WK2, f.siteA)).toBe(1);
      expect(await fails(run(`select public.mg_assign_member_site('${w.m2}', '${w.siteB}', 'Not my site')`))).toMatch(/FORBIDDEN/);
    });
  });

  test("a developer assigns, moves and unassigns", async () => {
    await world(async (run, w) => {
      await as(run, DEV);
      await run(`select public.mg_assign_member_site('${w.m2}', '${w.siteA}', 'Developer fix')`);
      await run(`select public.mg_move_member_site('${w.m2}', '${w.siteA}', '${w.siteB}', 'Developer fix')`);
      await run(`select public.mg_unassign_member_site('${w.m2}', '${w.siteB}', 'Developer fix', true)`);
      expect(await active(run, WK2, f.siteB)).toBe(0);
    });
  });
});

describe("site_assignments cannot be written by a client at all", () => {
  test("INSERT and UPDATE are refused for the Ministry, the company administrator and a worker; SELECT of one's own row stays", async () => {
    await world(async (run, w) => {
      for (const uid of [f.admin, XA, WK, DEV]) {
        await as(run, uid);
        expect(await fails(run(`insert into public.site_assignments (user_id, site_id, assigned_by) values ('${WK2}', '${w.siteB}', '${uid}')`))).toMatch(/permission denied/i);
        expect(await fails(run(`update public.site_assignments set revoked_at = now() where user_id = '${WK}'`))).toMatch(/permission denied/i);
        expect(await fails(run("delete from public.site_assignments"))).toMatch(/permission denied/i);
      }
      await as(run, WK);
      expect((await run("select * from public.site_assignments where user_id = auth.uid()")).length).toBe(1);
      expect(await active(run, WK, f.siteA)).toBe(1);
    });
  });

  test("the two write policies are gone and no client role holds a write privilege", async () => {
    await world(async (run) => {
      const pol = await owner(run, "select policyname from pg_policies where schemaname='public' and tablename='site_assignments' and cmd in ('INSERT','UPDATE','DELETE','ALL') and policyname <> 'mg_aal2_required'");
      expect(pol).toEqual([]);
      const g = await owner(run, "select count(*)::int n from information_schema.role_table_grants where table_schema='public' and table_name='site_assignments' and grantee in ('anon','authenticated','public') and privilege_type in ('INSERT','UPDATE','DELETE','TRUNCATE')");
      expect(g[0].n).toBe(0);
    });
  });
});

describe("developer accounts are edited by developers only", () => {
  test("a Ministry administrator cannot change a developer's profile, directly or through provisioning", async () => {
    await world(async (run) => {
      expect(await fails(run(`update public.profiles set role = null where id = '${DEV}'`))).toMatch(/FORBIDDEN: a developer account is managed by developers only/);
      expect(await fails(run(`update public.profiles set scope = 'county', county = 'Bomi' where id = '${DEV}'`))).toMatch(/managed by developers only/);
      expect(await fails(run(`select public.provision_user_by_email('dev@owner.test', 'supervisor', 'national', null, null)`))).toMatch(/managed by developers only/);
      expect((await owner(run, `select role::text r from public.profiles where id = '${DEV}'`))[0].r).toBe("admin");
    });
  });

  test("unchanged: a Ministry administrator still provisions other accounts; a developer edits anyone", async () => {
    await world(async (run) => {
      expect(await fails(run(`select public.provision_user_by_email('adm2@ministry.test', 'inspector', 'national', null, null)`))).toBe("");
      await as(run, DEV);
      expect(await fails(run(`select public.provision_user_by_email('adm2@ministry.test', 'admin', 'national', null, null)`))).toBe("");
      expect(await fails(run(`update public.profiles set name = 'Dev Owner (edited)' where id = '${DEV}'`))).toBe("");
    });
  });

  test("a revoked developer is an ordinary account again", async () => {
    await world(async (run) => {
      await owner(run, `update public.platform_developers set revoked_at = now() where user_id = '${DEV}'`);
      await as(run, f.admin);
      expect(await fails(run(`select public.provision_user_by_email('dev@owner.test', 'inspector', 'national', null, null)`))).toBe("");
    });
  });
});

describe("the rollback", () => {
  test("restores the previous behaviour", async () => {
    await world(async (run, w) => {
      await run("reset role");
      await (await getDb()).exec(strip(read("supabase/maintenance/rollback_0086_site_scope_and_developer_profile_guard.sql")));
      await run("set local role authenticated");
      await as(run, f.admin);
      await run(`select public.mg_assign_member_site('${w.m2}', '${w.siteA}', 'Ministry rostering')`);
      await run(`update public.profiles set name = name where id = '${DEV}'`);
      expect(await fails(run(`insert into public.site_assignments (user_id, site_id, assigned_by) values ('${WK2}', '${w.siteB}', '${f.admin}')`))).toBe("");
    });
  });
});

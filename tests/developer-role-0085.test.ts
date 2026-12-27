// ---------------------------------------------------------------------------
// Migration 0085 — platform DEVELOPER accounts, and a narrower Ministry removal power.
// Boundaries under test:
//   * a Ministry administrator can no longer suspend / remove / block / revoke a company's ordinary staff, nor see or
//     delete company accounts; they still handle company ADMINISTRATORS and Ministry accounts;
//   * a company's own administrator is unchanged;
//   * a developer (allowlisted, verified, active) can do all of it, and no Ministry account can see or remove one;
//   * the allowlist is closed to every client role; revocation, an unverified email or a deleted account end the powers;
//   * opening a CONFIDENTIAL identity is not something being a developer grants.
// Every case runs inside a rolled-back transaction.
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
const WK = "aaaaaaaa-0000-4000-8000-0000000000c1"; // AgriLib worker
const REG = "aaaaaaaa-0000-4000-8000-000000000091"; // registrar (Ministry)
const ADM2 = "aaaaaaaa-0000-4000-8000-0000000000e9"; // a second Ministry administrator
const DEV = "aaaaaaaa-0000-4000-8000-0000000000d1"; // a developer (role admin, allowlisted)

beforeAll(async () => {
  f = await getFixture();
  // Other files replay older migrations onto the shared database (0026, 0027, 0039, 0055 …), which puts back old constraints and
  // function bodies. This file states the migrations it depends on, in order, as company-member-discipline.test.ts does.
  const db = await getDb();
  for (const m of [
    "0024_self_service_tenant_lockdown.sql", "0025_company_status_membership_invitations.sql", "0026_company_workforce.sql",
    "0027_site_scoped_access.sql", "0028_account_names_invitation_cleanup.sql", "0029_onboarding_officer_bulk_import.sql",
    "0030_registrar_role_value.sql", "0031_company_registrar.sql", "0032_government_roles_hold_no_company.sql",
    "0033_companies_are_registered_not_typed.sql", "0034_company_notifications.sql", "0035_profile_settings_photo_deletion.sql",
    "0036_site_scoped_update_policies.sql", "0037_company_profile_and_site_requests.sql", "0038_company_activity_history.sql",
    "0039_oversight_and_admin_user_removal.sql", "0048_close_admin_bootstrap.sql", "0049_public_user_identity.sql",
    "0050_public_reports_feedback.sql", "0052_public_content.sql", "0055_company_member_discipline.sql", "0065_site_code_hardening.sql",
    "0066_county_reject_digits.sql", "0085_developer_role_and_ministry_removal_scope.sql",
  ]) {
    await db.exec(read(`supabase/migrations/${m}`));
  }
});

const as = (run: Runner, uid: string, extra = "") =>
  run(`select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"${extra}}', true)`);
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

type World = { orgA: string; worker: string; companyAdmin: string };
async function world<T>(fn: (run: Runner, c: World) => Promise<T>, grantDeveloper = true) {
  return withRole("postgres", null, async (run) => {
    // 0125 protects developer accounts; these scenarios revoke or delete one on purpose, as the authorized owner
    await run("select set_config('mg.developer_change_authorized', '1', true)");
    await run(`insert into auth.users (id, email, raw_user_meta_data) values
      ('${XA}','xa@agrilib.test','{"name":"Xavier Admin"}'), ('${WK}','wk@agrilib.test','{"name":"Wale Worker"}'),
      ('${REG}','reg@ministry.test','{"name":"Rita Registrar"}'), ('${ADM2}','adm2@ministry.test','{"name":"Second Admin"}'),
      ('${DEV}','dev@owner.test','{"name":"Dev Owner"}')`);
    await run(`update public.profiles set role = 'registrar', scope = 'national', profile_complete = true where id = '${REG}'`);
    await run(`update public.profiles set role = 'admin', scope = 'national', profile_complete = true where id in ('${ADM2}','${DEV}')`);
    if (grantDeveloper) await run(`insert into public.platform_developers (user_id) values ('${DEV}')`);
    const orgA = (await run("select id from public.organizations where name = 'AgriLib Mining'"))[0].id as string;
    await run("set local role authenticated");
    await as(run, f.admin);
    const inv = (await run(`select public.mg_create_company_admin_invitation('${orgA}', 'xa@agrilib.test') as id`))[0].id;
    await as(run, XA);
    await run(`select public.mg_accept_invitation('${inv}')`);
    const w = (await run(`select public.mg_create_org_invitation('${orgA}', 'wk@agrilib.test', 'worker') as id`))[0].id;
    await as(run, WK);
    await run(`select public.mg_accept_invitation('${w}')`);
    const ids = await owner(run, `select user_id, id from public.organization_members where user_id in ('${XA}','${WK}')`);
    const idOf = (u: string) => (ids as { user_id: string; id: string }[]).find((r) => r.user_id === u)!.id;
    await as(run, f.admin);
    return fn(run, { orgA, worker: idOf(WK), companyAdmin: idOf(XA) });
  });
}

describe("a Ministry administrator no longer removes a company's ordinary staff", () => {
  test("suspend, remove, block and the older revoke are all refused; reinstating a suspended worker too", async () => {
    await world(async (run, { worker }) => {
      for (const sql of [
        `select public.mg_suspend_member('${worker}', 'Unsafe behaviour on site 2')`,
        `select public.mg_remove_member('${worker}', 'No longer employed')`,
        `select public.mg_block_member('${worker}', 'Repeated violations')`,
        `select public.mg_revoke_member('${worker}')`,
      ]) {
        expect(await fails(run(sql))).toMatch(/FORBIDDEN: only the company's own administrator/);
      }
      const st = await owner(run, `select status from public.organization_members where id = '${worker}'`);
      expect(st[0]).toMatchObject({ status: "active" });
    });
  });

  test("the company's own administrator is unchanged", async () => {
    await world(async (run, { worker }) => {
      await as(run, XA);
      await run(`select public.mg_suspend_member('${worker}', 'Unsafe behaviour on site 2')`);
      await run(`select public.mg_reinstate_member('${worker}')`);
      await run(`select public.mg_remove_member('${worker}', 'No longer employed')`);
      expect((await owner(run, `select status from public.organization_members where id = '${worker}'`))[0]).toMatchObject({ status: "revoked" });
    });
  });

  test("the Ministry still suspends, reinstates and removes company ADMINISTRATORS", async () => {
    await world(async (run, { companyAdmin }) => {
      await run(`select public.mg_suspend_member('${companyAdmin}', 'Licence suspended pending review')`);
      await run(`select public.mg_reinstate_member('${companyAdmin}')`);
      await run(`select public.mg_remove_member('${companyAdmin}', 'Company administrator replaced')`);
      expect((await owner(run, `select status from public.organization_members where id = '${companyAdmin}'`))[0]).toMatchObject({ status: "revoked" });
    });
  });

  test("the Ministry keeps its oversight of companies: it still reads the company's team", async () => {
    await world(async (run, { orgA }) => {
      const team = await run(`select email from public.mg_company_team('${orgA}')`);
      expect(team.map((r) => r.email)).toContain("wk@agrilib.test");
    });
  });
});

describe("a developer keeps every removal power", () => {
  test("handles company staff and company administrators alike, through every path", async () => {
    await world(async (run, { worker, companyAdmin }) => {
      await as(run, DEV);
      await run(`select public.mg_suspend_member('${worker}', 'Unsafe behaviour on site 2')`);
      await run(`select public.mg_reinstate_member('${worker}')`);
      await run(`select public.mg_revoke_member('${worker}')`);
      await run(`select public.mg_remove_member('${companyAdmin}', 'Company administrator replaced')`);
      expect((await owner(run, `select status from public.organization_members where id = '${worker}'`))[0]).toMatchObject({ status: "revoked" });
    });
  });

  test("passes every permission and admin check, whatever its profile role says", async () => {
    await world(async (run) => {
      await as(run, DEV);
      expect((await run("select public.mg_is_developer() as v"))[0].v).toBe(true);
      expect((await run("select public.mg_has_permission('anything.at.all') as v"))[0].v).toBe(true);
      await owner(run, `update public.profiles set role = null where id = '${DEV}'`);
      await as(run, DEV);
      expect((await run("select public.mg_is_admin() as v"))[0].v).toBe(true);
      // a Ministry administrator does not
      await as(run, ADM2);
      expect((await run("select public.mg_is_developer() as v"))[0].v).toBe(false);
      expect((await run("select public.mg_has_permission('anything.at.all') as v"))[0].v).toBe(false);
    });
  });
});

describe("account removal and the directory", () => {
  test("a Ministry administrator sees and removes Ministry accounts only, never a developer's", async () => {
    await world(async (run) => {
      const seen = (await run("select email, role from public.mg_admin_user_directory(null, 50, 0)")).map((r) => r.email as string);
      expect(seen).toContain("adm2@ministry.test");
      expect(seen).toContain("reg@ministry.test");
      for (const hidden of ["wk@agrilib.test", "xa@agrilib.test", "dev@owner.test"]) expect(seen).not.toContain(hidden);
      for (const target of [WK, XA, DEV]) {
        expect(await fails(run(`select public.mg_admin_account_deletion_blockers('${target}')`))).toMatch(/FORBIDDEN: a Ministry administrator removes Ministry accounts only/);
        expect(await fails(run(`select public.mg_admin_prepare_account_deletion('${target}', 'x@y.test')`))).toMatch(/FORBIDDEN: a Ministry administrator removes Ministry accounts only/);
      }
      // a Ministry account is still within reach
      expect(await fails(run(`select public.mg_admin_account_deletion_blockers('${REG}')`))).toBe("");
    });
  });

  test("a developer sees every account and may remove company accounts", async () => {
    await world(async (run) => {
      await as(run, DEV);
      const seen = (await run("select email from public.mg_admin_user_directory(null, 50, 0)")).map((r) => r.email as string);
      for (const e of ["wk@agrilib.test", "xa@agrilib.test", "adm2@ministry.test", "dev@owner.test"]) expect(seen).toContain(e);
      expect(await fails(run(`select public.mg_admin_account_deletion_blockers('${WK}')`))).toBe("");
      expect(await fails(run(`select public.mg_admin_prepare_account_deletion('${WK}', 'wk@agrilib.test')`))).toBe("");
    });
  });
});

describe("what makes a developer, and who can write the allowlist", () => {
  test("revoked, unverified, deleted, anonymous and never-listed accounts are not developers", async () => {
    await world(async (run) => {
      const probe = async (sql: string, extra = "") => {
        await owner(run, sql);
        await as(run, DEV, extra);
        return (await run("select public.mg_is_developer() as v"))[0].v;
      };
      expect(await probe("select 1")).toBe(true);
      expect(await probe(`update public.platform_developers set revoked_at = now() where user_id = '${DEV}'`)).toBe(false);
      expect(await probe(`update public.platform_developers set revoked_at = null where user_id = '${DEV}'`)).toBe(true);
      expect(await probe(`update auth.users set email_confirmed_at = null where id = '${DEV}'`)).toBe(false);
      expect(await probe(`update auth.users set email_confirmed_at = now() where id = '${DEV}'`)).toBe(true);
      expect(await probe("select 1", ',"is_anonymous":true')).toBe(false);
      expect(await probe(`update public.profiles set deleted_at = now() where id = '${DEV}'`)).toBe(false);
      await as(run, ADM2);
      expect((await run("select public.mg_is_developer() as v"))[0].v).toBe(false);
    });
  });

  test("no client role can read or write the allowlist; changes are audited", async () => {
    await world(async (run) => {
      for (const uid of [f.admin, DEV, XA]) {
        await as(run, uid);
        expect(await fails(run("select * from public.platform_developers"))).toMatch(/permission denied/i);
        expect(await fails(run(`insert into public.platform_developers (user_id) values ('${WK}')`))).toMatch(/permission denied/i);
        expect(await fails(run("update public.platform_developers set revoked_at = null"))).toMatch(/permission denied/i);
      }
      await owner(run, `update public.platform_developers set revoked_at = now() where user_id = '${DEV}'`);
      const a = await owner(run, "select action from public.audit_log where entity_type = 'platform_developers' order by created_at");
      expect(a.map((r) => r.action)).toEqual(expect.arrayContaining(["platform_developers.insert", "platform_developers.update"]));
    });
  });

  test("being a developer does not open a confidential identity", () => {
    for (const m of ["0047_worker_voice.sql", "0051_ministry_voice.sql"]) {
      const body = read(`supabase/migrations/${m}`);
      const fn = body.slice(body.search(/create or replace function public\.mg_(wv|mv)_identity/));
      expect(fn.slice(0, 2500)).not.toMatch(/mg_is_developer|mg_has_permission|mg_is_admin/);
    }
  });
});

describe("the owner scripts", () => {
  test("grant_developer.sql grants only verified, active administrators; revoke_developer.sql ends it", async () => {
    await world(async (run) => {
      const grant = read("supabase/maintenance/grant_developer.sql")
        .replace("replace-with-email-1@example.org", "adm2@ministry.test") // an admin, verified
        .replace("replace-with-email-2@example.org", "wk@agrilib.test"); // not an admin: skipped
      const got = await owner(run, grant);
      expect(got.length).toBe(1);
      await as(run, ADM2);
      expect((await run("select public.mg_is_developer() as v"))[0].v).toBe(true);
      const revoke = read("supabase/maintenance/revoke_developer.sql").replace("replace-with-email@example.org", "adm2@ministry.test");
      expect((await owner(run, revoke)).length).toBe(1);
      await as(run, ADM2);
      expect((await run("select public.mg_is_developer() as v"))[0].v).toBe(false);
    }, false);
  });

  test("the rollback restores the previous behaviour and removes the allowlist", async () => {
    await world(async (run, { worker }) => {
      await run("reset role");
      await (await getDb()).exec(strip(read("supabase/maintenance/rollback_0085_developer_role.sql"))); // several statements: run raw
      await run("set local role authenticated");
      await as(run, f.admin);
      await run(`select public.mg_suspend_member('${worker}', 'Unsafe behaviour on site 2')`); // the Ministry can again
      expect((await run("select count(*) n from public.mg_admin_user_directory('wk@agrilib', 10, 0)"))[0].n).toBe(1);
      const t = await owner(run, "select to_regclass('public.platform_developers') as t");
      expect(t[0].t).toBeNull();
    });
  });
});

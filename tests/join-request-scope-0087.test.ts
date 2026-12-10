// ---------------------------------------------------------------------------
// Migration 0087 — company join requests are decided by the company's own administrator (or a developer) only.
// Also pins, for the record, what was ALREADY true: a company administrator acts on their own company only.
// ---------------------------------------------------------------------------
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, getFixture, withRole, type Runner } from "./helpers/pglite-db";

let f: Awaited<ReturnType<typeof getFixture>>;
const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const strip = (s: string) => s.replace(/^begin;$/m, "").replace(/^commit;$/m, "");

const XA = "aaaaaaaa-0000-4000-8000-0000000000a1"; // AgriLib administrator
const YA = "aaaaaaaa-0000-4000-8000-0000000000a2"; // OreCo administrator (a different company)
const WK = "aaaaaaaa-0000-4000-8000-0000000000c1"; // AgriLib worker
const J1 = "aaaaaaaa-0000-4000-8000-0000000000f1"; // asks to join AgriLib
const J2 = "aaaaaaaa-0000-4000-8000-0000000000f2"; // asks to join AgriLib
const DEV = "aaaaaaaa-0000-4000-8000-0000000000d1"; // developer

beforeAll(async () => {
  f = await getFixture();
  const db = await getDb();
  for (const m of [
    "0024_self_service_tenant_lockdown.sql", "0025_company_status_membership_invitations.sql", "0026_company_workforce.sql",
    "0027_site_scoped_access.sql", "0028_account_names_invitation_cleanup.sql", "0029_onboarding_officer_bulk_import.sql",
    "0030_registrar_role_value.sql", "0031_company_registrar.sql", "0032_government_roles_hold_no_company.sql",
    "0033_companies_are_registered_not_typed.sql", "0034_company_notifications.sql", "0035_profile_settings_photo_deletion.sql",
    "0036_site_scoped_update_policies.sql", "0037_company_profile_and_site_requests.sql", "0038_company_activity_history.sql",
    "0039_oversight_and_admin_user_removal.sql", "0044_role_assignment_and_emergency_contacts.sql", "0048_close_admin_bootstrap.sql",
    "0049_public_user_identity.sql", "0050_public_reports_feedback.sql", "0052_public_content.sql",
    "0054_company_supervisor_role.sql", "0055_company_member_discipline.sql", "0065_site_code_hardening.sql",
    "0066_county_reject_digits.sql", "0080_site_assignment_reason_move_notify.sql",
    "0085_developer_role_and_ministry_removal_scope.sql", "0086_ministry_site_scope_and_developer_profile_guard.sql",
    "0087_company_join_requests_company_admin_only.sql",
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

type World = { orgA: string; orgB: string; req1: string; req2: string; worker: string };
async function world<T>(fn: (run: Runner, w: World) => Promise<T>) {
  return withRole("postgres", null, async (run) => {
    await run(`insert into auth.users (id, email, raw_user_meta_data) values
      ('${XA}','xa@agrilib.test','{"name":"Xavier Admin"}'), ('${YA}','ya@oreco.test','{"name":"Yara Admin"}'),
      ('${WK}','wk@agrilib.test','{"name":"Wale Worker"}'), ('${J1}','j1@mail.test','{"name":"Joiner One"}'),
      ('${J2}','j2@mail.test','{"name":"Joiner Two"}'), ('${DEV}','dev@owner.test','{"name":"Dev Owner"}')`);
    await run(`update public.profiles set role = 'admin', scope = 'national', profile_complete = true where id = '${DEV}'`);
    await run(`insert into public.platform_developers (user_id) values ('${DEV}')`);
    const orgA = (await run("select id from public.organizations where name = 'AgriLib Mining'"))[0].id as string;
    const orgB = (await run("select id from public.organizations where name = 'OreCo Liberia'"))[0].id as string;
    await run("set local role authenticated");
    await as(run, f.admin);
    for (const [org, email, uid] of [[orgA, "xa@agrilib.test", XA], [orgB, "ya@oreco.test", YA]]) {
      const inv = (await run(`select public.mg_create_company_admin_invitation('${org}', '${email}') as id`))[0].id;
      await as(run, uid);
      await run(`select public.mg_accept_invitation('${inv}')`);
      await as(run, f.admin);
    }
    await as(run, XA);
    const w = (await run(`select public.mg_create_org_invitation('${orgA}', 'wk@agrilib.test', 'worker') as id`))[0].id;
    await as(run, WK);
    await run(`select public.mg_accept_invitation('${w}')`);
    await as(run, J1);
    const req1 = (await run(`select public.mg_request_membership('${orgA}') as id`))[0].id as string;
    await as(run, J2);
    const req2 = (await run(`select public.mg_request_membership('${orgA}') as id`))[0].id as string;
    const worker = (await owner(run, `select id from public.organization_members where user_id = '${WK}'`))[0].id as string;
    await as(run, f.admin);
    return fn(run, { orgA, orgB, req1, req2, worker });
  });
}
const status = async (run: Runner, id: string) =>
  (await owner(run, `select status from public.organization_members where id = '${id}'`))[0].status;

describe("a Ministry administrator does not decide company join requests", () => {
  test("reject and approve are both refused; the request stays pending", async () => {
    await world(async (run, { req1, req2 }) => {
      const msg = /FORBIDDEN: only the company's own administrator decides join requests/;
      expect(await fails(run(`select public.mg_decide_membership_request('${req1}', false)`))).toMatch(msg);
      expect(await fails(run(`select public.mg_decide_membership_request('${req2}', true, 'worker')`))).toMatch(msg);
      expect(await status(run, req1)).toBe("pending");
      expect(await status(run, req2)).toBe("pending");
    });
  });

  test("the Ministry still reads the company's pending requests (oversight)", async () => {
    await world(async (run, { orgA }) => {
      const pending = await run(`select email from public.mg_company_workforce('${orgA}') where status = 'pending'`);
      expect(pending.map((r) => r.email).sort()).toEqual(["j1@mail.test", "j2@mail.test"]);
    });
  });
});

describe("a company administrator acts on their own company only (already true; pinned)", () => {
  test("the other company's administrator can neither decide, discipline nor assign", async () => {
    await world(async (run, { req1, worker }) => {
      await as(run, YA);
      expect(await fails(run(`select public.mg_decide_membership_request('${req1}', false)`))).toMatch(/FORBIDDEN/);
      expect(await fails(run(`select public.mg_decide_membership_request('${req1}', true, 'worker')`))).toMatch(/FORBIDDEN/);
      expect(await fails(run(`select public.mg_suspend_member('${worker}', 'Unsafe behaviour on site 2')`))).toMatch(/FORBIDDEN/);
      expect(await fails(run(`select public.mg_remove_member('${worker}', 'No longer employed')`))).toMatch(/FORBIDDEN/);
      expect(await fails(run(`select public.mg_assign_member_site('${worker}', '${f.siteA}', 'Poaching a worker')`))).toMatch(/FORBIDDEN/);
      expect(await fails(run(`select public.mg_set_member_role('${worker}', 'safety_officer')`))).toMatch(/FORBIDDEN/);
      expect(await status(run, req1)).toBe("pending");
      expect(await status(run, worker)).toBe("active");
    });
  });

  test("the company's own administrator approves and rejects", async () => {
    await world(async (run, { req1, req2 }) => {
      await as(run, XA);
      await run(`select public.mg_decide_membership_request('${req1}', true, 'worker')`);
      await run(`select public.mg_decide_membership_request('${req2}', false)`);
      expect(await status(run, req1)).toBe("active");
      expect(await status(run, req2)).toBe("rejected");
    });
  });
});

describe("a developer keeps the company administrator's workforce acts", () => {
  test("decides join requests, changes a role and invites a worker", async () => {
    await world(async (run, { orgA, req1, req2, worker }) => {
      await as(run, DEV);
      await run(`select public.mg_decide_membership_request('${req1}', true, 'worker')`);
      await run(`select public.mg_decide_membership_request('${req2}', false)`);
      await run(`select public.mg_set_member_role('${worker}', 'safety_officer')`);
      await run(`select public.mg_create_org_invitation('${orgA}', 'new@x.test', 'worker')`);
      expect(await status(run, req1)).toBe("active");
      expect(await status(run, req2)).toBe("rejected");
      expect((await owner(run, `select org_role from public.organization_members where id = '${worker}'`))[0].org_role).toBe("safety_officer");
    });
  });

  test("the Ministry still cannot change a role or invite a worker (pinned)", async () => {
    await world(async (run, { orgA, worker }) => {
      expect(await fails(run(`select public.mg_set_member_role('${worker}', 'safety_officer')`))).toMatch(/only a company administrator/);
      expect(await fails(run(`select public.mg_create_org_invitation('${orgA}', 'new@x.test', 'worker')`))).toMatch(/only a company administrator or onboarding officer/);
    });
  });
});

describe("the rollback", () => {
  test("restores the previous behaviour", async () => {
    await world(async (run, { req2 }) => {
      await run("reset role");
      await (await getDb()).exec(strip(read("supabase/maintenance/rollback_0087_company_join_requests.sql")));
      await run("set local role authenticated");
      await as(run, f.admin);
      await run(`select public.mg_decide_membership_request('${req2}', false)`); // the Ministry could reject before 0087
      expect(await status(run, req2)).toBe("rejected");
    });
  });
});

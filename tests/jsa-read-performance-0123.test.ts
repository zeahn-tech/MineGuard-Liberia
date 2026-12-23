/* eslint-disable @typescript-eslint/no-explicit-any */
// Migration 0123: faster JSA read policy. Access must be identical to 0122 for every account.
import { describe, expect, test } from "bun:test";
import { getFixture, replayMigrations, withRole, IDS, type Runner } from "./helpers/pglite-db";

const P = {
  worker: "dddddddd-0118-4000-8000-000000000001", worker2: "dddddddd-0118-4000-8000-000000000002",
  supervisor: "dddddddd-0118-4000-8000-000000000003", companyAdmin: "dddddddd-0118-4000-8000-000000000004",
  gcm: "dddddddd-0118-4000-8000-000000000005", registrar: "dddddddd-0118-4000-8000-000000000006",
  suspended: "dddddddd-0118-4000-8000-000000000007",
};
const J = (n: number) => `eeeeeeee-0118-4000-8000-${String(n).padStart(12, "0")}`;
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const hz = (items: [string, string][]) => JSON.stringify(items.map(([h, r]) => ({ hazard: h, consequence: "Injury", risk_level: r, control: "Control in place", source: "person" })));

async function owner(run: Runner) { await run("reset role"); await run("set local request.jwt.claims = ''"); }
async function as(run: Runner, id: string, extra: Record<string, unknown> = {}) {
  await run("reset role"); await run("set local role authenticated");
  await run(`set local request.jwt.claims = '${JSON.stringify({ sub: id, role: "authenticated", ...extra })}'`);
}
const fails = async (run: Runner, id: string, sql: string) => { await as(run, id); try { await run("savepoint s"); await run(sql); return ""; } catch (e) { await run("rollback to savepoint s"); return String(e); } finally { await owner(run); } };
const rows = async (run: Runner, id: string, sql: string) => { await as(run, id); try { return (await run(sql)) as any[]; } finally { await owner(run); } };

/** Fixture + a small company team and extra people, in one rolled-back transaction. */
async function world<T>(fn: (run: Runner) => Promise<T>): Promise<T> {
  await getFixture();
  // Other test files replay older migrations into the shared test database (e.g. 0029 restores an org_role check without
  // "supervisor", and 0043 drops supervisors as JSA reviewers until 0109), so re-apply what this suite depends on.
  await replayMigrations(["0054_company_supervisor_role.sql", "0055_company_member_discipline.sql", "0109_jsa_supervisor_review_and_admin_auto_approve.sql", "0118_notification_role_targeting.sql", "0119_jsa_regulatory_integration.sql", "0120_jsa_push_notifications.sql", "0121_jsa_photos_declaration_incident_links.sql", "0122_jsa_photo_integrity_draft_privacy.sql", "0123_jsa_read_performance.sql"]);
  return withRole("postgres", null, async (run) => {
    for (const [k, id] of Object.entries(P)) {
      await run(`insert into auth.users (id, email, raw_user_meta_data) values ('${id}', '${k}@t0119.test', '{"name":"${k[0].toUpperCase() + k.slice(1)} T"}')`);
    }
    const orgA = ((await run(`select id from public.organizations where name = 'AgriLib Mining'`))[0] as any).id;
    await run(`update public.profiles set role='inspector', scope='county', county='Grand Cape Mount', profile_complete=true where id='${P.gcm}'`);
    await run(`update public.profiles set role='registrar', scope='national', profile_complete=true where id='${P.registrar}'`);
    for (const [id, role] of [[P.worker, "worker"], [P.worker2, "worker"], [P.supervisor, "supervisor"], [P.companyAdmin, "company_admin"], [P.suspended, "supervisor"]] as const) {
      await run(`update public.profiles set role='operator', profile_complete=true, organization_id='${orgA}' where id='${id}'`);
      // setting the profile's organisation already creates a membership; give it the role (and status) this test needs
      const st = id === P.suspended ? "suspended" : "active";
      await run(`with upd as (update public.organization_members set org_role = '${role}', status = '${st}' where user_id = '${id}' and organization_id = '${orgA}' returning 1)
                 insert into public.organization_members (organization_id, user_id, org_role, status)
                 select '${orgA}', '${id}', '${role}', '${st}' where not exists (select 1 from upd)`);
    }
    for (const id of [P.worker, P.worker2, P.supervisor, P.suspended]) {
      await run(`insert into public.site_assignments (user_id, site_id) values ('${id}', '${IDS.siteA}')`);
    }
    return fn(run);
  });
}
/** A submitted-or-later JSA written directly (the setup owner), without going through the workflow. */
async function jsa(run: Runner, n: number, o: { site?: string; by?: string; status?: string; hazards?: [string, string][]; date?: string; sub?: string; auto?: boolean; note?: string } = {}) {
  const status = o.status ?? "approved";
  await run(`insert into public.job_safety_analyses (id, site_id, prepared_by, task_description, location_area, job_date, hazards, ppe, status, idempotency_key,
              submitted_at, reviewed_by, reviewed_at, review_note, auto_approved)
             values (${q(J(n))}, '${o.site ?? IDS.siteA}', '${o.by ?? P.worker}', ${q(`Routine task number ${n} at the pit`)}, 'Pit', '${o.date ?? "2026-11-10"}',
                     ${q(hz(o.hazards ?? [["Fall of ground", "high"]]))}::jsonb, '[]'::jsonb, '${status}', 'k-0118-${n}-abcdefgh',
                     ${status === "draft" ? "null" : `'${o.sub ?? "2026-11-10T09:00:00Z"}'`},
                     ${status === "approved" || status === "rejected" ? `'${IDS.admin}'` : "null"}, ${status === "approved" || status === "rejected" ? `'${o.sub ?? "2026-11-10T09:00:00Z"}'` : "null"},
                     ${o.note ? q(o.note) : "null"}, ${o.auto ?? false})`);
  return J(n);
}
const draft = async (run: Runner, n: number, by = P.worker, site = IDS.siteA) => {
  await run(`insert into public.job_safety_analyses (id, site_id, prepared_by, task_description, location_area, job_date, hazards, ppe, status, idempotency_key)
             values (${q(J(n))}, '${site}', '${by}', 'Confidential blasting sequence', 'Pit', '2026-12-01', ${q(hz([["Fall of ground", "high"]]))}::jsonb, '[]'::jsonb, 'draft', 'k-0118-${n}-abcdefgh')`);
  return J(n);
};

const M = "0123_jsa_read_performance.sql";
const snapshot = async (run: Runner) => {
  const users = (await run("select id from auth.users order by id")).map((u: any) => u.id as string);
  const seen: Record<string, string[]> = {};
  for (const u of users) seen[u] = (await rows(run, u, "select id from public.job_safety_analyses order by id")).map((r: any) => r.id);
  return seen;
};
describe("0123 — JSA read performance", () => {
  test("every account reads exactly the same JSAs before and after, drafts included", async () => {
    await world(async (run) => {
      // world() has applied 0123; put the 0122 policy back to take the reference picture
      await run(`drop policy "jsa read" on public.job_safety_analyses`);
      await run(`create policy "jsa read" on public.job_safety_analyses for select to authenticated using (
        prepared_by = auth.uid() or public.mg_can_review_jsa(site_id)
        or (status <> 'draft' and public.mg_has_permission('jsa.read') and exists (
              select 1 from public.sites s where s.id = site_id
                 and public.mg_can_access_site_row(s.id, s.county, s.district, s.operator_name, s.organization_id))))`);
      await draft(run, 96);
      await jsa(run, 97);
      const before = await snapshot(run);
      await run(`drop policy "jsa read" on public.job_safety_analyses`);
      await run(`create policy "jsa read" on public.job_safety_analyses for select to authenticated using (
        prepared_by = (select auth.uid())
        or site_id = any ((select public.mg_jsa_review_site_ids())::uuid[])
        or (status <> 'draft' and site_id = any ((select public.mg_jsa_oversight_site_ids())::uuid[])))`);
      const after = await snapshot(run);
      expect(after).toEqual(before);
      expect(Object.values(after).some((v) => v.length > 0)).toBe(true);
      expect(Object.values(after).some((v) => v.length === 0)).toBe(true);
    });
  });
  test("the permission functions are not callable without signing in", async () => {
    await world(async (run) => {
      const r = (await run(`select has_function_privilege('anon', 'public.mg_jsa_review_site_ids()', 'execute') a, has_function_privilege('anon', 'public.mg_jsa_oversight_site_ids()', 'execute') b`))[0] as any;
      expect([r.a, r.b]).toEqual([false, false]);
    });
  });
});

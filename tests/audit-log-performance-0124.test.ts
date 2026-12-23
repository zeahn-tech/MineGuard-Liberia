/* eslint-disable @typescript-eslint/no-explicit-any */
// Migration 0124: faster audit log reads. Every account must see exactly the same entries as under 0122.
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
const rows = async (run: Runner, id: string, sql: string) => { await as(run, id); try { return (await run(sql)) as any[]; } finally { await owner(run); } };

/** Fixture + a small company team and extra people, in one rolled-back transaction. */
async function world<T>(fn: (run: Runner) => Promise<T>): Promise<T> {
  await getFixture();
  // Other test files replay older migrations into the shared test database (e.g. 0029 restores an org_role check without
  // "supervisor", and 0043 drops supervisors as JSA reviewers until 0109), so re-apply what this suite depends on.
  await replayMigrations(["0054_company_supervisor_role.sql", "0055_company_member_discipline.sql", "0109_jsa_supervisor_review_and_admin_auto_approve.sql", "0118_notification_role_targeting.sql", "0119_jsa_regulatory_integration.sql", "0120_jsa_push_notifications.sql", "0121_jsa_photos_declaration_incident_links.sql", "0122_jsa_photo_integrity_draft_privacy.sql", "0123_jsa_read_performance.sql", "0124_audit_log_read_performance.sql"]);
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

const snapshot = async (run: Runner) => {
  const users = (await run("select id from auth.users order by id")).map((u: any) => u.id as string);
  const seen: Record<string, string[]> = {};
  for (const u of users) seen[u] = (await rows(run, u, "select id from public.audit_log order by id")).map((r: any) => String(r.id));
  return seen;
};
const policy = (file: string) => {
  const sql = readFileSync(join(process.cwd(), "supabase", file), "utf8");
  const found = /create policy "audit staff read"[\s\S]*?\n\s*\)\);/.exec(sql);
  if (!found) throw new Error("policy not found in " + file);
  return found[0];
};
const usePolicy = async (run: Runner, file: string) => {
  await run(`drop policy "audit staff read" on public.audit_log`);
  await run(policy(file));
};
describe("0124 — audit log read performance", () => {
  test("every account reads exactly the same audit entries before and after", async () => {
    await world(async (run) => {
      await draft(run, 98);
      await jsa(run, 99);
      await usePolicy(run, "maintenance/rollback_0124_audit_log_read_performance.sql");
      const before = await snapshot(run);
      await usePolicy(run, "migrations/0124_audit_log_read_performance.sql");
      const after = await snapshot(run);
      expect(after).toEqual(before);
      expect(Object.values(after).some((v) => v.length > 0)).toBe(true);
      expect(Object.values(after).some((v) => v.length === 0)).toBe(true);
    });
  });
  test("draft ids are given only to audit readers, and the indexes exist", async () => {
    await world(async (run) => {
      await draft(run, 100);
      const worker = await rows(run, P.worker, "select cardinality(public.mg_jsa_draft_ids()) n");
      expect((worker[0] as any).n).toBe(0);
      const ministry = await rows(run, IDS.admin, "select cardinality(public.mg_jsa_draft_ids()) n");
      expect((ministry[0] as any).n).toBeGreaterThan(0);
      const idx = (await run("select indexname from pg_indexes where schemaname = 'public' and indexname in ('audit_log_created_idx','audit_log_entity_idx','jsa_draft_idx')")) as any[];
      expect(idx.length).toBe(3);
      const anon = (await run("select has_function_privilege('anon', 'public.mg_jsa_draft_ids()', 'execute') a"))[0] as any;
      expect(anon.a).toBe(false);
    });
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any */
// Migration 0122: photo files are fixed once recorded, Ministry cannot read drafts, search matches hazards.
import { describe, expect, test } from "bun:test";
import { ADD_JSA_PHOTOS_SQL, getFixture, replayMigrations, withRole, IDS, type Runner } from "./helpers/pglite-db";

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
  await replayMigrations(["0054_company_supervisor_role.sql", "0055_company_member_discipline.sql", "0109_jsa_supervisor_review_and_admin_auto_approve.sql", "0118_notification_role_targeting.sql", "0119_jsa_regulatory_integration.sql", "0120_jsa_push_notifications.sql", "0121_jsa_photos_declaration_incident_links.sql", "0122_jsa_photo_integrity_draft_privacy.sql"]);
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

describe("0122 — JSA photo integrity, draft privacy, hazard search", () => {
  test("a recorded photo file cannot be deleted or replaced; an unrecorded one can be cleaned up", async () => {
    await world(async (run) => {
      const id = await draft(run, 90);
      const path = `${P.worker}/probe.jpg`;
      const upload = `insert into storage.objects (bucket_id, name, owner) values ('jsa-photos','${path}','${P.worker}')`;
      const removeFile = `delete from storage.objects where bucket_id='jsa-photos' and name='${path}' returning name`;
      await as(run, P.worker);
      await run(upload);
      await run(`insert into public.jsa_photos (jsa_id, storage_path, file_name, mime_type, size_bytes) values ('${id}','${path}','a.jpg','image/jpeg',10)`);
      expect((await run(removeFile)).length).toBe(0); // still recorded, even as a draft
      await run(`select public.mg_jsa_submit('${id}')`);
      await as(run, P.supervisor); await run(`select public.mg_jsa_review('${id}','approve','APPROVE')`);
      await as(run, P.worker);
      expect((await run(`delete from public.jsa_photos where jsa_id='${id}' returning id`)).length).toBe(0);
      expect((await run(removeFile)).length).toBe(0);
      await owner(run);
      expect(await fails(run, P.worker, upload)).not.toBe(""); // and no second file can be put at that path
      await run(`delete from public.jsa_photos where jsa_id='${id}'`);
      await as(run, P.worker);
      expect((await run(removeFile)).length).toBe(1); // no record names it: ordinary clean-up works
      await owner(run);
    });
  });
  test("Ministry cannot read a draft or its audit entries; the preparer and reviewers still can", async () => {
    await world(async (run) => {
      const id = await draft(run, 91);
      const read = `select id from public.job_safety_analyses where id='${id}'`;
      const audit = `select id from public.audit_log where entity_type='job_safety_analyses' and entity_id='${id}'`;
      for (const ministry of [IDS.national, IDS.county, IDS.admin]) {
        expect((await rows(run, ministry, read)).length).toBe(0);
        expect((await rows(run, ministry, audit)).length).toBe(0);
      }
      for (const company of [P.worker, P.supervisor, P.companyAdmin]) expect((await rows(run, company, read)).length).toBe(1);
    });
  });
  test("searching a recurring hazard's wording finds its JSAs", async () => {
    await world(async (run) => {
      await jsa(run, 92, { hazards: [["Fall   of Ground", "high"]] });
      const r = await rows(run, IDS.admin, `select public.mg_jsa_register_counts('{"q":"fall of ground"}'::jsonb) r`);
      expect(r[0].r.total).toBe(1);
    });
  });
  test("a photo cannot be recorded without its uploaded file", async () => {
    await world(async (run) => {
      const id = await draft(run, 93);
      expect(await fails(run, P.worker, `insert into public.jsa_photos (jsa_id, storage_path, file_name, mime_type, size_bytes) values ('${id}','${P.worker}/none.jpg','a.jpg','image/jpeg',10)`)).toMatch(/row-level security/);
    });
  });
  test("an AI-assisted JSA waits for a reviewer, even from a company administrator", async () => {
    await world(async (run) => {
      const id = "aaaaaaaa-0122-4000-8000-000000000094";
      await run(`insert into public.job_safety_analyses (id, site_id, prepared_by, task_description, job_date, hazards, ai_assisted, idempotency_key)
                 values ('${id}', '${IDS.siteA}', '${P.companyAdmin}', 'Blast face inspection', '2026-12-20', '[{"hazard":"Rockfall","control":"Scale the face","risk_level":"high","source":"ai_suggested"}]'::jsonb, true, 'k-0122-94')`);
      await as(run, P.companyAdmin);
      await run(ADD_JSA_PHOTOS_SQL, [id]);
      const r = (await run(`select public.mg_jsa_submit('${id}') r`))[0] as any;
      expect(r.r.status).toBe("submitted");
      expect(r.r.auto_approved).toBe(false);
      await owner(run);
    });
  });
  test("after submission the Ministry still does not see the draft's audit entries", async () => {
    await world(async (run) => {
      const id = await draft(run, 95);
      await as(run, P.worker); await run(ADD_JSA_PHOTOS_SQL, [id]); await run(`select public.mg_jsa_submit('${id}')`); await owner(run);
      const seen = await rows(run, IDS.national, `select details->'after'->>'status' s from public.audit_log where entity_type='job_safety_analyses' and entity_id='${id}'`);
      expect(seen.length).toBeGreaterThan(0);
      expect(seen.filter((x: any) => x.s === "draft")).toEqual([]);
    });
  });
});

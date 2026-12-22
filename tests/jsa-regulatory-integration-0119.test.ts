/* eslint-disable @typescript-eslint/no-explicit-any */
// =============================================================================
// Migration 0119 — JSA regulatory integration (Phase 3): explicit JSA references, relationship lookups, JSA notifications,
// risk monitoring and review history. Real Postgres (PGlite replaying every migration); each test runs in a transaction
// that is rolled back. The 0116 second-factor rule is exercised too: a verified authenticator + an aal1 session.
// =============================================================================
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, getFixture, replayMigrations, ADD_JSA_PHOTOS_SQL, withRole, IDS, type Runner } from "./helpers/pglite-db";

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
const fails = async (run: Runner, id: string, sql: string) => { await as(run, id); try { await run(sql); return ""; } catch (e) { return e instanceof Error ? e.message : String(e); } finally { await owner(run); } };
const notes = (run: Runner, id: string) => rows(run, id, `select kind, severity, title, body, link_to, source_key from public.notifications where kind = 'jsa_review' order by created_at, source_key`);

/** Fixture + a small company team and extra people, in one rolled-back transaction. */
async function world<T>(fn: (run: Runner) => Promise<T>): Promise<T> {
  await getFixture();
  // Other test files replay older migrations into the shared test database (e.g. 0029 restores an org_role check without
  // "supervisor"), so re-apply what this suite depends on, as a real deployment has it.
  await replayMigrations(["0054_company_supervisor_role.sql", "0055_company_member_discipline.sql", "0118_notification_role_targeting.sql", "0119_jsa_regulatory_integration.sql", "0120_jsa_push_notifications.sql", "0121_jsa_photos_declaration_incident_links.sql"]);
  return withRole("postgres", null, async (run) => {
    // Production grants authenticated EXECUTE on these (checked read-only against production). Other test files replay older
    // migrations that revoke and re-grant functions, which can leave this shared test database without them; restore production's
    // state for this rolled-back transaction. (mg_jsa_auto_approves and mg_notify are NOT granted there, and are not here.)
    await run(`do $$ declare r record; begin
                 for r in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                           where n.nspname = 'public' and p.proname in ('mg_can_review_jsa','mg_jsa_register_args','mg_jsa_register_counts','mg_jsa_review','mg_jsa_risk_rank','mg_jsa_save','mg_jsa_submit')
                 loop execute format('grant execute on function %s to authenticated', r.sig); end loop;
               end $$`);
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

describe("0119 — JSA notifications (existing notifications table and mg_notify)", () => {
  test("submitting for review notifies the company's eligible reviewers, never the preparer, with a preview free of JSA content", async () => {
    await world(async (run) => {
      const id = await draft(run, 1);
      await as(run, P.worker); await run(ADD_JSA_PHOTOS_SQL, [id]); await run(`select public.mg_jsa_submit('${id}')`); await owner(run);
      for (const reviewer of [P.supervisor, P.companyAdmin]) {
        const n = await notes(run, reviewer);
        expect(n.length).toBe(1);
        expect(n[0]).toMatchObject({ kind: "jsa_review", severity: "info", link_to: "/operate/jsa", title: "A job safety analysis is waiting for your review" });
        expect(n[0].body).toContain("was submitted for review");
        expect(`${n[0].title} ${n[0].body}`).not.toMatch(/blasting|Confidential|Fall of ground|hazard/i);
      }
      expect((await notes(run, P.worker)).length).toBe(0);      // the preparer
      expect((await notes(run, P.worker2)).length).toBe(0);     // an ordinary worker cannot review
      expect((await notes(run, P.suspended)).length).toBe(0);   // a suspended member is not notified
      expect((await notes(run, IDS.opB)).length).toBe(0);       // another company
      for (const ministry of [IDS.national, IDS.county, IDS.admin, P.registrar]) expect((await notes(run, ministry)).length).toBe(0);
    });
  });
  test("a company administrator's own submission is approved automatically and asks nobody to review it", async () => {
    await world(async (run) => {
      const id = await draft(run, 2, P.companyAdmin);
      await as(run, P.companyAdmin); await run(ADD_JSA_PHOTOS_SQL, [id]); const r = (await run(`select public.mg_jsa_submit('${id}') r`))[0] as any; await owner(run);
      expect(r.r.status).toBe("approved"); expect(r.r.auto_approved).toBe(true);
      for (const u of [P.supervisor, P.companyAdmin, P.worker, IDS.opB]) expect((await notes(run, u)).length).toBe(0);
    });
  });
  test("approval notifies the preparer; return for changes notifies the preparer without the reviewer's text in the preview", async () => {
    await world(async (run) => {
      const a = await draft(run, 3); const b = await draft(run, 4);
      await as(run, P.worker); await run(ADD_JSA_PHOTOS_SQL, [a]); await run(`select public.mg_jsa_submit('${a}')`); await run(ADD_JSA_PHOTOS_SQL, [b]); await run(`select public.mg_jsa_submit('${b}')`); await owner(run);
      await as(run, P.supervisor);
      await run(`select public.mg_jsa_review('${a}', 'approve', 'APPROVE')`);
      await run(`select public.mg_jsa_review('${b}', 'reject', 'REJECT', 'Rock-fall control is missing for bench 4')`);
      await owner(run);
      const n = await notes(run, P.worker);
      expect(n.map((x) => x.title).sort()).toEqual(["Your job safety analysis was approved", "Your job safety analysis was returned for changes"]);
      const returned = n.find((x) => x.severity === "warning")!;
      expect(returned.body).toContain("read the reviewer's comments");
      expect(`${returned.title} ${returned.body}`).not.toContain("Rock-fall");              // the explanation is read on the JSA itself
      expect(returned.link_to).toBe("/operate/jsa");
      expect((await notes(run, P.supervisor)).filter((x) => x.severity !== "info" || /waiting/.test(x.title)).length).toBe(2); // only the two review requests
    });
  });
  test("each event is delivered once per person; a resubmission is a new event; a repeated key is ignored", async () => {
    await world(async (run) => {
      const id = await draft(run, 5);
      await as(run, P.worker); await run(ADD_JSA_PHOTOS_SQL, [id]); await run(`select public.mg_jsa_submit('${id}')`); await owner(run);
      await as(run, P.supervisor); await run(`select public.mg_jsa_review('${id}', 'reject', 'REJECT', 'Add controls')`); await owner(run);
      expect((await notes(run, P.supervisor)).length).toBe(1);
      const key = (await notes(run, P.supervisor))[0].source_key;
      await run(`select public.mg_notify('${P.supervisor}', ${q(key)}, 'jsa_review', 'info', 'again', 'again', '/operate/jsa')`);
      expect((await notes(run, P.supervisor)).length).toBe(1);                              // same key: no duplicate
      // the preparer revises (back to a draft, as mg_jsa_save does) and submits again: that is a new event, so a new notification
      await run(`update public.job_safety_analyses set status = 'draft' where id = '${id}'`);
      await as(run, P.worker); await run(ADD_JSA_PHOTOS_SQL, [id]); await run(`select public.mg_jsa_submit('${id}')`); await owner(run);
      const after = await notes(run, P.supervisor);
      expect(after.length).toBe(2);
      expect(new Set(after.map((x) => x.source_key)).size).toBe(2);
    });
  });
  test("a notification problem never blocks the JSA workflow", async () => {
    await world(async (run) => {
      const id = await draft(run, 6);
      await run(`alter table public.notifications add constraint t0119_refuse check (false) not valid`);
      await as(run, P.worker);
      await run(ADD_JSA_PHOTOS_SQL, [id]); const r = (await run(`select public.mg_jsa_submit('${id}') r`))[0] as any;
      await owner(run);
      expect(r.r.status).toBe("submitted");
      expect((await rows(run, IDS.admin, `select status from public.job_safety_analyses where id = '${id}'`))[0].status).toBe("submitted");
    });
  });
  test("people read only their own notifications", async () => {
    await world(async (run) => {
      const id = await draft(run, 7);
      await as(run, P.worker); await run(ADD_JSA_PHOTOS_SQL, [id]); await run(`select public.mg_jsa_submit('${id}')`); await owner(run);
      expect((await rows(run, P.supervisor, `select 1 from public.notifications where kind = 'jsa_review'`)).length).toBe(1);
      expect((await rows(run, P.worker2, `select 1 from public.notifications where kind = 'jsa_review'`)).length).toBe(0);
    });
  });
});

describe("0119 — explicit JSA references on findings and incidents", () => {
  test("Ministry staff can reference a submitted JSA from a finding at the same site, and clear it", async () => {
    await world(async (run) => {
      const id = await jsa(run, 10);
      await as(run, IDS.national);
      await run(`update public.findings set jsa_id = '${id}' where id = '${IDS.findingA}'`);
      expect((await run(`select jsa_id from public.findings where id = '${IDS.findingA}'`))[0]).toEqual({ jsa_id: id });
      await run(`update public.findings set jsa_id = null where id = '${IDS.findingA}'`);
      expect((await run(`select jsa_id from public.findings where id = '${IDS.findingA}'`))[0]).toEqual({ jsa_id: null });
      await owner(run);
    });
  });
  test("a JSA at another site, an unsubmitted draft, and a JSA the writer cannot read are all refused", async () => {
    await world(async (run) => {
      const other = await jsa(run, 11, { site: IDS.siteB, by: IDS.opB });
      const dr = await draft(run, 12);
      const mine = await jsa(run, 13);
      expect(await fails(run, IDS.county, `update public.incidents set jsa_id = '${other}' where id = '${IDS.incidentA}'`)).toMatch(/not available/i); // not readable (other county)
      expect(await fails(run, IDS.national, `update public.findings set jsa_id = '${other}' where id = '${IDS.findingA}'`)).toMatch(/same site/i);    // readable, wrong site
      expect(await fails(run, IDS.national, `update public.findings set jsa_id = '${dr}' where id = '${IDS.findingA}'`)).toMatch(/submitted/i);          // draft
      expect(await fails(run, IDS.national, `update public.findings set jsa_id = '${J(99)}' where id = '${IDS.findingA}'`)).toMatch(/not available/i);   // does not exist
      expect(await fails(run, IDS.national, `update public.findings set jsa_id = '${mine}' where id = '${IDS.findingA}'`)).toBe("");                     // sanity: the valid one works
    });
  });
  test("the writer's own access decides: a company worker cannot reference a colleague's JSA they cannot read", async () => {
    await world(async (run) => {
      const theirs = await jsa(run, 14, { by: P.worker });
      const mine = await jsa(run, 15, { by: P.worker2 });
      const base = `site_id, type, severity, description, occurred_at, status, reported_by_id, report_source`;
      const vals = () => `'${IDS.siteA}', 'injury', 'low', 'Hand cut on a rock edge', now(), 'reported', '${P.worker2}', 'operator'`;
      expect(await fails(run, P.worker2, `insert into public.incidents (${base}, jsa_id) values (${vals()}, '${theirs}')`)).toMatch(/not available|row-level security/i);
      expect(await fails(run, P.worker2, `insert into public.incidents (${base}, jsa_id) values (${vals()}, '${mine}')`)).toBe("");
      expect(await fails(run, P.worker2, `insert into public.incidents (${base}, jsa_not_applicable_reason) values (${vals()}, 'no_jsa_existed')`)).toBe("");
    });
  });
  test("every incident without a JSA is still valid; a reference never changes who may read or edit the incident", async () => {
    await world(async (run) => {
      expect((await rows(run, IDS.county, `select jsa_id from public.incidents where id = '${IDS.incidentA}'`))[0]).toEqual({ jsa_id: null });
      const id = await jsa(run, 16);
      await as(run, IDS.county); await run(`update public.incidents set jsa_id = '${id}' where id = '${IDS.incidentA}'`); await owner(run);
      expect((await rows(run, IDS.opB, `select id from public.incidents where id = '${IDS.incidentA}'`)).length).toBe(0); // company isolation unchanged
      expect(await fails(run, IDS.opB, `update public.incidents set jsa_id = '${id}' where id = '${IDS.incidentA}'`)).toBe(""); // updates zero rows, no error
      expect((await rows(run, IDS.admin, `select jsa_id from public.incidents where id = '${IDS.incidentA}'`))[0]).toEqual({ jsa_id: id });
    });
  });
});

describe("0119 — mg_record_jsas and mg_jsa_related (navigation both ways)", () => {
  test("a finding's and an incident's explicit JSA; nothing is linked unless someone linked it", async () => {
    await world(async (run) => {
      const id = await jsa(run, 20);
      await as(run, IDS.national);
      await run(`update public.findings set jsa_id = '${id}' where id = '${IDS.findingA}'`);
      await run(`update public.incidents set jsa_id = '${id}' where id = '${IDS.incidentA}'`);
      const f = (await run(`select public.mg_record_jsas('finding', '${IDS.findingA}') r`))[0] as any;
      const i = (await run(`select public.mg_record_jsas('incident', '${IDS.incidentA}') r`))[0] as any;
      await owner(run);
      expect(f.r.explicit.map((e: any) => e.jsa.id)).toEqual([id]);
      expect(i.r.explicit.map((e: any) => e.jsa.id)).toEqual([id]);
      expect(f.r.contextual).toEqual([]);
      const none = (await rows(run, IDS.national, `select public.mg_record_jsas('finding', '${IDS.findingA}') r`))[0] as any;
      expect(none.r.explicit.length).toBe(1);
    });
    await world(async (run) => {
      const r = (await rows(run, IDS.national, `select public.mg_record_jsas('incident', '${IDS.incidentA}') r`))[0] as any;
      expect(r.r.explicit).toEqual([]); expect(r.r.unavailable).toBe(0);
    });
  });
  test("an inspection: JSAs referenced by its findings are EXPLICIT; same-site same-day JSAs are CONTEXTUAL and labelled so", async () => {
    await world(async (run) => {
      const insp = (await run(`select i.id, (coalesce(i.submitted_at, i.created_at) at time zone 'UTC')::date d
                                 from public.inspections i join public.findings f on f.inspection_id = i.id where f.id = '${IDS.findingA}'`))[0] as any;
      const day = new Date(insp.d).toISOString().slice(0, 10);
      const explicit = await jsa(run, 21, { date: "2020-01-01" });                       // referenced, any date
      const sameDay = await jsa(run, 22, { date: day });                                  // contextual
      await jsa(run, 23, { date: "2020-02-02" });                                         // same site, other day: not shown
      await draft(run, 24);                                                               // a draft: never shown
      await jsa(run, 25, { site: IDS.siteB, by: IDS.opB, date: day });                    // other site: not shown
      await as(run, IDS.national); await run(`update public.findings set jsa_id = '${explicit}' where id = '${IDS.findingA}'`); await owner(run);
      const r = ((await rows(run, IDS.national, `select public.mg_record_jsas('inspection', '${insp.id}') r`))[0] as any).r;
      expect(r.explicit.map((e: any) => e.jsa.id)).toEqual([explicit]);
      expect(r.explicit[0].via[0].type).toBe("finding");
      expect(r.contextual.map((c: any) => c.id)).toEqual([sameDay]);
      expect(r.contextual_rule).toMatch(/does not show the JSA was in use/i);
    });
  });
  test("a JSA the viewer cannot read is counted, never named", async () => {
    await world(async (run) => {
      const theirs = await jsa(run, 26, { by: P.worker });
      await as(run, IDS.county); await run(`update public.incidents set jsa_id = '${theirs}' where id = '${IDS.incidentA}'`); await owner(run);
      // a company worker who can read the incident's site records but not a colleague's JSA
      const r = (await rows(run, P.worker2, `select public.mg_record_jsas('incident', '${IDS.incidentA}') r`))[0] as any;
      expect(JSON.stringify(r.r)).not.toContain(theirs);
      expect(r.r.explicit).toEqual([]);
      expect(r.r.unavailable).toBe(1);
    });
  });
  test("from a JSA: its findings, their corrective actions, incidents and inspections; hidden from another county and company", async () => {
    await world(async (run) => {
      const id = await jsa(run, 27);
      await as(run, IDS.national);
      await run(`update public.findings set jsa_id = '${id}' where id = '${IDS.findingA}'`);
      await run(`update public.incidents set jsa_id = '${id}' where id = '${IDS.incidentA}'`);
      const r = ((await run(`select public.mg_jsa_related('${id}') r`))[0] as any).r;
      await owner(run);
      expect(r.findings.map((f: any) => f.id)).toEqual([IDS.findingA]);
      expect(r.corrective_actions.map((c: any) => c.id)).toContain(IDS.caA);
      expect(r.corrective_actions.every((c: any) => c.finding_id === IDS.findingA)).toBe(true);
      expect(r.incidents.map((i: any) => i.id)).toEqual([IDS.incidentA]);
      expect(r.inspections.map((n: any) => n.id)).toContain((await run(`select inspection_id from public.findings where id = '${IDS.findingA}'`))[0].inspection_id);
      expect(await fails(run, P.gcm, `select public.mg_jsa_related('${id}')`)).toMatch(/NOT_FOUND/);
      expect(await fails(run, IDS.opB, `select public.mg_jsa_related('${id}')`)).toMatch(/NOT_FOUND/);
      expect(await fails(run, IDS.national, `select public.mg_jsa_related('${draft.name === "draft" ? J(98) : ""}')`)).toMatch(/NOT_FOUND/);
    });
  });
  test("corrective actions stay in the existing workflow: this migration adds no corrective-action table, column or function", async () => {
    const sql = readFileSync(join(import.meta.dir, "..", "supabase", "migrations", "0119_jsa_regulatory_integration.sql"), "utf8").replace(/--.*$/gm, "");
    expect(sql).not.toMatch(/(alter|create)\s+table\s+(if not exists\s+)?public\.corrective_actions/i);
    expect(sql).not.toMatch(/mg_set_ca|mg_ca_|corrective_action_status/i);
  });
});

describe("0119 — risk monitoring", () => {
  const seed = async (run: Runner) => {
    await jsa(run, 30, { hazards: [["Fall of ground", "critical"], ["Noise", "low"]], status: "approved", sub: "2026-10-05T09:00:00Z" });
    await jsa(run, 31, { hazards: [["fall  of GROUND ", "high"]], status: "submitted", sub: "2026-10-20T09:00:00Z" });
    await jsa(run, 32, { hazards: [["Diesel fumes", "medium"]], status: "approved", sub: "2026-11-02T09:00:00Z" });
    await jsa(run, 33, { hazards: [["Fall of ground", "high"]], status: "rejected", sub: "2026-11-15T09:00:00Z" });
    await jsa(run, 34, { site: IDS.siteB, by: IDS.opB, hazards: [["Fall of ground", "critical"]], status: "submitted", sub: "2026-11-20T09:00:00Z" });
    await jsa(run, 35, { site: IDS.siteB, by: IDS.opB, hazards: [["Blast overpressure", "low"]], status: "approved", sub: "2026-12-01T09:00:00Z" });
    await draft(run, 36);
  };
  const report = async (run: Runner, id: string, filters = "{}") => ((await rows(run, id, `select public.mg_jsa_risk_report(${q(filters)}::jsonb) r`))[0] as any).r;
  test("distribution by risk level, high/critical approved vs pending, drafts excluded; matches the records", async () => {
    await world(async (run) => {
      await seed(run);
      const r = await report(run, IDS.national);
      expect(r.total).toBe(6);                                       // six submitted JSAs; the draft is not counted
      expect(r.by_risk).toEqual({ critical: 2, high: 2, medium: 1, low: 1 });
      expect(r.high_critical).toEqual({ total: 4, approved: 1, pending: 2, returned: 1 });
    });
  });
  test("by county, company and site, with a county's own scope enforced", async () => {
    await world(async (run) => {
      await seed(run);
      const all = await report(run, IDS.national);
      expect(all.by_county.map((c: any) => [c.county, c.total, c.critical, c.high])).toEqual([["Bomi", 4, 1, 2], ["Grand Cape Mount", 2, 1, 0]]);
      expect(all.by_company.map((c: any) => [c.name, c.total])).toEqual([["AgriLib Mining", 4], ["OreCo Liberia", 2]]);
      expect(all.by_site.length).toBe(2);
      const bomi = await report(run, IDS.county);
      expect(bomi.total).toBe(4);
      expect(bomi.by_county.map((c: any) => c.county)).toEqual(["Bomi"]);
      expect(JSON.stringify(bomi)).not.toContain("OreCo");
      expect((await report(run, P.gcm)).total).toBe(2);
    });
  });
  test("filters combine (county + risk + dates) and agree with the register's own counts", async () => {
    await world(async (run) => {
      await seed(run);
      const f = JSON.stringify({ county: "Bomi", risk: ["high", "critical"], from: "2026-10-01", to: "2026-10-31" });
      const r = await report(run, IDS.national, f);
      expect(r.total).toBe(2);
      expect(r.range.from).toBeTruthy(); expect(r.range.to).toBeTruthy();
      const counts = ((await rows(run, IDS.national, `select public.mg_jsa_register_counts(${q(f)}::jsonb) c`))[0] as any).c;
      expect(counts.total).toBe(r.total);
      const all = await report(run, IDS.national);
      const countsAll = ((await rows(run, IDS.national, `select public.mg_jsa_register_counts('{}'::jsonb) c`))[0] as any).c;
      expect(countsAll.total).toBe(all.total);
      expect(countsAll.by_risk).toEqual(all.by_risk);
    });
  });
  test("trend over time uses weeks for a short range and months otherwise", async () => {
    await world(async (run) => {
      await seed(run);
      const wide = await report(run, IDS.national);
      expect(wide.trend.grain).toBe("month");
      expect(wide.trend.points.map((p: any) => [String(p.period).slice(0, 7), p.total, p.high_critical])).toEqual([["2026-10", 2, 2], ["2026-11", 3, 2], ["2026-12", 1, 0]]);
      const short = await report(run, IDS.national, JSON.stringify({ from: "2026-11-01", to: "2026-11-30" }));
      expect(short.trend.grain).toBe("week");
      expect(short.total).toBe(3);
    });
  });
  test("recurring hazards: normalised text, at least two JSAs, distinct sites and companies", async () => {
    await world(async (run) => {
      await seed(run);
      const r = (await report(run, IDS.national)).recurring_hazards;
      expect(r.length).toBe(1);
      expect(r[0]).toMatchObject({ hazard: "fall of ground", jsas: 4, sites: 2, companies: 2, top_risk: "critical" });
    });
  });
  test("an empty scope returns zeros and empty lists, not an error", async () => {
    await world(async (run) => {
      const r = await report(run, IDS.national, JSON.stringify({ from: "2030-01-01", to: "2030-01-31" }));
      expect(r.total).toBe(0); expect(r.by_county).toEqual([]); expect(r.recurring_hazards).toEqual([]); expect(r.trend.points).toEqual([]);
      expect(r.high_critical).toEqual({ total: 0, approved: 0, pending: 0, returned: 0 });
    });
  });
  test("the Registrar, company users and role-less accounts are refused; bad filters are refused, not ignored", async () => {
    await world(async (run) => {
      for (const id of [P.registrar, IDS.opA, IDS.opB, IDS.guest, P.worker]) expect(await fails(run, id, `select public.mg_jsa_risk_report('{}'::jsonb)`)).toMatch(/FORBIDDEN/);
      expect(await fails(run, IDS.national, `select public.mg_jsa_risk_report('{"risk":["extreme"]}'::jsonb)`)).toMatch(/INVALID/);
      expect(await fails(run, IDS.national, `select public.mg_jsa_risk_report('{"from":"yesterday"}'::jsonb)`)).toMatch(/INVALID/);
    });
  });
  test("figures are JSA counts only: nothing resembling an incident rate or safety score is produced", async () => {
    await world(async (run) => {
      await seed(run);
      const keys = JSON.stringify(Object.keys(await report(run, IDS.national)));
      expect(keys).not.toMatch(/rate|score|per_|frequency|ltifr/i);
    });
  });
});

describe("0119 — review history (audit evidence read under audit_log's own scope)", () => {
  const lifecycle = async (run: Runner) => {
    const id = await draft(run, 40);
    await as(run, P.worker);
    await run(ADD_JSA_PHOTOS_SQL, [id]); await run(`select public.mg_jsa_submit('${id}')`); await owner(run);
    await as(run, P.supervisor); await run(`select public.mg_jsa_review('${id}', 'reject', 'REJECT', 'Add a rock-fall control')`); await owner(run);
    return id;
  };
  test("submission, reviewer, date, outcome and comment are shown, in order, without email addresses", async () => {
    await world(async (run) => {
      const id = await lifecycle(run);
      const h = ((await rows(run, IDS.national, `select public.mg_jsa_review_history('${id}') h`))[0] as any).h;
      const events = h.map((e: any) => e.event);
      expect([...events].sort()).toEqual(["prepared", "returned", "submitted"]);   // (one transaction = one timestamp here; order is tested below)
      const ret = h.find((e: any) => e.event === "returned");
      expect(ret.note).toBe("Add a rock-fall control");
      expect(ret.by).toMatch(/Supervisor/);
      expect(ret.at).toBeTruthy();
      expect(h.find((e: any) => e.event === "submitted").by).toMatch(/Worker/);
      expect(JSON.stringify(h)).not.toMatch(/@|t0119\.test/);
    });
  });
  test("entries come back oldest first, by the time they were recorded", async () => {
    await world(async (run) => {
      const id = await jsa(run, 44);
      for (const [when, status] of [["2026-11-12T10:00:00Z", "approved"], ["2026-11-10T09:00:00Z", "submitted"], ["2026-11-11T09:00:00Z", "rejected"]] as const) {
        await run(`insert into public.audit_log (actor_label, action, entity_type, entity_id, summary, details, created_at)
                   values ('t', 'job_safety_analyses.update', 'job_safety_analyses', '${id}', 'x', '{"before":{},"after":{"status":"${status}"}}'::jsonb, '${when}')`);
      }
      const h = ((await rows(run, IDS.national, `select public.mg_jsa_review_history('${id}') h`))[0] as any).h;
      expect(h.filter((e: any) => e.event !== "prepared").map((e: any) => e.event)).toEqual(["submitted", "returned", "approved"]);
    });
  });
  test("previous and revised values are shown for edited fields; hazards as counts plus what was added or removed", async () => {
    await world(async (run) => {
      const id = await draft(run, 41);
      await run(`update public.job_safety_analyses set task_description = 'Revised blasting sequence', hazards = ${q(hz([["Fall of ground", "high"], ["Flyrock", "critical"]]))}::jsonb where id = '${id}'`);
      await run(`update public.job_safety_analyses set status = 'submitted', submitted_at = now() where id = '${id}'`);
      const h = ((await rows(run, IDS.national, `select public.mg_jsa_review_history('${id}') h`))[0] as any).h;
      const edit = h.find((e: any) => e.event === "edited");
      const byField = Object.fromEntries(edit.changes.map((c: any) => [c.field, c]));
      expect(byField.task_description).toMatchObject({ before: "Confidential blasting sequence", after: "Revised blasting sequence" });
      expect(byField.hazards).toMatchObject({ before: 1, after: 2, added: ["Flyrock"], removed: [] });
    });
  });
  test("access follows the JSA and the audit log: other counties, drafts, company users and the Registrar get nothing", async () => {
    await world(async (run) => {
      const id = await lifecycle(run);
      const submitted = await jsa(run, 42);
      expect(await fails(run, P.gcm, `select public.mg_jsa_review_history('${submitted}')`)).toMatch(/NOT_FOUND/);
      expect(await fails(run, IDS.opB, `select public.mg_jsa_review_history('${submitted}')`)).toMatch(/FORBIDDEN/);
      expect(await fails(run, P.registrar, `select public.mg_jsa_review_history('${submitted}')`)).toMatch(/FORBIDDEN/);
      const dr = await draft(run, 43);
      expect(await fails(run, IDS.national, `select public.mg_jsa_review_history('${dr}')`)).toMatch(/NOT_FOUND/);
      expect(id).toBeTruthy();
    });
  });
  test("reading history writes nothing and weakens nothing: the audit log is unchanged and its policy is still the geographic one", async () => {
    await world(async (run) => {
      const id = await lifecycle(run);
      const before = Number((await run(`select count(*)::int n from public.audit_log`))[0].n);
      await rows(run, IDS.national, `select public.mg_jsa_review_history('${id}')`);
      expect(Number((await run(`select count(*)::int n from public.audit_log`))[0].n)).toBe(before);
      const db = await getDb();
      expect((await db.query(`select policyname from pg_policies where schemaname='public' and tablename='audit_log' and cmd='SELECT'`)).rows.map((r: any) => r.policyname)).toEqual(["audit staff read"]);
      expect(await fails(run, IDS.county, `update public.audit_log set summary = 'x'`)).toMatch(/permission denied|row-level/i);
    });
  });
});

describe("0119 — the second factor (0116) and existing behaviour", () => {
  const mfa = async (run: Runner, uid: string, aal: "aal1" | "aal2") => {
    await run(`insert into auth.mfa_factors (user_id, secret, status) values ('${uid}', 'JBSWY3DPEHPK3PXP', 'verified')`);
    await as(run, uid, { aal });
  };
  test("a verified authenticator with an aal1 session reads and writes none of the new data; aal2 is unaffected", async () => {
    await world(async (run) => {
      const id = await jsa(run, 50);
      await mfa(run, IDS.county, "aal1");
      expect((await run(`select id from public.findings where id = '${IDS.findingA}'`)).length).toBe(0);
      expect((await run(`select public.mg_jsa_risk_report('{}'::jsonb) r`))[0]).toMatchObject({ r: { total: 0 } });
      await expect(run(`update public.findings set jsa_id = '${id}' where id = '${IDS.findingA}'`).then(() => run(`select jsa_id from public.findings where id = '${IDS.findingA}'`))).resolves.toEqual([]);
      await expect(run(`select public.mg_pre_request()`)).rejects.toThrow(/insufficient_aal/);
      await as(run, IDS.county, { aal: "aal2" });
      expect((await run(`select id from public.findings where id = '${IDS.findingA}'`)).length).toBe(1);
      expect((await run(`select public.mg_jsa_risk_report('{}'::jsonb) r`))[0]).toMatchObject({ r: { total: 1 } });
      await run(`select public.mg_pre_request()`);
      await owner(run);
    });
  });
  test("the 0116 rule is still in force on the tables this migration touches (findings, incidents, notifications)", async () => {
    const db = await getDb();
    const r = (await db.query(`select tablename from pg_policies where schemaname='public' and policyname='mg_aal2_required' and tablename in ('findings','incidents','notifications','job_safety_analyses') order by 1`)).rows;
    expect(r.map((x: any) => x.tablename)).toEqual(["findings", "incidents", "job_safety_analyses", "notifications"]);
  });
  test("existing notification pipelines are untouched: same push categories and enqueue trigger; other kinds still work", async () => {
    await world(async (run) => {
      const cats = (await run(`select public.mg_push_categories() c`))[0] as any;
      expect(cats.c).toContain("jsa_review");
      expect(cats.c.length).toBe(15);
      const db = await getDb();
      expect((await db.query(`select 1 from pg_trigger where tgname = 'mg_notifications_enqueue_push' and not tgisinternal`)).rows.length).toBe(1);
      await run(`select public.mg_notify('${IDS.opA}', 'ca:t0119', 'ca_deadline', 'info', 't', 'b', '/operate/corrective-actions')`);
      expect((await rows(run, IDS.opA, `select 1 from public.notifications where source_key = 'ca:t0119'`)).length).toBe(1);
    });
    const sql = readFileSync(join(import.meta.dir, "..", "supabase", "migrations", "0119_jsa_regulatory_integration.sql"), "utf8").replace(/--.*$/gm, "");
    expect(sql).not.toMatch(/mg_push_|push_preferences|general_push_outbox|mg_notifications_enqueue_push/);
  });
  test("the existing company-side JSA workflow and permissions are unchanged: the migration touches no policy, permission, approval or self-approval function", async () => {
    const sql = readFileSync(join(import.meta.dir, "..", "supabase", "migrations", "0119_jsa_regulatory_integration.sql"), "utf8").replace(/--.*$/gm, "");
    expect(sql).not.toMatch(/\bcreate policy\b|\bdrop policy\b|\balter policy\b|\bdrop table\b|\btruncate\b|\bdelete from\b/i);
    expect(sql).not.toMatch(/create or replace function public\.(mg_jsa_submit|mg_jsa_review|mg_jsa_save|mg_jsa_auto_approves|mg_can_review_jsa|mg_can_prepare_jsa|mg_jsa_register)\b/);
    expect(sql).not.toMatch(/insert into public\.permissions|update public\.permissions/);
  });
});

describe("0120 — who may have the jsa_review push category", () => {
  it("is available to the four company roles, not to a worker", () => world(async (run) => {
    const ok = async (id: string) => ((await run(`select public.mg_push_category_eligible('${id}', 'jsa_review') v`))[0] as any).v;
    expect(await ok(P.companyAdmin)).toBe(true);
    expect(await ok(P.supervisor)).toBe(true);
    expect(await ok(P.worker)).toBe(false);
    for (const role of ["site_manager", "safety_officer"]) {
      await run(`update public.organization_members set org_role = '${role}' where user_id = '${P.worker}'`);
      expect(await ok(P.worker)).toBe(true);
    }
  }));
});

describe("0121 — photos, declaration and corrective-action links", () => {
  const photo = (id: string, by: string) => `insert into public.jsa_photos (jsa_id, storage_path, file_name, mime_type, size_bytes) values ('${id}', '${by}/' || gen_random_uuid() || '.jpg', 'a.jpg', 'image/jpeg', 10)`;
  it("needs 1 photo to submit, holds 3 at most, and only the preparer adds them", () => world(async (run) => {
    const id = await draft(run, 90);
    expect(await fails(run, P.worker, `select public.mg_jsa_submit('${id}')`)).toMatch(/PHOTOS_REQUIRED/);
    expect(await fails(run, P.worker2, photo(id, P.worker2))).toMatch(/row-level security/i);
    expect(await fails(run, P.worker, photo(id, P.worker2))).toMatch(/row-level security/i);
    await rows(run, P.worker, photo(id, P.worker));
    await as(run, P.worker); await run(`select public.mg_jsa_submit('${id}')`); await owner(run);
    expect(await fails(run, P.worker, photo(id, P.worker))).toMatch(/row-level security/i);
    const other = await draft(run, 91);
    for (let i = 0; i < 3; i++) await rows(run, P.worker, photo(other, P.worker));
    expect(await fails(run, P.worker, photo(other, P.worker))).toMatch(/LIMIT_REACHED/);
  }));
  it("refuses an incident with no declaration, and linking a JSA clears the reason", () => world(async (run) => {
    const ins = (extra: string, v: string) => `insert into public.incidents (site_id, type, severity, description, occurred_at, status, reported_by_id, report_source${extra}) values ('${IDS.siteA}', 'injury', 'low', 'Hand cut on rock', now(), 'reported', '${P.worker2}', 'operator'${v})`;
    expect(await fails(run, P.worker2, ins("", ""))).toMatch(/JSA_REQUIRED/);
    expect(await fails(run, P.worker2, ins(", jsa_not_applicable_reason", ", 'legacy_offline_report'"))).toMatch(/not available/);
    const id = await jsa(run, 92);
    await as(run, IDS.national); await run(`update public.incidents set jsa_id = '${id}' where id = '${IDS.incidentA}'`); await owner(run);
    expect(((await run(`select jsa_not_applicable_reason r from public.incidents where id = '${IDS.incidentA}'`))[0] as any).r).toBeNull();
  }));
  it("lets only Ministry staff link a corrective action to an incident", () => world(async (run) => {
    const ca = ((await run(`select id from public.corrective_actions where site_id = '${IDS.siteA}' limit 1`))[0] as any)?.id;
    expect(ca).toBeTruthy();
    const call = `select public.mg_ca_set_incident('${ca}', '${IDS.incidentA}')`;
    expect(await fails(run, P.companyAdmin, call)).toMatch(/FORBIDDEN/);
    expect(await fails(run, IDS.national, `update public.corrective_actions set incident_id = '${IDS.incidentA}' where id = '${ca}'`)).not.toBe("");
    expect(await fails(run, IDS.national, call)).toBe("");
  }));
});

describe("0120 — JSA push delivery", () => {
  it("queues only for an opted-in reviewer and drops it once the JSA is decided", () => world(async (run) => {
    await run(`insert into public.push_preferences (user_id, category, enabled) values ('${P.supervisor}', 'jsa_review', true)`);
    const id = await draft(run, 93);
    await run(`insert into public.jsa_photos (jsa_id, storage_path, file_name, mime_type, size_bytes, uploaded_by_id) values ('${id}', 'x/93.jpg', 'a.jpg', 'image/jpeg', 10, '${P.worker}')`);
    await as(run, P.worker); await run(`select public.mg_jsa_submit('${id}')`); await owner(run);
    const q1 = (await run(`select user_id, notification_id from public.general_push_outbox where category = 'jsa_review'`)) as any[];
    expect(q1.map((r) => r.user_id)).toEqual([P.supervisor]);
    const ok = async () => ((await run(`select public.mg_push_audience_ok('${P.supervisor}', '${q1[0].notification_id}') v`))[0] as any).v;
    expect(await ok()).toBe(true);
    await as(run, P.supervisor); await run(`select public.mg_jsa_review('${id}', 'approve', 'APPROVE')`); await owner(run);
    expect(await ok()).toBe(false);
  }));
});

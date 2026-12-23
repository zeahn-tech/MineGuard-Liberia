/* eslint-disable @typescript-eslint/no-explicit-any */
// =============================================================================
// Migration 0114 — audit_log reads are geographically scoped IN THE DATABASE.
// Reproduces the independent JSA audit finding (18 Dec 2026): a Bomi inspector read the audit entry
// (summary + before/after snapshot) of a record at a Grand Cape Mount site. Each test asserts a security
// property that fails if 0114 is removed (the "audit staff read" policy then checks audit.read only).
// =============================================================================
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, getFixture, replayMigrations, withRole, IDS, type Runner } from "./helpers/pglite-db";

const U = {
  gcmCounty: "dddddddd-0114-4000-8000-000000000001",
  district: "dddddddd-0114-4000-8000-000000000002",
  regionWest: "dddddddd-0114-4000-8000-000000000003",
  regionEast: "dddddddd-0114-4000-8000-000000000004",
  siteAssigned: "dddddddd-0114-4000-8000-000000000005",
  registrar: "dddddddd-0114-4000-8000-000000000006",
  bomiSupervisor: "dddddddd-0114-4000-8000-000000000007",
};
const JSA_B = "dddddddd-0114-4000-8000-0000000000a1";
const JSA_A = "dddddddd-0114-4000-8000-0000000000a2";

async function owner(run: Runner) { await run("reset role"); await run("set local request.jwt.claims = ''"); }
async function as(run: Runner, id: string) {
  await run("reset role");
  await run("set local role authenticated");
  await run(`set local request.jwt.claims = '${JSON.stringify({ sub: id, role: "authenticated" })}'`);
}
async function count(run: Runner, id: string, where = "true") {
  await as(run, id);
  const n = Number(((await run(`select count(*)::int n from public.audit_log where ${where}`))[0] as any).n);
  await owner(run);
  return n;
}
const forB = `entity_id = '${IDS.findingB}'`;
const forA = `entity_id = '${IDS.findingA}'`;

/** Fixture + one persona per scope, all inside a transaction that withRole always rolls back. */
async function world<T>(fn: (run: Runner) => Promise<T>): Promise<T> {
  await getFixture();
  // Test files share one database per process and several replay older migrations (0010 re-creates the old policy):
  // re-apply 0114 (idempotent) so this suite always runs against the migrated state, like a real deployment.
  await replayMigrations(["0114_audit_log_geographic_scope.sql"]);
  return withRole("postgres", null, async (run) => {
    for (const [k, id] of Object.entries(U)) {
      await run(`insert into auth.users (id, email, raw_user_meta_data) values ('${id}', '${k}@t0114.test', '{"name":"${k}"}')`);
    }
    // geography: West region = Bomi, East region = Grand Cape Mount; one district under each county
    await run(`insert into public.admin_areas (level, name, parent_id)
               select 'region', 'T0114 West', a.id from public.admin_areas a where a.level = 'national' limit 1`);
    await run(`insert into public.admin_areas (level, name, parent_id)
               select 'region', 'T0114 East', a.id from public.admin_areas a where a.level = 'national' limit 1`);
    for (const [county, region] of [["Bomi", "T0114 West"], ["Grand Cape Mount", "T0114 East"]] as const) {
      await run(`insert into public.admin_areas (level, name, parent_id)
                 select 'county', '${county}', a.id from public.admin_areas a where a.level = 'national' limit 1
                  on conflict do nothing`);
      await run(`update public.admin_areas set parent_id = (select id from public.admin_areas where level = 'region' and name = '${region}')
                  where level = 'county' and name = '${county}'`);
    }
    await run(`insert into public.admin_areas (level, name, parent_id)
               select 'district', 'Senjeh', c.id from public.admin_areas c where c.level = 'county' and c.name = 'Bomi'
                 and not exists (select 1 from public.admin_areas d where d.level = 'district' and d.name = 'Senjeh' and d.parent_id = c.id)`);
    await run(`insert into public.admin_areas (level, name, parent_id)
               select 'district', 'Garwula', c.id from public.admin_areas c where c.level = 'county' and c.name = 'Grand Cape Mount'
                 and not exists (select 1 from public.admin_areas d where d.level = 'district' and d.name = 'Garwula' and d.parent_id = c.id)`);

    const prof = (id: string, role: string, scope: string, extra = "") =>
      run(`update public.profiles set role = '${role}', scope = '${scope}', profile_complete = true ${extra} where id = '${id}'`);
    await prof(U.gcmCounty, "inspector", "county", ", county = 'Grand Cape Mount'");
    await prof(U.district, "inspector", "district",
      ", county = 'Bomi', scope_area_id = (select d.id from public.admin_areas d join public.admin_areas c on c.id = d.parent_id where d.level = 'district' and d.name = 'Senjeh' and c.name = 'Bomi')");
    await prof(U.regionWest, "inspector", "regional",
      ", scope_area_id = (select id from public.admin_areas where level = 'region' and name = 'T0114 West')");
    await prof(U.regionEast, "inspector", "regional",
      ", scope_area_id = (select id from public.admin_areas where level = 'region' and name = 'T0114 East')");
    await prof(U.siteAssigned, "inspector", "site");
    await run(`insert into public.site_assignments (user_id, site_id) values ('${U.siteAssigned}', '${IDS.siteB}')`);
    await prof(U.registrar, "registrar", "national");
    await prof(U.bomiSupervisor, "supervisor", "county", ", county = 'Bomi'");

    // The audit's own example: a JSA at each site (written as the database owner; the audit trigger records them).
    for (const [id, site] of [[JSA_B, IDS.siteB], [JSA_A, IDS.siteA]] as const) {
      await run(`insert into public.job_safety_analyses (id, site_id, prepared_by, task_description, job_date, idempotency_key, status, submitted_at)
                 values ('${id}', '${site}', '${IDS.admin}', 'Confidential blasting task ${id}', '2026-12-01', 'k-${id}', 'submitted', now())`);
    }
    return fn(run);
  });
}

describe("0114 — reproduction of the audited vulnerability", () => {
  test("a Bomi inspector cannot read the audit entry of a Grand Cape Mount JSA (before/after included)", async () => {
    await world(async (run) => {
      expect(await count(run, IDS.county, `entity_type = 'job_safety_analyses' and entity_id = '${JSA_B}'`)).toBe(0);
      expect(await count(run, IDS.county, `details::text like '%Confidential blasting task ${JSA_B}%'`)).toBe(0);
      await as(run, IDS.county);
      expect(await run(`select details from public.audit_log where entity_id = '${JSA_B}'`)).toEqual([]);
      await owner(run);
    });
  });
  test("…while the same Bomi inspector still reads the audit entry of a Bomi JSA", async () => {
    await world(async (run) => {
      expect(await count(run, IDS.county, `entity_type = 'job_safety_analyses' and entity_id = '${JSA_A}'`)).toBeGreaterThan(0);
    });
  });
  test("the gap covered every audited entity type, not just JSA (findings at the other county)", async () => {
    await world(async (run) => {
      expect(await count(run, IDS.county, forB)).toBe(0);
      expect(await count(run, IDS.county, forA)).toBeGreaterThan(0);
      expect(await count(run, IDS.county, `entity_type = 'findings' and entity_id = '${IDS.findingB}'`)).toBe(0);
    });
  });
});

describe("0114 — each scope reads exactly its own geography", () => {
  test("national supervisor and administrator read both counties", async () => {
    await world(async (run) => {
      for (const id of [IDS.national, IDS.admin]) {
        expect(await count(run, id, forA)).toBeGreaterThan(0);
        expect(await count(run, id, forB)).toBeGreaterThan(0);
      }
    });
  });
  test("county inspectors: own county only, in both directions (cross-county denial)", async () => {
    await world(async (run) => {
      expect(await count(run, U.gcmCounty, forB)).toBeGreaterThan(0);
      expect(await count(run, U.gcmCounty, forA)).toBe(0);
      expect(await count(run, IDS.county, forB)).toBe(0);
    });
  });
  test("district inspector: own district only", async () => {
    await world(async (run) => {
      expect(await count(run, U.district, forA)).toBeGreaterThan(0); // Senjeh is a Bomi district
      expect(await count(run, U.district, forB)).toBe(0);
    });
  });
  test("regional inspectors: own region only (cross-region denial)", async () => {
    await world(async (run) => {
      expect(await count(run, U.regionWest, forA)).toBeGreaterThan(0);
      expect(await count(run, U.regionWest, forB)).toBe(0);
      expect(await count(run, U.regionEast, forB)).toBeGreaterThan(0);
      expect(await count(run, U.regionEast, forA)).toBe(0);
    });
  });
  test("site-assigned personnel: the assigned site only", async () => {
    await world(async (run) => {
      expect(await count(run, U.siteAssigned, forB)).toBeGreaterThan(0);
      expect(await count(run, U.siteAssigned, forA)).toBe(0);
    });
  });
  test("a county-scoped supervisor is bound by the same scope", async () => {
    await world(async (run) => {
      expect(await count(run, U.bomiSupervisor, forA)).toBeGreaterThan(0);
      expect(await count(run, U.bomiSupervisor, forB)).toBe(0);
    });
  });
  test("a revoked site assignment stops granting audit access", async () => {
    await world(async (run) => {
      await run(`update public.site_assignments set revoked_at = now() where user_id = '${U.siteAssigned}'`);
      expect(await count(run, U.siteAssigned, forB)).toBe(0);
    });
  });
});

describe("0114 — exclusions are preserved", () => {
  test("the Registrar reads no audit entries at all", async () => {
    await world(async (run) => {
      expect(await count(run, U.registrar)).toBe(0);
    });
  });
  test("company users (any company) read no audit entries", async () => {
    await world(async (run) => {
      for (const id of [IDS.opA, IDS.opB]) expect(await count(run, id)).toBe(0);
    });
  });
  test("a role-less account and anon read nothing / are refused", async () => {
    await world(async (run) => {
      expect(await count(run, IDS.guest)).toBe(0);
      await run("reset role");
      await run("set local role anon");
      await run("set local request.jwt.claims = ''");
      await expect(run("select count(*) from public.audit_log")).rejects.toThrow(/permission denied/i);
      await expect(run("select public.mg_audit_entry_in_scope('findings', null, null)")).rejects.toThrow(/permission denied/i);
      await owner(run);
    });
  });
  test("audit_log stays closed to client writes", async () => {
    await world(async (run) => {
      await as(run, IDS.admin);
      await expect(run(`insert into public.audit_log (actor_label, action, entity_type, summary) values ('x','forged','findings','x')`))
        .rejects.toThrow(/permission denied/i);
      await owner(run);
    });
  });
});

describe("0114 — non-geographic and unresolvable entries", () => {
  test("company/account/other non-geographic entries: national and admin only", async () => {
    await world(async (run) => {
      const where = `entity_type in ('organizations','organization_members','profiles')`;
      expect(await count(run, IDS.national, where)).toBeGreaterThan(0);
      expect(await count(run, IDS.admin, where)).toBeGreaterThan(0);
      for (const id of [IDS.county, U.gcmCounty, U.district, U.regionWest, U.siteAssigned]) {
        expect(await count(run, id, where)).toBe(0);
      }
      expect(await count(run, IDS.county, `entity_type = 'risk_config_versions'`)).toBe(0);
      expect(await count(run, IDS.national, `entity_type = 'risk_config_versions'`)).toBeGreaterThan(0);
    });
  });
  test("deleted source record: geography comes from the audit snapshot, never granting the wrong scope", async () => {
    await world(async (run) => {
      await run(`delete from public.findings where id = '${IDS.findingB}'`);
      expect((await run(`select count(*)::int n from public.findings where id = '${IDS.findingB}'`))[0]).toEqual({ n: 0 });
      expect(await count(run, IDS.county, forB)).toBe(0);
      expect(await count(run, U.gcmCounty, forB)).toBeGreaterThan(0);
      expect(await count(run, IDS.national, forB)).toBeGreaterThan(0);
    });
  });
  test("unavailable site record (sites are never deleted, so simulated): the county in the snapshot decides", async () => {
    await world(async (run) => {
      await run(`insert into public.audit_log (actor_label, action, entity_type, entity_id, summary, details)
                 values ('t', 'sites.insert', 'sites', '${"2".repeat(8)}-0000-4000-8000-000000000000', 'GONE-SITE',
                   '{"after":{"county":"Grand Cape Mount","district":"Garwula"}}'::jsonb)`);
      expect(await count(run, IDS.county, `summary = 'GONE-SITE'`)).toBe(0);
      expect(await count(run, U.gcmCounty, `summary = 'GONE-SITE'`)).toBe(1);
      expect(await count(run, U.district, `summary = 'GONE-SITE'`)).toBe(0);
      expect(await count(run, IDS.national, `summary = 'GONE-SITE'`)).toBe(1);
    });
  });
  test("an entry whose geography cannot be recovered is denied to scoped and national staff, kept for administrators", async () => {
    await world(async (run) => {
      await run(`insert into public.audit_log (actor_label, action, entity_type, entity_id, summary, details)
                 values ('t', 'findings.update', 'findings', '${"0".repeat(8)}-0000-4000-8000-000000000000', 'ORPHAN', '{}'::jsonb),
                        ('t', 'findings.update', 'findings', 'not-a-uuid', 'BADID', '{"after":{"title":"x"}}'::jsonb),
                        ('t', 'mystery.update', 'mystery_table', null, 'UNKNOWN', '{}'::jsonb)`);
      for (const id of [IDS.county, U.gcmCounty, IDS.national]) {
        expect(await count(run, id, `summary in ('ORPHAN','BADID','UNKNOWN')`)).toBe(0);
      }
      expect(await count(run, IDS.admin, `summary in ('ORPHAN','BADID','UNKNOWN')`)).toBe(3);
    });
  });
  test("an update snapshot that names two geographies requires BOTH to be in scope", async () => {
    await world(async (run) => {
      await run(`insert into public.audit_log (actor_label, action, entity_type, entity_id, summary, details)
                 values ('t', 'findings.update', 'findings', '${"1".repeat(8)}-0000-4000-8000-000000000000', 'MOVED',
                   '{"before":{"county":"Bomi","district":"Senjeh"},"after":{"county":"Grand Cape Mount","district":"Garwula"}}'::jsonb)`);
      expect(await count(run, IDS.county, `summary = 'MOVED'`)).toBe(0);
      expect(await count(run, U.gcmCounty, `summary = 'MOVED'`)).toBe(0);
      expect(await count(run, IDS.national, `summary = 'MOVED'`)).toBe(1);
    });
  });
});

describe("0114 — other read paths and unrelated behaviour", () => {
  test("mg_audit_activity (SECURITY INVOKER) counts only what the caller may read", async () => {
    // Earlier test files can leave this function without its client grant in the shared database; re-apply its own migration.
    await replayMigrations(["0110_dashboard_accuracy.sql", "0114_audit_log_geographic_scope.sql"]);
    await world(async (run) => {
      await as(run, IDS.national);
      const all = Number(((await run("select (public.mg_audit_activity(14)->>'total')::int t"))[0] as any).t);
      await as(run, IDS.county);
      const bomi = Number(((await run("select (public.mg_audit_activity(14)->>'total')::int t"))[0] as any).t);
      await owner(run);
      expect(all).toBeGreaterThan(bomi);
    });
  });
  test("direct queries cannot bypass the policy through filters, ordering, joins or aggregates", async () => {
    await world(async (run) => {
      await as(run, IDS.county);
      expect(await run(`select id from public.audit_log where entity_type = 'findings' and entity_id = '${IDS.findingB}'`)).toEqual([]);
      expect(await run(`select a.id from public.audit_log a join public.findings f on f.id::text = a.entity_id where f.id = '${IDS.findingB}'`)).toEqual([]);
      expect(await run(`select entity_id from public.audit_log where details ? 'after' and summary ilike '%tailings%'`)).toEqual([]);
      await owner(run);
    });
  });
  test("every audited table is classified by mg_audit_entry_in_scope (new audited tables fail closed until added)", async () => {
    const db = await getDb();
    const rows = (await db.query(`select distinct c.relname t from pg_trigger g join pg_class c on c.oid = g.tgrelid
                                    join pg_proc p on p.oid = g.tgfoid where p.proname = 'mg_audit_row' and not g.tgisinternal`)).rows as { t: string }[];
    const defs = (await db.query(`select pg_get_functiondef('public.mg_audit_geo_in_scope(text,text,jsonb)'::regprocedure) a,
                                         pg_get_functiondef('public.mg_audit_is_nongeographic(text)'::regprocedure) b`)).rows[0] as { a: string; b: string };
    const missing = rows.map((r) => r.t).filter((t) => !(defs.a + defs.b).includes(`'${t}'`));
    expect(missing).toEqual([]);
  });
  test("the caller check runs once per statement (InitPlan), not once per audit row", async () => {
    await world(async (run) => {
      await as(run, IDS.county);
      const plan = (await run("explain select * from public.audit_log")).map((r: any) => String(r["QUERY PLAN"])).join("\n");
      await owner(run);
      expect(plan).toContain("InitPlan");
    });
  });
  test("the reference function agrees with the policy, row for row, for every persona", async () => {
    await world(async (run) => {
      for (const id of [IDS.admin, IDS.national, IDS.county, U.gcmCounty, U.district, U.regionWest, U.regionEast, U.siteAssigned, U.registrar, IDS.opA, IDS.guest]) {
        await as(run, id);
        const viaPolicy = (await run("select id from public.audit_log order by id")).map((r: any) => r.id);
        await run("reset role"); // owner bypasses RLS; the persona's identity stays in the JWT claims
        const viaFunction = (await run(
          "select id from public.audit_log where public.mg_audit_entry_in_scope(entity_type, entity_id, details) order by id",
        )).map((r: any) => r.id);
        await owner(run);
        expect(viaPolicy).toEqual(viaFunction);
      }
    });
  });
  test("the policy surface is still exactly one SELECT policy and 0114 only adds objects", async () => {
    const db = await getDb();
    const pol = (await db.query(`select policyname, cmd from pg_policies where schemaname = 'public' and tablename = 'audit_log' and policyname <> 'mg_aal2_required'`)).rows; // 0116's restrictive second-factor policy is pinned in its own test
    expect(pol).toEqual([{ policyname: "audit staff read", cmd: "SELECT" }]);
    const sql = readFileSync(join(import.meta.dir, "..", "supabase", "migrations", "0114_audit_log_geographic_scope.sql"), "utf8");
    expect(sql).not.toMatch(/\bdrop table\b|\bdrop column\b|\btruncate\b|\bdelete from\b/i);
  });
});

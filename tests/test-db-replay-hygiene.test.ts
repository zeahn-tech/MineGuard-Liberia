// Regression: tests share ONE database per process and many replay older migrations into it. A replay can resurrect a function
// signature a later migration dropped (0054 brings back the 2-argument mg_assign_member_site / mg_unassign_member_site that 0080
// dropped), created with Postgres' default EXECUTE for PUBLIC — so anon can run it and security_posture.sql fails, depending on
// which test file the runner scheduled first. That is what failed the "Database migrations (production)" gate for migration 0111.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, replayMigrations, restoreBaselineFunctions } from "./helpers/pglite-db";

const ROOT = join(import.meta.dir, "..");
const POSTURE = readFileSync(join(ROOT, "supabase", "checks", "security_posture.sql"), "utf8");
const anonExecutable = async () =>
  ((await (await getDb()).query(
    `select p.oid::regprocedure::text as sig from pg_proc p
      where p.proname in ('mg_assign_member_site','mg_unassign_member_site') and has_function_privilege('anon', p.oid, 'execute') order by 1`,
  )).rows as { sig: string }[]).map((r) => r.sig);

describe("shared test database: migration replays do not leak functions", () => {
  test("a clean build has no anon-executable member-site functions", async () => {
    await restoreBaselineFunctions();
    expect(await anonExecutable()).toEqual([]);
  });

  test("replaying 0054 by hand DOES resurrect the stale overloads and breaks the posture check (the hazard)", async () => {
    const db = await getDb();
    await db.exec(readFileSync(join(ROOT, "supabase", "migrations", "0054_company_supervisor_role.sql"), "utf8"));
    expect(await anonExecutable()).toEqual(["mg_assign_member_site(uuid,uuid)", "mg_unassign_member_site(uuid,uuid)"]);
    await expect(db.exec(POSTURE)).rejects.toThrow(/anon can execute unexpected functions: mg_assign_member_site, mg_unassign_member_site/);
    const dropped = await restoreBaselineFunctions(db);
    expect(dropped.sort()).toEqual(["mg_assign_member_site(uuid,uuid)", "mg_unassign_member_site(uuid,uuid)"]);
  });

  test("replayMigrations leaves no leaked function behind and the posture check passes right after", async () => {
    const db = await getDb();
    await replayMigrations(["0054_company_supervisor_role.sql", "0067_grace_period_control.sql"]);
    expect(await anonExecutable()).toEqual([]);
    await db.exec(POSTURE);
  });

  test("restoring never touches the functions the migration chain defines", async () => {
    const db = await getDb();
    const count = async () => Number(((await db.query(`select count(*) n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public'`)).rows[0] as { n: string }).n);
    const before = await count();
    expect(await restoreBaselineFunctions(db)).toEqual([]);
    expect(await count()).toBe(before);
  });
});

describe("the migration gate does not depend on file order", () => {
  const wf = readFileSync(join(ROOT, ".github", "workflows", "db-migrate.yml"), "utf8");
  test("the targeted tests run isolated (a fresh database per file) with the Bun version CI pins", () => {
    expect(wf).toMatch(/bun test \$\(cat selected-tests\.txt\) --isolate /);
    expect(wf).toContain('bun-version: "1.4.4"');
  });
});

// ---------------------------------------------------------------------------
// supabase/maintenance/purge_test_companies.sql — owner-run pre-launch clean-up of TEST companies and everything that belongs to
// them. Rehearsed on the shared fixture (two companies with sites, inspections, findings, corrective actions, incidents ...).
// Every test rolls back.
// ---------------------------------------------------------------------------
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, getFixture, withRole, type Runner } from "./helpers/pglite-db";

const SQL = readFileSync(join(import.meta.dir, "..", "supabase", "maintenance", "purge_test_companies.sql"), "utf8");
const FN = SQL.slice(SQL.indexOf("create or replace function pg_temp.mg_purge_test_companies"), SQL.lastIndexOf("$mg$;") + 5);
let f: Awaited<ReturnType<typeof getFixture>>;

beforeAll(async () => {
  f = await getFixture();
  await getDb();
});

const call = (run: Runner, names: string[], all: boolean, execute: boolean, phrase = "") =>
  run(`select * from pg_temp.mg_purge_test_companies(array[${names.map((n) => `'${n}'`).join(",")}]::text[], ${all}, ${execute}, '${phrase}')`);
async function fails(p: Promise<unknown>) {
  try { await p; } catch (e) { return String((e as Error).message); }
  return "";
}
/** counts of every table the purge may touch, for one company (by name) or everything else */
async function snapshot(run: Runner, company: string) {
  const q = async (sql: string) => Number((await run(sql))[0].n);
  const org = `(select id from public.organizations where name = '${company}')`;
  return {
    org: await q(`select count(*) n from public.organizations where name = '${company}'`),
    sites: await q(`select count(*) n from public.sites where organization_id = ${org}`),
    inspections: await q(`select count(*) n from public.inspections where site_id in (select id from public.sites where organization_id = ${org})`),
    findings: await q(`select count(*) n from public.findings where site_id in (select id from public.sites where organization_id = ${org})`),
    actions: await q(`select count(*) n from public.corrective_actions where site_id in (select id from public.sites where organization_id = ${org})`),
    members: await q(`select count(*) n from public.organization_members where organization_id = ${org}`),
    otherOrgs: await q(`select count(*) n from public.organizations where name <> '${company}'`),
    otherSites: await q(`select count(*) n from public.sites where organization_id is distinct from ${org}`),
    profiles: await q("select count(*) n from public.profiles"),
    audit: await q("select count(*) n from public.audit_log"),
  };
}
const COMPANY = "OreCo Liberia";

describe("dry run", () => {
  test("reports what would be deleted, table by table, and changes nothing", async () => {
    await withRole("postgres", null, async (run) => {
      await run(FN);
      const before = await snapshot(run, COMPANY);
      expect(before.sites).toBeGreaterThan(0);
      const rows = await call(run, [COMPANY], false, false);
      const byTable = Object.fromEntries(rows.filter((r) => r.step === "would delete").map((r) => [r.table_name, Number(r.row_count)]));
      expect(byTable.organizations).toBe(1);
      expect(byTable.sites ?? 0).toBe(before.sites);
      expect(byTable.inspections ?? 0).toBe(before.inspections);
      expect(byTable.findings ?? 0).toBe(before.findings);
      expect(byTable.corrective_actions ?? 0).toBe(before.actions);
      expect(byTable.profiles).toBeUndefined(); // accounts are never deleted
      const det = rows.find((r) => String(r.step).startsWith("accounts kept"))!;
      expect(Number(det.row_count)).toBeGreaterThan(0);
      expect(rows.find((r) => String(r.step).startsWith("DRY RUN"))!.table_name).toBe("DELETE 1 COMPANIES");
      expect(await snapshot(run, COMPANY)).toEqual(before);
    });
  });
});

describe("execute", () => {
  test("the confirmation phrase must be exact, otherwise nothing changes", async () => {
    await withRole("postgres", null, async (run) => {
      await run(FN);
      const before = await snapshot(run, COMPANY);
      for (const phrase of ["", "delete 1 companies", "DELETE 2 COMPANIES", "DELETE ALL"]) {
        expect(await fails(call(run, [COMPANY], false, true, phrase))).toContain("confirmation phrase must be exactly: DELETE 1 COMPANIES");
      }
      expect(await snapshot(run, COMPANY)).toEqual(before);
    });
  });

  test("deletes the company and everything that belongs to it; other companies, accounts and Ministry data are untouched", async () => {
    await withRole("postgres", null, async (run) => {
      await run(FN);
      const other = "AgriLib Mining";
      const otherBefore = await snapshot(run, other);
      const before = await snapshot(run, COMPANY);
      const rows = await call(run, [COMPANY], false, true, "DELETE 1 COMPANIES");
      expect(rows.some((r) => r.step === "DONE: companies deleted")).toBe(true);
      expect(rows.find((r) => r.step === "check: guards_enabled")!.table_name).toBe("true");
      const after = await snapshot(run, COMPANY);
      expect(after).toMatchObject({ org: 0, sites: 0, inspections: 0, findings: 0, actions: 0, members: 0 });
      expect(after.profiles).toBe(before.profiles); // no account deleted
      expect((await run(`select count(*)::int n from public.profiles where organization_id is not null and organization_id not in (select id from public.organizations)`))[0].n).toBe(0);
      expect((await run(`select organization_id from public.profiles where id = '${f.opB}'`))[0].organization_id).toBeNull(); // detached, kept
      expect(after.audit).toBe(before.audit + 2); // break-glass before and after
      const otherAfter = await snapshot(run, other);
      expect(otherAfter).toMatchObject({ org: otherBefore.org, sites: otherBefore.sites, inspections: otherBefore.inspections, findings: otherBefore.findings, actions: otherBefore.actions, members: otherBefore.members });
      // guards are back on: a client-style delete of a company is refused again
      expect(await fails(run(`delete from public.organizations where name = '${other}'`))).toContain("never deleted");
      expect(await fails(run(`delete from public.sites where organization_id = (select id from public.organizations where name = '${other}')`))).not.toBe("");
    });
  });

  test("the audit log records the purge with the company names", async () => {
    await withRole("postgres", null, async (run) => {
      await run(FN);
      await call(run, [COMPANY], false, true, "DELETE 1 COMPANIES");
      const a = await run("select action, details from public.audit_log where action like 'break_glass.purge_%' order by action");
      expect(a.map((r) => r.action)).toEqual(["break_glass.purge_finished", "break_glass.purge_started"]);
      expect(JSON.stringify(a.find((r) => r.action === "break_glass.purge_started")!.details)).toContain(COMPANY);
    });
  });

  test("all operator companies at once needs the flag and the phrase with the real count", async () => {
    await withRole("postgres", null, async (run) => {
      await run(FN);
      const n = Number((await run("select count(*) n from public.organizations where kind = 'operator'"))[0].n);
      expect(n).toBeGreaterThanOrEqual(2);
      expect(await fails(call(run, [], false, false))).toContain("no company matches"); // names empty and no flag: nothing selected
      await call(run, [], true, true, `DELETE ${n} COMPANIES`);
      expect(Number((await run("select count(*) n from public.organizations where kind = 'operator'"))[0].n)).toBe(0);
      expect(Number((await run("select count(*) n from public.sites"))[0].n)).toBe(0);
      expect(Number((await run("select count(*) n from public.profiles"))[0].n)).toBeGreaterThan(0);
    });
  });
});

describe("refusals", () => {
  test("an unknown name, or one of several names that does not match, stops everything", async () => {
    await withRole("postgres", null, async (run) => {
      await run(FN);
      const before = await snapshot(run, COMPANY);
      expect(await fails(call(run, ["No Such Company"], false, true, "DELETE 1 COMPANIES"))).toContain("no company matches");
      expect(await fails(call(run, [COMPANY, "No Such Company"], false, true, "DELETE 1 COMPANIES"))).toContain("did not match");
      expect(await snapshot(run, COMPANY)).toEqual(before);
    });
  });

  test("the launch lock makes the script refuse to run, even as a dry run", async () => {
    await withRole("postgres", null, async (run) => {
      await run(FN);
      await run(`insert into public.platform_settings (key, value) values ('production_data_locked', 'true') on conflict (key) do update set value = 'true'`);
      const before = await snapshot(run, COMPANY);
      expect(await fails(call(run, [COMPANY], false, false))).toContain("LOCKED");
      expect(await fails(call(run, [COMPANY], false, true, "DELETE 1 COMPANIES"))).toContain("LOCKED");
      expect(await snapshot(run, COMPANY)).toEqual(before);
    });
  });

  test("the whole purge is one transaction: rolling back restores everything, including guards and the audit log", async () => {
    await withRole("postgres", null, async (run) => {
      await run(FN);
      const before = await snapshot(run, COMPANY);
      await run("savepoint s1");
      await run(`create or replace function pg_temp.boom() returns trigger language plpgsql as $b$ begin raise exception 'boom'; end $b$`);
      await run(`create trigger z_boom before delete on public.corrective_actions for each row execute function pg_temp.boom()`);
      // (the purge switches user triggers off, so this trigger does not stop it; the point is that undoing it restores everything)
      await call(run, [COMPANY], false, true, "DELETE 1 COMPANIES");
      expect((await snapshot(run, COMPANY)).org).toBe(0);
      await run("rollback to savepoint s1");
      expect(await snapshot(run, COMPANY)).toEqual(before);
    });
  });
});

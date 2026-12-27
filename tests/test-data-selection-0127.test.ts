// 0127: the developer ticks what is enrolled. Synthetic data only; every test rolls back.
import { beforeAll, describe, expect, test } from "bun:test";
import { getDb, getFixture, withRole, type Runner } from "./helpers/pglite-db";

let f: Awaited<ReturnType<typeof getFixture>>;
beforeAll(async () => { f = await getFixture(); await getDb(); }, 120000);

const fails = async (run: Runner, sql: string) => {
  await run("savepoint s");
  try { await run(sql); await run("release savepoint s"); return ""; }
  catch (e) { await run("rollback to savepoint s"); return String((e as Error).message); }
};
type Item = { seq: number; item_table: string; label: string; enrolled: boolean };
async function developer(run: Runner) {
  const id = String((await run("select id from public.profiles where role = 'admin' order by created_at, id limit 1"))[0].id);
  await run(`update auth.users set email_confirmed_at = now() where id = '${id}'`);
  await run(`insert into public.platform_developers (user_id) values ('${id}') on conflict (user_id) do nothing`);
  await run(`insert into auth.mfa_factors (user_id, status, secret) values ('${id}', 'verified', 's')`);
  return id;
}
const login = async (run: Runner, id: string) => {
  await run(`select set_config('request.jwt.claims', '{"sub":"${id}","role":"authenticated","aal":"aal2"}', true)`);
  await run("set local role authenticated");
};
const one = async <T>(run: Runner, call: string) => (await run(`select public.${call} v`))[0].v as T;
const arr = (s: number[]) => `array[${s.join(",")}]::int[]`;
/** reads the registry as the owner, then returns to the signed-in developer */
const listed = async (run: Runner) => {
  await run("reset role");
  const n = Number((await run("select count(*) n from public.test_data_enrolments"))[0].n);
  await run("set local role authenticated");
  return n;
};

/** a company with a site, created by the developer; returns ids */
async function company(run: Runner, name: string) {
  const org = String((await run(`insert into public.organizations (name, kind, status) values ('${name}', 'operator', 'approved') returning id`))[0].id);
  await run(`insert into public.emergency_contacts (organization_id, name, phone) values ('${org}', '${name} contact', '0770000000')`);
  await run(`insert into public.sites (code, name, operator_name, mineral_type, county, district, community, status, latitude, longitude, organization_id, created_by)
    values ('MGL-BOMI-9${name.endsWith("A") ? "001" : "002"}', '${name} site', '${name}', 'Gold', 'Bomi', 'Senjeh', 'Bomi Hills', 'active', 6.85, -10.85, '${org}', (select id from public.profiles where role = 'admin' order by created_at, id limit 1))`);
  return org;
}

describe("item selection", () => {
  test("nothing is enrolled until ticked; attached records are listed and required; batches and removal work", async () => {
    await withRole("postgres", null, async (run) => {
      const dev = await developer(run);
      const a = await company(run, "Dev Made A");
      await company(run, "Dev Made B");
      await login(run, dev);
      const m = await one<{ id: string }>(run, "mg_test_data_prepare()");
      const groupOf = async (table: string, enrolled = false) =>
        (await one<{ items: Item[]; total: number }>(run, `mg_test_data_list('${m.id}', '${table}', ${enrolled}, 0, 200)`));
      const orgs = await groupOf("organizations");
      const pick = orgs.items.find((i) => i.label === "Dev Made A")!; // created by a developer: selectable like any other
      expect(pick).toBeDefined();
      expect(await listed(run)).toBe(0);

      const plan = await one<{ count: number; all: number[]; extra: Item[] }>(run, `mg_test_data_plan('${m.id}', ${arr([pick.seq])}, false)`);
      expect(plan.extra.map((i) => i.label)).toContain("Dev Made A contact");
      expect(plan.extra.map((i) => i.label)).toContain("Dev Made A site");
      expect(plan.extra.map((i) => i.label)).not.toContain("Dev Made B contact");
      expect(plan.extra.filter((i) => i.item_table === "profiles")).toEqual([]); // accounts are never pulled in
      expect(await fails(run, `select public.mg_test_data_enrol_selected('${m.id}', ${arr([pick.seq])}, 'ENROL 1 TEST RECORDS')`)).toContain("INCOMPLETE");
      expect(await fails(run, `select public.mg_test_data_enrol_selected('${m.id}', ${arr(plan.all)}, 'ENROL')`)).toContain("CONFIRM");
      await one(run, `mg_test_data_enrol_selected('${m.id}', ${arr(plan.all)}, 'ENROL ${plan.count} TEST RECORDS')`);
      expect(await listed(run)).toBe(plan.count);
      expect((await groupOf("organizations", true)).items.map((i) => i.label)).toEqual(["Dev Made A"]);

      // a record with a file: the file is attached when adding, and leaves with it when removing
      await run("reset role");
      const user = String((await run(`select id from public.profiles where id <> '${dev}' order by created_at, id limit 1`))[0].id);
      await run(`insert into storage.objects (bucket_id, name) values ('help-screenshots', '${user}/shot.png')`);
      await run(`insert into public.help_requests (reporter_id, description, screenshot_path) values ('${user}', 'synthetic report with a picture', '${user}/shot.png')`);
      await run("set local role authenticated");
      const m2 = await one<{ id: string }>(run, "mg_test_data_prepare()");
      const report = (await one<{ items: Item[] }>(run, `mg_test_data_list('${m2.id}', 'help_requests', false, 0, 200)`)).items.find((i) => i.label === "synthetic report with a picture")!;
      const withFile = await one<{ count: number; all: number[]; extra: Item[] }>(run, `mg_test_data_plan('${m2.id}', ${arr([report.seq])}, false)`);
      expect(withFile.extra.map((i) => i.label)).toEqual([`${user}/shot.png`]);
      await one(run, `mg_test_data_enrol_selected('${m2.id}', ${arr(withFile.all)}, 'ENROL ${withFile.count} TEST RECORDS')`);
      const listedReport = (await one<{ items: Item[] }>(run, `mg_test_data_list('${m2.id}', 'help_requests', true, 0, 200)`)).items[0];
      const gone = await one<{ count: number }>(run, `mg_test_data_plan('${m2.id}', ${arr([listedReport.seq])}, true)`);
      expect(gone.count).toBe(2);
      await one(run, `mg_test_data_unenrol('${m2.id}', ${arr([listedReport.seq])}, 'REMOVE 2 TEST RECORDS')`);

      // a record whose file is unclear can still be ticked; the file just stays off the list
      await run("reset role");
      await run(`insert into storage.objects (bucket_id, name) values ('help-screenshots', '${user}/shared.png')`);
      for (const d of ["shared picture one", "shared picture two"])
        await run(`insert into public.help_requests (reporter_id, description, screenshot_path) values ('${user}', 'synthetic ${d}', '${user}/shared.png')`);
      await run("set local role authenticated");
      const m3 = await one<{ id: string }>(run, "mg_test_data_prepare()");
      const shared = (await one<{ items: Item[] }>(run, `mg_test_data_list('${m3.id}', 'help_requests', false, 0, 200)`)).items.find((i) => i.label === "synthetic shared picture one")!;
      const alone = await one<{ count: number; all: number[]; extra: Item[] }>(run, `mg_test_data_plan('${m3.id}', ${arr([shared.seq])}, false)`);
      expect(alone.extra).toEqual([]);
      await one(run, `mg_test_data_enrol_selected('${m3.id}', ${arr(alone.all)}, 'ENROL 1 TEST RECORDS')`);
      await one(run, `mg_test_data_unenrol('${m3.id}', ${arr(alone.all)}, 'REMOVE 1 TEST RECORDS')`);

      // a second batch
      const second = (await groupOf("organizations")).items.find((i) => i.label === "Dev Made B")!;
      const plan2 = await one<{ count: number; all: number[] }>(run, `mg_test_data_plan('${m.id}', ${arr([second.seq])}, false)`);
      await one(run, `mg_test_data_enrol_selected('${m.id}', ${arr(plan2.all)}, 'ENROL ${plan2.count} TEST RECORDS')`);
      expect(await listed(run)).toBe(plan.count + plan2.count);

      // taking one attached record off the list takes its company off too, after saying so
      const contact = (await groupOf("emergency_contacts", true)).items.find((i) => i.label === "Dev Made A contact")!;
      const out = await one<{ count: number; all: number[]; extra: Item[] }>(run, `mg_test_data_plan('${m.id}', ${arr([contact.seq])}, true)`);
      expect(out.extra.map((i) => i.label)).toContain("Dev Made A");
      await one(run, `mg_test_data_unenrol('${m.id}', ${arr([contact.seq])}, 'REMOVE ${out.count} TEST RECORDS')`);
      expect(await listed(run)).toBe(plan.count + plan2.count - out.count);
      await run("reset role");
      expect(Number((await run(`select count(*) n from public.organizations where id = '${a}'`))[0].n)).toBe(1); // no data removed
      expect(await fails(run, "delete from public.test_data_enrolments")).toContain("IMMUTABLE");
    });
  });

  test("developer accounts cannot be ticked, others are refused, and closing stops everything", async () => {
    await withRole("postgres", null, async (run) => {
      const dev = await developer(run);
      await login(run, dev);
      const m = await one<{ id: string }>(run, "mg_test_data_prepare()");
      const accounts = await one<{ items: (Item & { detail: string })[]; seqs: number[] }>(run, `mg_test_data_list('${m.id}', 'profiles', false, 0, 200)`);
      await run("reset role");
      const mine = Number((await run(`select seq from public.test_data_manifest_items where manifest_id = '${m.id}' and record_key->>'id' = '${dev}' and item_table = 'profiles'`))[0].seq);
      expect(accounts.seqs).not.toContain(mine);
      await login(run, dev);
      expect(await fails(run, `select public.mg_test_data_enrol_selected('${m.id}', ${arr([mine])}, 'ENROL 1 TEST RECORDS')`)).toContain("NOT_ELIGIBLE");
      await run(`select set_config('request.jwt.claims', '{"sub":"${f.opA}","role":"authenticated","aal":"aal2"}', true)`);
      for (const c of ["mg_test_data_prepare()", `mg_test_data_list('${m.id}', 'profiles', false)`, `mg_test_data_plan('${m.id}', array[1], false)`,
        `mg_test_data_enrol_selected('${m.id}', array[1], 'x')`, `mg_test_data_unenrol('${m.id}', array[1], 'x')`])
        expect(JSON.stringify(await run(`select public.${c} v`))).toContain("FORBIDDEN");
      await run(`select set_config('request.jwt.claims', '{"sub":"${dev}","role":"authenticated","aal":"aal2"}', true)`);
      await run("select public.mg_test_data_close_enrolment('CLOSE TEST DATA ENROLMENT')");
      expect(await fails(run, "select public.mg_test_data_prepare()")).toContain("CLOSED");
    });
  });
});

// 0125 developer protection + 0126 test-data registry (PR1). Synthetic data only; every test rolls back.
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, getFixture, withRole, type Runner } from "./helpers/pglite-db";

let f: Awaited<ReturnType<typeof getFixture>>;
beforeAll(async () => { f = await getFixture(); await getDb(); }, 120000);

const fails = async (run: Runner, sql: string) => {
  await run("savepoint s");
  try { await run(sql); await run("release savepoint s"); return ""; }
  catch (e) { await run("rollback to savepoint s"); return String((e as Error).message); }
};
const claims = (sub: string, aal: string) =>
  `select set_config('request.jwt.claims', '{"sub":"${sub}","role":"authenticated","aal":"${aal}"}', true)`;
const as = async (run: Runner, sub: string, aal = "aal2") => { await run(claims(sub, aal)); await run("set local role authenticated"); };
const owner = (run: Runner) => run("reset role");
/** the fixture's Ministry admin becomes the developer; returns its id */
async function makeDeveloper(run: Runner) {
  const id = String((await run("select id from public.profiles where role = 'admin' order by created_at, id limit 1"))[0].id);
  await run(`update auth.users set email_confirmed_at = now() where id = '${id}'`);
  await run(`insert into public.platform_developers (user_id) values ('${id}') on conflict (user_id) do nothing`);
  await run(`insert into auth.mfa_factors (user_id, status, secret) values ('${id}', 'verified', 's1')`);
  return id;
}
type Manifest = { id: string; item_count: number; summary: { counts: { item_table: string; kind: string; class: string; n: number }[]; blockers: unknown[] } };
const manifest = async (run: Runner, at = "now()") => (await run(`select public.mg_test_data_create_manifest(${at}) m`))[0].m as Manifest;

// 0127 replaced "enrol everything" with selection; these scenarios tick every eligible item
const enrolAll = (m: { id: string }) => `select public.mg_test_data_enrol_selected('${m.id}', s.a, 'ENROL ' || cardinality(s.a) || ' TEST RECORDS')
  from (select array_agg((i->>'seq')::int) a from generate_series(0, 2000, 500) o, jsonb_array_elements(public.mg_test_data_manifest_items('${m.id}', o, 500)) i where i->>'class' = 'include') s`;

describe("classification and completeness", () => {
  test("every public table is classified, and every rule names a real table", async () => {
    await withRole("postgres", null, async (run) => {
      const missing = await run(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r','p') and c.relname not in (select table_name from public.mg_test_data_rules())`);
      expect(missing).toEqual([]);
      expect(await run("select table_name from public.mg_test_data_rules() where to_regclass('public.' || table_name) is null")).toEqual([]);
      expect(await run("select table_name from public.mg_test_data_rules() group by 1 having count(*) > 1")).toEqual([]);
    });
  });
  test("the preview holds every row of every enrolled table, developers marked as protected, no infrastructure", async () => {
    await withRole("postgres", null, async (run) => {
      const dev = await makeDeveloper(run);
      await as(run, dev);
      const m = await manifest(run);
      await owner(run);
      const counts = m.summary.counts;
      for (const r of await run("select table_name from public.mg_test_data_rules() where disposition = 'enrol'")) {
        const want = Number((await run(`select count(*) n from public.${r.table_name}`))[0].n);
        const got = counts.filter((c) => c.kind !== "file" && c.item_table === r.table_name).reduce((a, c) => a + Number(c.n), 0);
        expect([r.table_name, got]).toEqual([r.table_name, want]);
      }
      const files = counts.filter((c) => c.kind === "file").reduce((a, c) => a + Number(c.n), 0);
      expect(files).toBe(Number((await run("select count(*) n from storage.objects"))[0].n));
      expect(await run(`select class from public.test_data_manifest_items where kind = 'account' and record_key->>'id' = '${dev}'`)).toEqual([{ class: "developer_protected" }]);
      expect(await run(`select 1 from public.test_data_manifest_items i join public.mg_test_data_rules() r on r.table_name = i.item_table where r.disposition = 'protected'`)).toEqual([]);
    });
  });
});

describe("authorization", () => {
  test("only a developer with a second factor gets in; tables are closed to clients", async () => {
    await withRole("postgres", null, async (run) => {
      const dev = await makeDeveloper(run);
      const calls = ["select public.mg_test_data_status()", "select public.mg_test_data_create_manifest(now())",
        "select public.mg_test_data_manifest_items(gen_random_uuid())", "select public.mg_test_data_enrol_selected(gen_random_uuid(), array[1], 'x')",
        "select public.mg_test_data_close_enrolment('CLOSE TEST DATA ENROLMENT')"];
      for (const [who, aal] of [[dev, "aal1"], [f.opA, "aal2"], [f.guest, "aal2"]]) {
        await as(run, who, aal);
        for (const c of calls) expect(JSON.stringify(await run(c))).toMatch(/refused.{3}(FORBIDDEN|MFA_REQUIRED)/);
        await owner(run);
      }
      expect(Number((await run("select count(*) n from public.test_data_refusals"))[0].n)).toBe(calls.length * 3);
      const pooled = "select attempts from public.test_data_refusals where actor_id = '00000000-0000-0000-0000-000000000000' and function_name = 'status'";
      const before = Number((await run(pooled))[0].attempts);
      await as(run, f.guest);
      await run(calls[0]);
      await owner(run);
      expect(Number((await run(pooled))[0].attempts)).toBe(before + 1); // no new row for a public account
      expect(Number((await run("select count(*) n from public.audit_log where action = 'test_data.refused'"))[0].n)).toBe(calls.length * 3);
      await run("set local role anon");
      for (const c of calls) expect(await fails(run, c)).toMatch(/permission denied/);
      await owner(run);
      await as(run, dev);
      for (const t of ["test_data_manifests", "test_data_manifest_items", "test_data_enrolments", "test_data_state"])
        expect(await fails(run, `select * from public.${t}`)).toMatch(/permission denied/);
      expect(await fails(run, "select public.mg_test_data_inventory_sql(now())")).toMatch(/permission denied/);
      await owner(run);
      await run(`update public.platform_developers set revoked_at = null where user_id = '${dev}'`);
      await run("set local mg.developer_change_authorized = '1'");
      await run(`update public.platform_developers set revoked_at = now() where user_id = '${dev}'`);
      await as(run, dev);
      expect(JSON.stringify(await run("select public.mg_test_data_status()"))).toContain("FORBIDDEN");
    });
  });
});

describe("file classification", () => {
  test("every public column that looks like a Storage path is registered", async () => {
    await withRole("postgres", null, async (run) => {
      const cols = await run(`select table_name || '.' || column_name c from information_schema.columns
        where table_schema = 'public' and column_name ~* '(storage|screenshot|avatar|attachment|photo|file|object).*(path|url|key)|^(storage_path|file_url)$'
          and table_name not like 'test\\_data%'
        except select table_name || '.' || path_column from public.mg_test_data_file_refs() order by 1`);
      expect(cols).toEqual([]);
    });
  });

  test("only files that enrolled records point at are eligible; the rest can never be enrolled", async () => {
    await withRole("postgres", null, async (run) => {
      const dev = await makeDeveloper(run);
      const user = String(f.opA);
      const file = (bucket: string, name: string) => run(`insert into storage.objects (bucket_id, name) values ('${bucket}', '${name}')`);
      const help = (path: string, at = "now() - interval '2 days'", who = user) =>
        run(`insert into public.help_requests (reporter_id, description, screenshot_path, created_at) values ('${who}', 'synthetic problem report', '${path}', ${at})`);
      await run("update public.profiles set created_at = now() - interval '2 days'");
      const names = { linked: `${user}/linked.png`, orphan: `${user}/orphan.png`, mixed: `${user}/mixed.png`, wrong: `${dev}/wrong.png`,
        twice: `${user}/twice.png`, newer: `${user}/newer-record.png`, devRow: `${dev}/dev-avatar-unlinked.jpg` };
      for (const n of [names.linked, names.orphan, names.mixed, names.wrong, names.twice, names.newer]) await file("help-screenshots", n);
      await file("avatars", names.devRow);
      await run("update storage.objects set created_at = now() - interval '2 days'");
      await help(names.linked);
      await help(names.twice);
      await help(names.twice);
      await help(names.mixed);
      await help(names.mixed, "now()", user);
      await help(names.wrong);               // uploaded in another account's folder
      await help(names.newer, "now()");      // only a record newer than the cutoff points at it
      await as(run, dev);
      const m = await manifest(run, "now() - interval '1 hour'");
      await owner(run);
      const got = async (name: string) => (await run(`select class || ':' || reason v from public.test_data_manifest_items where manifest_id = '${m.id}' and kind = 'file' and record_key->>'name' = '${name}'`))[0]?.v;
      expect(await got(names.linked)).toBe("include:referenced_by_enrolled");
      expect(await got(names.orphan)).toBe("needs_review:orphaned");
      expect(await got(names.mixed)).toBe("needs_review:mixed_references");
      expect(await got(names.wrong)).toBe("needs_review:owner_mismatch");
      expect(await got(names.twice)).toBe("needs_review:shared");
      expect(await got(names.newer)).toBe("after_cutoff:referencing_record_not_enrolled");
      expect(await got(names.devRow)).toBe("developer_protected:referenced_by_developer");
      // even the owner cannot put an ineligible item into the registry
      for (const n of [names.orphan, names.mixed, names.wrong, names.twice, names.newer])
        expect(await fails(run, `insert into public.test_data_enrolments (kind, item_table, record_key, manifest_id, enrolled_by)
          values ('file', 'help-screenshots', jsonb_build_object('name', '${n}'), '${m.id}', '${dev}')`)).toContain("NOT_ELIGIBLE");
    });
  });

  test("files needing review do not block enrolment and are left out of it", async () => {
    await withRole("postgres", null, async (run) => {
      const dev = await makeDeveloper(run);
      await run(`insert into storage.objects (bucket_id, name) values ('evidence', 'nobody/orphan.jpg')`);
      await as(run, dev);
      const m = await manifest(run);
      await run(enrolAll(m));
      await owner(run);
      expect(await run(`select 1 from public.test_data_enrolments where record_key->>'name' = 'nobody/orphan.jpg'`)).toEqual([]);
      expect(Number((await run("select count(*) n from public.test_data_enrolments"))[0].n)).toBe(m.item_count);
    });
  });
});

describe("refusal logging is bounded", () => {
  test("past 50 rows in an hour new callers are pooled, and a counter stops at 1000", async () => {
    await withRole("postgres", null, async (run) => {
      await run(`insert into public.test_data_refusals (actor_id, function_name, reason, hour)
        select gen_random_uuid(), 'status', 'FORBIDDEN', date_trunc('hour', now()) from generate_series(1, 50)`);
      await as(run, f.opA);
      await run("select public.mg_test_data_status()");
      await owner(run);
      const pooled = "actor_id = '00000000-0000-0000-0000-000000000000' and function_name = 'status'";
      expect(await run(`select 1 from public.test_data_refusals where actor_id = '${f.opA}'`)).toEqual([]);
      expect(Number((await run(`select attempts from public.test_data_refusals where ${pooled}`))[0].attempts)).toBe(1);
      await run(`update public.test_data_refusals set attempts = 1000 where ${pooled}`);
      await as(run, f.opA);
      expect(JSON.stringify(await run("select public.mg_test_data_status()"))).toContain("FORBIDDEN");
      await owner(run);
      expect(Number((await run(`select attempts from public.test_data_refusals where ${pooled}`))[0].attempts)).toBe(1000);
    });
  });
});

describe("enrolment safeguards", () => {
  test("changes no application data and needs the exact phrase", async () => {
    await withRole("postgres", null, async (run) => {
      const dev = await makeDeveloper(run);
      const snap = async () => (await run("select (select count(*) from public.sites) s, (select count(*) from public.profiles) p, (select count(*) from storage.objects) o"))[0];
      const before = await snap();
      await as(run, dev);
      const m = await manifest(run);
      expect(await fails(run, `select public.mg_test_data_enrol_selected('${m.id}', array[(select (i->>'seq')::int from jsonb_array_elements(public.mg_test_data_manifest_items('${m.id}')) i where i->>'class' = 'include' and i->>'item_table' = 'public_content' limit 1)], 'ENROL')`)).toMatch(/CONFIRM|NOT_ELIGIBLE|EMPTY/);
      await run(enrolAll(m));
      await owner(run);
      expect(await snap()).toEqual(before);
      expect(Number((await run("select count(*) n from public.test_data_enrolments"))[0].n)).toBe(m.item_count);
      expect(await run(`select 1 from public.test_data_enrolments where record_key->>'id' = '${dev}' and kind = 'account'`)).toEqual([]);
      expect(await fails(run, "update public.test_data_enrolments set enrolled_at = now()")).toContain("IMMUTABLE");
    });
  });
  test("a newer record is excluded, and one linked to older data blocks enrolment", async () => {
    await withRole("postgres", null, async (run) => {
      const dev = await makeDeveloper(run);
      await run("update public.organizations set created_at = now() - interval '2 days'");
      await run("update public.sites set created_at = now() - interval '2 days'");
      await run(`insert into public.organizations (name, kind, status) values ('Real Newcomer Ltd', 'operator', 'approved')`);
      await run(`insert into public.emergency_contacts (organization_id, name, phone) select id, 'n', '0770000000' from public.organizations where name <> 'Real Newcomer Ltd' limit 1`).catch(() => undefined);
      await as(run, dev);
      const m = await manifest(run, "now() - interval '1 day'");
      await owner(run);
      expect(await run(`select i.class from public.test_data_manifest_items i join public.organizations o on o.id::text = i.record_key->>'id'
        where o.name = 'Real Newcomer Ltd'`)).toEqual([{ class: "after_cutoff" }]);
      expect(m.summary.blockers.length).toBeGreaterThan(0);
      await as(run, dev);
      expect(await fails(run, enrolAll(m))).toContain("INCOMPLETE"); // the newer attached record cannot be ticked
    });
  });
  test("a change after the preview, an unclassified table, a future cutoff and closing all refuse", async () => {
    await withRole("postgres", null, async (run) => {
      const dev = await makeDeveloper(run);
      await as(run, dev);
      expect(await fails(run, "select public.mg_test_data_create_manifest(now() + interval '1 hour')")).toContain("BAD_CUTOFF");
      const m = await manifest(run);
      const enrol = enrolAll(m);
      await owner(run);
      await run("savepoint a");
      await run("create table public.zz_new (id int primary key)");
      await as(run, dev);
      expect(await fails(run, enrol)).toContain("BLOCKED");
      await owner(run);
      await run("rollback to savepoint a");
      await run(`insert into public.organizations (name, kind, status, created_at) values ('Backdated Co', 'operator', 'approved', now() - interval '1 day')`);
      await as(run, dev);
      expect(await fails(run, enrol)).toBe(""); // a record added after the preview is simply not on it
      await run("select public.mg_test_data_close_enrolment('CLOSE TEST DATA ENROLMENT')");
      expect(await fails(run, enrol)).toContain("CLOSED");
    });
  });
});

describe("developer accounts are protected", () => {
  test("revoke_developer.sql still works, carrying the authorization for its own statement", async () => {
    await withRole("postgres", null, async (run) => {
      const dev = await makeDeveloper(run);
      const email = String((await run(`select email from public.profiles where id = '${dev}'`))[0].email);
      const script = readFileSync(join(import.meta.dir, "..", "supabase", "maintenance", "revoke_developer.sql"), "utf8");
      expect((await run(script.replace("replace-with-email@example.org", email))).length).toBe(1);
    });
  });
  test("cannot be deleted, demoted, restricted, anonymised or revoked without the owner switch", async () => {
    await withRole("postgres", null, async (run) => {
      const dev = await makeDeveloper(run);
      for (const sql of [
        `delete from auth.users where id = '${dev}'`, `delete from public.profiles where id = '${dev}'`,
        `update public.profiles set role = null where id = '${dev}'`, `update public.profiles set deleted_at = now() where id = '${dev}'`,
        `update public.profiles set restricted_at = now() where id = '${dev}'`,
        `update public.platform_developers set revoked_at = now() where user_id = '${dev}'`,
        `delete from public.platform_developers where user_id = '${dev}'`,
      ]) expect(await fails(run, sql)).toContain("PROTECTED");
    });
  });
  test("the post-deployment security posture check still passes", async () => {
    await withRole("postgres", null, async (run) => {
      const sql = readFileSync(join(import.meta.dir, "..", "supabase", "checks", "security_posture.sql"), "utf8");
      const block = sql.slice(sql.indexOf("do $$"), sql.indexOf("end $$;") + 7);
      expect(await fails(run, block)).toBe("");
    });
  });
  test("a developer keeps at least one verified factor; a spare can be replaced; the owner can recover", async () => {
    await withRole("postgres", null, async (run) => {
      const dev = await makeDeveloper(run);
      const mine = `user_id = '${dev}'`;
      expect(await fails(run, `delete from auth.mfa_factors where ${mine}`)).toContain("PROTECTED");
      expect(await fails(run, `update auth.mfa_factors set status = 'unverified' where ${mine}`)).toContain("PROTECTED");
      // the Auth service may rewrite the stored secret (re-encryption); that must not break sign-in
      expect(await fails(run, `update auth.mfa_factors set secret = 'rewritten' where ${mine}`)).toBe("");
      await run(`insert into auth.mfa_factors (user_id, status, secret) values ('${dev}', 'verified', 's2')`);
      expect(await fails(run, `delete from auth.mfa_factors where id = (select id from auth.mfa_factors where ${mine} limit 1)`)).toBe("");
      expect(await fails(run, `delete from auth.mfa_factors where ${mine}`)).toContain("PROTECTED");
      const script = readFileSync(join(import.meta.dir, "..", "supabase", "maintenance", "recover_developer_factor.sql"), "utf8");
      const email = String((await run(`select email from public.profiles where id = '${dev}'`))[0].email);
      expect((await run(script.replace("replace-with-email@example.org", email))).length).toBe(1);
    });
  });
  test("PR1 ships no removal or scheduling code", () => {
    for (const n of ["0125_developer_account_protection", "0126_test_data_registry_and_preview"]) {
      const sql = readFileSync(join(import.meta.dir, "..", "supabase", "migrations", `${n}.sql`), "utf8").replace(/--.*$/gm, "");
      expect(sql).not.toMatch(/delete\s+from|truncate|drop\s+table|cron\.|disable\s+trigger/i);
    }
  });
});

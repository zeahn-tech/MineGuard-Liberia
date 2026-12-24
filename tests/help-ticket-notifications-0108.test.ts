import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, getFixture, withRole, type Runner } from "./helpers/pglite-db";

// Migration 0108 — a new problem report notifies every active developer, in the app and (content-free) by push.
// Every case rolls back.

let f: Awaited<ReturnType<typeof getFixture>>;
const DEV = "00000000-0000-4000-8000-0000000d0001";
const DEV2 = "00000000-0000-4000-8000-0000000d0002";
const OLD = "00000000-0000-4000-8000-0000000d0003";
const PUB = "00000000-0000-4000-8000-0000000d0004";
beforeAll(async () => { f = await getFixture(); });
beforeEach(async () => {
  const db = await getDb();
  await db.exec(`delete from public.general_push_outbox where category in ('inspection_decision','ministry_notice','help_ticket'); delete from public.push_preferences where category in ('inspection_decision','ministry_notice','help_ticket')`);
  for (const m of ["0062_push_subscription_lifecycle", "0063_general_push_notifications", "0064_push_endpoint_policy", "0072_general_push_gap_fixes", "0074_general_push_audience", "0082_assignment_notifications", "0097_inspection_decision_notifications", "0098_ministry_notices", "0104_developer_help_requests", "0105_help_request_ticket_fields", "0108_help_ticket_notifications"]) {
    await db.exec(readFileSync(join(import.meta.dir, "..", "supabase", "migrations", `${m}.sql`), "utf8"));
  }
});


const as = (run: Runner, uid: string) =>
  run(`select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true)`);

async function world<T>(fn: (run: Runner) => Promise<T>) {
  return withRole("postgres", null, async (run) => {
    // 0125 protects developer accounts; these scenarios revoke or delete one on purpose, as the authorized owner
    await run("select set_config('mg.developer_change_authorized', '1', true)");
    await run(`insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values
      ('${DEV}','dev@owner.test', now(), '{"name":"Dev One"}'), ('${DEV2}','dev2@owner.test', now(), '{"name":"Dev Two"}'),
      ('${OLD}','old@owner.test', now(), '{"name":"Former Dev"}'), ('${PUB}','pub@example.test', now(), '{"name":"Pat Public"}')`);
    await run(`insert into public.platform_developers (user_id) values ('${DEV}'), ('${DEV2}')`);
    await run(`insert into public.platform_developers (user_id, revoked_at) values ('${OLD}', now())`);
    return fn(run);
  });
}
const send = async (run: Runner, summary = "Emergency tab is blank") => {
  await run("set local role authenticated");
  await as(run, PUB);
  const r = await run("select public.mg_submit_help_ticket('Pat Public','pat@example.com',$1,'The Emergency tab shows a blank screen; I expect the contacts list.','incidents_emergency','/operate','ua',null) as r", [summary]);
  await run("reset role");
  return (r[0].r as { id: string }).id;
};
const notes = (run: Runner, uid: string) =>
  run(`select * from public.notifications where user_id = '${uid}' and kind = 'help_ticket' order by created_at`);

describe("in-app notification", () => {
  test("every active developer is notified once, with the summary and a link to the inbox; nobody else is", async () => {
    await world(async (run) => {
      const id = await send(run);
      for (const uid of [DEV, DEV2]) {
        const n = await notes(run, uid);
        expect(n).toHaveLength(1);
        expect(n[0]).toMatchObject({
          source_key: `ticket:${id}`, severity: "info", title: "New problem report",
          link_to: "/developer/help", body: "Emergency tab is blank (Incidents or emergency)",
        });
      }
      for (const uid of [OLD, PUB, f.admin, f.opA]) expect(await notes(run, uid)).toHaveLength(0);
    });
  });
  test("a report from the older form (0104) notifies too, using the start of the description", async () => {
    await world(async (run) => {
      await run("set local role authenticated");
      await as(run, PUB);
      await run("select public.mg_submit_help_request('An older report that has no summary at all', '/x', 'ua', null)");
      await run("reset role");
      const n = await notes(run, DEV);
      expect(n).toHaveLength(1);
      expect(n[0].body).toBe("An older report that has no summary at all");
    });
  });
});

describe("push", () => {
  test("help_ticket is a push category, default ON for active developers and not for anyone else", async () => {
    await world(async (run) => {
      expect(((await run("select public.mg_push_categories() as c"))[0].c as string[])).toContain("help_ticket");
      const prefs = await run("select user_id, enabled from public.push_preferences where category = 'help_ticket' order by user_id");
      expect(prefs.map((p) => p.user_id).sort()).toEqual([DEV, DEV2]);
      expect(prefs.every((p) => p.enabled === true)).toBe(true);
    });
  });
  test("a developer who turned it off stays off, and a newly added developer gets it on", async () => {
    await world(async (run) => {
      await run("set local role authenticated");
      await as(run, DEV);
      await run("select public.mg_push_prefs_set('{\"help_ticket\":false}'::jsonb)");
      await run("reset role");
      const p = await run(`select enabled from public.push_preferences where user_id = '${DEV}' and category = 'help_ticket'`);
      expect(p[0].enabled).toBe(false);
      await run(`insert into public.platform_developers (user_id) values ('${PUB}')`);
      const q = await run(`select enabled from public.push_preferences where user_id = '${PUB}' and category = 'help_ticket'`);
      expect(q[0].enabled).toBe(true);
    });
  });
  test("delivery re-checks the audience: still a developer, and the report still new", async () => {
    await world(async (run) => {
      const id = await send(run);
      const nid = (await notes(run, DEV))[0].id as string;
      expect((await run(`select public.mg_push_audience_ok('${DEV}', '${nid}') as ok`))[0].ok).toBe(true);
      await run(`update public.help_requests set status = 'resolved' where id = '${id}'`);
      expect((await run(`select public.mg_push_audience_ok('${DEV}', '${nid}') as ok`))[0].ok).toBe(false);
      await run(`update public.help_requests set status = 'new' where id = '${id}'`);
      await run(`update public.platform_developers set revoked_at = now() where user_id = '${DEV}'`);
      expect((await run(`select public.mg_push_audience_ok('${DEV}', '${nid}') as ok`))[0].ok).toBe(false);
    });
  });
  test("a push is queued for each developer who has the category on, none for one who opted out or for non-developers", async () => {
    await world(async (run) => {
      await run("set local role authenticated");
      await as(run, DEV2);
      await run("select public.mg_push_prefs_set('{\"help_ticket\":false}'::jsonb)");
      await run("reset role");
      await send(run);
      const out = await run("select user_id, category from public.general_push_outbox where category = 'help_ticket'");
      expect(out).toEqual([{ user_id: DEV, category: "help_ticket" }]);
      // the in-app notification is unaffected by the push choice
      expect(await notes(run, DEV2)).toHaveLength(1);
    });
  });
});

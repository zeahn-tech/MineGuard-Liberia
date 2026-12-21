/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed RPC results in assertions */
// Migration 0118 — notification categories are role-targeted by the database. Real Postgres (PGlite).
//   * who may have each category (mg_push_category_eligible), including the corrective-action rule of migration 0046
//   * settings: a category the person may not have is off, hidden from mg_push_categories_mine and cannot be turned on
//   * queue + delivery: nothing is queued or delivered to a role that may not have the category; delivery is deny-by-default
//   * the browser's derived notifications (mg_notifications_sync) are allow-listed and role-checked; no client INSERT any more
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, getFixture, withRole, type Runner } from "./helpers/pglite-db";

let f: Awaited<ReturnType<typeof getFixture>>;
beforeAll(async () => { f = await getFixture(); });
beforeEach(async () => {
  const db = await getDb();
  await db.exec(`delete from public.general_push_outbox where category in ('inspection_decision', 'ministry_notice', 'help_ticket', 'export_ready'); delete from public.push_preferences where category in ('inspection_decision', 'ministry_notice', 'help_ticket', 'export_ready')`);
  for (const m of ["0062_push_subscription_lifecycle", "0063_general_push_notifications", "0064_push_endpoint_policy", "0072_general_push_gap_fixes", "0074_general_push_audience", "0082_assignment_notifications", "0097_inspection_decision_notifications", "0098_ministry_notices", "0108_help_ticket_notifications", "0113_export_in_app_delivery", "0118_notification_role_targeting"]) {
    await db.exec(readFileSync(join(import.meta.dir, "..", "supabase", "migrations", `${m}.sql`), "utf8"));
  }
});

const DEV = "dddd0000-0000-4000-8000-0000000000d1";
const UUID = "00000000-0000-4000-8000-0000000000aa";
const owner = (fn: (run: Runner) => Promise<unknown>) => withRole("postgres", null, fn);
const authed = (uid: string, fn: (run: Runner) => Promise<unknown>) => withRole("authenticated", { sub: uid, role: "authenticated" }, fn);
async function fails(p: Promise<unknown>): Promise<string> { try { await p; } catch (e) { return String((e as Error).message); } return ""; }
const setRole = (run: Runner, role: string) => run("update public.organization_members set org_role = $1 where user_id = $2", [role, f.opA]);
const eligible = async (run: Runner, user: string, cat: string) => (await run("select public.mg_push_category_eligible($1, $2) as ok", [user, cat]))[0].ok as boolean;
async function notify(run: Runner, user: string, kind: string, key: string) {
  return (await run(
    `insert into public.notifications (user_id, source_key, kind, severity, title, body, link_to, event_at)
     values ($1, $2, $3, 'info', 'Test', '', '/operate', now()) returning id`, [user, key, kind]))[0].id as string;
}
const audienceOk = async (run: Runner, user: string, nid: string) => (await run("select public.mg_push_audience_ok($1, $2) as ok", [user, nid]))[0].ok as boolean;
const outbox = (run: Runner, nid: string) => run("select * from public.general_push_outbox where notification_id = $1", [nid]);
const prefOn = (run: Runner, user: string, cat: string) => run("insert into public.push_preferences (user_id, category, enabled) values ($1, $2, true) on conflict (user_id, category) do update set enabled = true", [user, cat]);
const caItem = (key = "ca-1:overdue") => ({ source_key: key, kind: "ca_deadline", severity: "urgent", title: "Overdue corrective action", body: "x", link_to: "/operate/corrective-actions", event_at: new Date().toISOString() });

describe("who may have a category", () => {
  test("corrective-action categories: only the roles that can act on them (company) and Ministry staff", async () => {
    await owner(async (run) => {
      for (const [role, expected] of [["company_admin", true], ["site_manager", true], ["safety_officer", true], ["supervisor", false], ["worker", false], ["onboarding_officer", false]] as const) {
        await setRole(run, role);
        expect({ role, ca_deadline: await eligible(run, f.opA, "ca_deadline") }).toEqual({ role, ca_deadline: expected });
        expect({ role, ca_decision: await eligible(run, f.opA, "ca_decision") }).toEqual({ role, ca_decision: expected });
      }
      for (const staff of [f.admin, f.county, f.national]) expect(await eligible(run, staff, "ca_deadline")).toBe(true);
    });
  });
  test("a company member whose membership is no longer active is not eligible for corrective-action notices", async () => {
    await owner(async (run) => {
      await run("update public.organization_members set status = 'revoked' where user_id = $1", [f.opA]);
      expect(await eligible(run, f.opA, "ca_deadline")).toBe(false);
    });
  });
  test("company-administrator categories are not available to other company roles; developer and export categories follow their own rule", async () => {
    await owner(async (run) => {
      await run("insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data) values ($1, 'dev@owner.test', now(), '{\"name\":\"Dev\"}')", [DEV]);
      await run("insert into public.platform_developers (user_id) values ($1)", [DEV]);
      const adminOnly = ["company_join_request", "company_status", "site_status", "ministry_notice"];
      await setRole(run, "company_admin");
      for (const c of adminOnly) expect({ c, ok: await eligible(run, f.opA, c) }).toEqual({ c, ok: true });
      for (const role of ["site_manager", "safety_officer", "supervisor", "worker", "onboarding_officer"]) {
        await setRole(run, role);
        for (const c of adminOnly) expect({ role, c, ok: await eligible(run, f.opA, c) }).toEqual({ role, c, ok: false });
      }
      expect(await eligible(run, DEV, "help_ticket")).toBe(true);
      expect(await eligible(run, f.opA, "help_ticket")).toBe(false);
      expect(await eligible(run, f.admin, "export_ready")).toBe(true);
      expect(await eligible(run, f.opA, "export_ready")).toBe(false);
      expect(await eligible(run, f.opA, "no_such_category")).toBe(false);
    });
  });
});

describe("settings", () => {
  test("a worker is offered no corrective-action or administrator category and cannot turn one on", async () => {
    // withRole rolls back, so the role is set inside the same transaction, as owner, before switching to the signed-in session
    await withRole("postgres", null, async (run) => {
      await setRole(run, "worker");
      await run("set local role authenticated");
      await run(`select set_config('request.jwt.claims', '{"sub":"${f.opA}","role":"authenticated"}', true)`);
      const mine = ((await run("select public.mg_push_categories_mine() as c"))[0].c as string[]);
      expect(mine).toContain("company_invitation");
      expect(mine).toContain("inspection_assignment");
      for (const c of ["ca_deadline", "ca_decision", "company_status", "site_status", "company_join_request", "ministry_notice", "help_ticket", "export_ready"]) expect(mine).not.toContain(c);
      expect(await fails(run("select public.mg_push_prefs_set('{\"ca_deadline\": true}'::jsonb)"))).toMatch(/not available for your role/);
      await run("select public.mg_push_prefs_set('{\"ca_deadline\": false}'::jsonb)"); // turning off is always allowed
      expect(((await run("select public.mg_push_prefs_get() as p"))[0].p as Record<string, boolean>).ca_deadline).toBe(false);
    });
  });
  test("a safety officer is offered and can turn on the corrective-action categories", async () => {
    await authed(f.opA, async (run) => {
      const mine = ((await run("select public.mg_push_categories_mine() as c"))[0].c as string[]);
      expect(mine).toContain("ca_deadline");
      expect(mine).not.toContain("company_status");
      await run("select public.mg_push_prefs_set('{\"ca_deadline\": true}'::jsonb)");
      expect(((await run("select public.mg_push_prefs_get() as p"))[0].p as Record<string, boolean>).ca_deadline).toBe(true);
    });
  });
  test("a stored choice for a category the person may not have reads back as off", async () => {
    await withRole("postgres", null, async (run) => {
      await setRole(run, "worker");
      await prefOn(run, f.opA, "ca_deadline");
      await run("set local role authenticated");
      await run(`select set_config('request.jwt.claims', '{"sub":"${f.opA}","role":"authenticated"}', true)`);
      expect(((await run("select public.mg_push_prefs_get() as p"))[0].p as Record<string, boolean>).ca_deadline).toBe(false);
    });
  });
});

describe("queue and delivery", () => {
  test("nothing is queued for a worker even with the category stored on; a safety officer's is queued", async () => {
    await owner(async (run) => {
      await setRole(run, "worker");
      await prefOn(run, f.opA, "ca_deadline");
      const none = await notify(run, f.opA, "ca_deadline", "ca-9:overdue");
      expect(await outbox(run, none)).toHaveLength(0);
      expect(await audienceOk(run, f.opA, none)).toBe(false);
      await setRole(run, "safety_officer");
      const some = await notify(run, f.opA, "ca_deadline", "ca-10:overdue");
      expect(await outbox(run, some)).toHaveLength(1);
      expect(await audienceOk(run, f.opA, some)).toBe(true);
    });
  });
  test("delivery is deny-by-default: an unknown key shape for a known kind is refused", async () => {
    await owner(async (run) => {
      await setRole(run, "company_admin");
      expect(await audienceOk(run, f.opA, await notify(run, f.opA, "org_decision", "dec:not-a-uuid"))).toBe(false);
      expect(await audienceOk(run, f.opA, await notify(run, f.opA, "org_role", "rm:not-a-uuid"))).toBe(false);
      expect(await audienceOk(run, f.opA, await notify(run, f.opA, "org_invitation", "invacc:not-a-uuid"))).toBe(false);
    });
  });
  test("join decisions, removals and suspensions: only the person they happened to", async () => {
    await owner(async (run) => {
      const m = (await run("select id from public.organization_members where user_id = $1", [f.opA]))[0].id as string;
      expect(await audienceOk(run, f.opA, await notify(run, f.opA, "org_decision", `dec:${m}`))).toBe(true);
      expect(await audienceOk(run, f.opA, await notify(run, f.opA, "org_role", `rm:${m}`))).toBe(true);
      expect(await audienceOk(run, f.opA, await notify(run, f.opA, "org_role", `sus:${m}:1700000000000`))).toBe(true);
      expect(await audienceOk(run, f.opB, await notify(run, f.opB, "org_role", `rm:${m}`))).toBe(false); // someone else's membership
      expect(await audienceOk(run, f.opB, await notify(run, f.opB, "org_decision", `dec:${m}`))).toBe(false);
    });
  });
  test("a site-assignment change (role:site:<event>) is delivered to an active member, not to a stranger", async () => {
    await owner(async (run) => {
      expect(await audienceOk(run, f.opA, await notify(run, f.opA, "org_role", `role:site:${UUID}`))).toBe(true);
      await run("update public.organization_members set status = 'revoked' where user_id = $1", [f.opA]);
      expect(await audienceOk(run, f.opA, await notify(run, f.opA, "org_role", `role:site:${UUID}2`))).toBe(false);
    });
  });
});

describe("the browser's derived notifications", () => {
  test("a worker's corrective-action and forged items are refused and nothing is stored", async () => {
    await withRole("postgres", null, async (run) => {
      await setRole(run, "worker");
      await run("set local role authenticated");
      await run(`select set_config('request.jwt.claims', '{"sub":"${f.opA}","role":"authenticated"}', true)`);
      const forged = { ...caItem("mnotice:x"), kind: "ministry_notice", title: "Ministry notice" };
      const r = (await run("select public.mg_notifications_sync($1::jsonb) as r", [JSON.stringify([caItem(), forged, { ...caItem("rep-1"), kind: "report_status" }])]))[0].r as any;
      expect(r).toMatchObject({ received: 3, inserted: 0, rejected: 3 });
      expect(await run("select 1 from public.notifications where user_id = $1 and kind in ('ca_deadline', 'ca_decision', 'report_status', 'ministry_notice')", [f.opA])).toHaveLength(0);
    });
  });
  test("a safety officer's deadline is stored; forged kinds are not; losing eligibility resolves the stored deadline", async () => {
    await withRole("postgres", null, async (run) => {
      await run("set local role authenticated");
      await run(`select set_config('request.jwt.claims', '{"sub":"${f.opA}","role":"authenticated"}', true)`);
      const forged = { ...caItem("mnotice:x"), kind: "ministry_notice" };
      const r = (await run("select public.mg_notifications_sync($1::jsonb) as r", [JSON.stringify([caItem(), forged])]))[0].r as any;
      expect(r).toMatchObject({ received: 2, inserted: 1, rejected: 1 });
      expect((await run("select kind from public.notifications where user_id = $1 and kind in ('ca_deadline', 'ministry_notice')", [f.opA])).map((x) => x.kind)).toEqual(["ca_deadline"]);
      await run("reset role");
      await setRole(run, "worker");
      await run("set local role authenticated");
      const r2 = (await run("select public.mg_notifications_sync('[]'::jsonb) as r"))[0].r as any;
      expect(r2.resolved).toBe(1);
      expect((await run("select resolved_at from public.notifications where user_id = $1 and kind = 'ca_deadline'", [f.opA]))[0].resolved_at).not.toBeNull();
    });
  });
  test("Ministry staff keep corrective-action and report-status items", async () => {
    await authed(f.national, async (run) => {
      const r = (await run("select public.mg_notifications_sync($1::jsonb) as r", [JSON.stringify([caItem(), { ...caItem("rep-1"), kind: "report_status" }])]))[0].r as any;
      expect(r).toMatchObject({ inserted: 2, rejected: 0 });
    });
  });
  test("a signed-in account can no longer insert notification rows directly", async () => {
    await authed(f.opA, async (run) => {
      const msg = await fails(run("insert into public.notifications (user_id, source_key, kind, severity, title, body, link_to, event_at) values ($1, 'x:1', 'ministry_notice', 'info', 'Fake', '', '/operate', now())", [f.opA]));
      expect(msg).toMatch(/permission denied|row-level security/i);
    });
  });
  test("reading and marking one's own notifications still works", async () => {
    await withRole("postgres", null, async (run) => {
      const id = await notify(run, f.opA, "ca_deadline", "ca-77:soon");
      await run("set local role authenticated");
      await run(`select set_config('request.jwt.claims', '{"sub":"${f.opA}","role":"authenticated"}', true)`);
      expect(await run("select id from public.notifications where id = $1", [id])).toHaveLength(1);
      await run("update public.notifications set read_at = now() where id = $1", [id]);
      expect((await run("select read_at from public.notifications where id = $1", [id]))[0].read_at).not.toBeNull();
    });
  });
});

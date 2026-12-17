/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed RPC results in assertions */
// General push notifications — database behaviour (migrations 0062-0064 + 0072 + 0074). Real Postgres (PGlite).
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, getFixture, withRole, type Runner } from "./helpers/pglite-db";

let f: Awaited<ReturnType<typeof getFixture>>;
beforeAll(async () => { f = await getFixture(); });
// The PGlite database is shared with other test files that replay migrations (and so reset grants). Re-apply the push
// migrations (all idempotent) so these tests always run against the intended definitions and privileges.
beforeEach(async () => {
  const db = await getDb();
  // 0082 re-adds a ten-category constraint; clear the later categories' rows first (0097, 0098, 0108 and 0113 reseed/re-add them below).
  await db.exec(`delete from public.general_push_outbox where category in ('inspection_decision', 'ministry_notice', 'help_ticket', 'export_ready'); delete from public.push_preferences where category in ('inspection_decision', 'ministry_notice', 'help_ticket', 'export_ready')`);
  for (const m of ["0062_push_subscription_lifecycle", "0063_general_push_notifications", "0064_push_endpoint_policy", "0072_general_push_gap_fixes", "0074_general_push_audience", "0082_assignment_notifications", "0097_inspection_decision_notifications", "0098_ministry_notices", "0108_help_ticket_notifications", "0113_export_in_app_delivery"]) {
    await db.exec(readFileSync(join(import.meta.dir, "..", "supabase", "migrations", `${m}.sql`), "utf8"));
  }
});

const EP = (n: number) => `https://fcm.googleapis.com/fcm/send/test-${n}`;
const claimsOf = (uid: string) => `select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true)`;
async function asAuthed(run: Runner, uid: string) { await run("reset role"); await run("set local role authenticated"); await run(claimsOf(uid)); }
async function asService(run: Runner) { await run("reset role"); await run("set local role service_role"); await run("select set_config('request.jwt.claims','{\"role\":\"service_role\"}', true)"); }
async function asGuest(run: Runner, uid: string) { await run("reset role"); await run("set local role authenticated"); await run(`select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated","is_anonymous":true}', true)`); }
async function asOwner(run: Runner) { await run("reset role"); await run("select set_config('request.jwt.claims','', true)"); }
async function fails(p: Promise<unknown>): Promise<string> { try { await p; } catch (e) { return String((e as Error).message); } return ""; }

let seq = 0;
async function firstOrg(run: Runner): Promise<string> {
  await asOwner(run);
  return (await run("select id from public.organizations order by id limit 1"))[0].id as string;
}
async function invitation(run: Runner): Promise<string> {
  const org = await firstOrg(run);
  seq++;
  return (await run(
    "insert into public.organization_invitations (organization_id, email, org_role, expires_at) values ($1, $2, 'worker', now() + interval '7 days') returning id",
    [org, `invitee${seq}@example.test`],
  ))[0].id as string;
}
async function notify(run: Runner, user: string, kind = "org_invitation", key?: string) {
  seq++;
  await asOwner(run);
  // a real invitation by default: delivery re-checks that it is still pending (0074)
  const k = key ?? (kind === "org_invitation" ? `inv:${await invitation(run)}` : `inv:${seq}`);
  const rows = await run(
    `insert into public.notifications (user_id, source_key, kind, severity, title, body, link_to, event_at)
     values ($1, $2, $3, 'info', 'Test', '', '/operate', now()) returning id`,
    [user, k, kind],
  );
  return rows[0].id as string;
}
async function outboxFor(run: Runner, notification: string) {
  await asOwner(run);
  return run("select * from public.general_push_outbox where notification_id = $1", [notification]);
}
async function subscribe(run: Runner, uid: string, n: number) {
  await asAuthed(run, uid);
  await run("select public.mg_register_push_subscription($1,'p256','auth','UA')", [EP(n)]);
}
async function enable(run: Runner, uid: string, prefs: Record<string, boolean> = { company_invitation: true }) {
  await asAuthed(run, uid);
  await run("select public.mg_push_prefs_set($1::jsonb)", [JSON.stringify(prefs)]);
}

describe("categories and preferences", () => {
  test("exactly the fourteen approved categories exist; sensitive ones are not categories", async () => {
    await withRole("postgres", null, async (run) => {
      const c = (await run("select public.mg_push_categories() as c"))[0].c as string[];
      expect([...c].sort()).toEqual(["ca_deadline", "ca_decision", "company_invitation", "company_join_request", "company_status", "export_ready", "help_ticket", "inspection_assignment", "inspection_decision", "join_decision", "membership_decision", "ministry_notice", "role_change", "site_status"]);
      for (const bad of ["employee", "incident", "community", "voice", "report"]) expect(c.some((x) => x.includes(bad))).toBe(false);
    });
  });
  test("the inspection-assignment category can be switched on and off (0082)", async () => {
    await withRole("authenticated", { sub: f.opA, role: "authenticated" }, async (run) => {
      await run("select public.mg_push_prefs_set('{\"inspection_assignment\":true}'::jsonb)");
      let p = (await run("select public.mg_push_prefs_get() as p"))[0].p as Record<string, boolean>;
      expect(p.inspection_assignment).toBe(true);
      await run("select public.mg_push_prefs_set('{\"inspection_assignment\":false}'::jsonb)");
      p = (await run("select public.mg_push_prefs_get() as p"))[0].p as Record<string, boolean>;
      expect(p.inspection_assignment).toBe(false);
    });
  });
  test("default is off for every category; choices are stored per user and validated", async () => {
    await withRole("authenticated", { sub: f.opA, role: "authenticated" }, async (run) => {
      const before = (await run("select public.mg_push_prefs_get() as p"))[0].p as Record<string, boolean>;
      expect(Object.values(before).length).toBe(14);
      expect(Object.values(before).every((v) => v === false)).toBe(true);
      await run("select public.mg_push_prefs_set('{\"role_change\":true}'::jsonb)");
      const after = (await run("select public.mg_push_prefs_get() as p"))[0].p as Record<string, boolean>;
      expect(after.role_change).toBe(true);
      expect(after.company_status).toBe(false);
      expect(await fails(run("select public.mg_push_prefs_set('{\"employee_changes\":true}'::jsonb)"))).toContain("unknown notification category");
      expect(await fails(run("select public.mg_push_prefs_set('{\"role_change\":\"yes\"}'::jsonb)"))).toContain("true or false");
      expect(await fails(run("select public.mg_push_prefs_set('{}'::jsonb)"))).toContain("INVALID");
    });
  });
  test("preferences are private: another user sees their own (default) values", async () => {
    await withRole("authenticated", { sub: f.opA, role: "authenticated" }, async (run) => {
      await run("select public.mg_push_prefs_set('{\"role_change\":true}'::jsonb)");
      await asAuthed(run, f.opB);
      expect(((await run("select public.mg_push_prefs_get() as p"))[0].p as any).role_change).toBe(false);
    });
  });
  test("guests have no notification settings", async () => {
    await withRole("postgres", null, async (run) => {
      await asGuest(run, f.guest);
      expect(await fails(run("select public.mg_push_prefs_get()"))).toContain("FORBIDDEN");
    });
  });
});

describe("enqueue: opt-in, idempotent, never blocks the business action", () => {
  test("nothing is queued while the category is off; it is queued once it is on", async () => {
    await withRole("postgres", null, async (run) => {
      const n1 = await notify(run, f.opA);
      expect((await outboxFor(run, n1)).length).toBe(0);
      await enable(run, f.opA, { company_invitation: true });
      const n2 = await notify(run, f.opA);
      const rows = await outboxFor(run, n2);
      expect(rows.length).toBe(1);
      expect(rows[0]).toMatchObject({ category: "company_invitation", state: "queued", user_id: f.opA });
    });
  });
  test("enqueueing the same notification again never duplicates", async () => {
    await withRole("postgres", null, async (run) => {
      await enable(run, f.opA);
      const n = await notify(run, f.opA);
      await asOwner(run);
      await run("select public.mg_push_enqueue($1)", [n]);
      await run("select public.mg_push_enqueue($1)", [n]);
      expect((await outboxFor(run, n)).length).toBe(1);
    });
  });
  test("kinds map to categories; non-approved kinds (report_status) never queue", async () => {
    await withRole("postgres", null, async (run) => {
      await enable(run, f.opA, { company_join_request: true, join_decision: true, role_change: true, membership_decision: true, company_status: true, site_status: true, ca_deadline: true, ca_decision: true, company_invitation: true });
      const cases: [string, string, string | null][] = [
        ["org_request", "req:1", "company_join_request"], ["org_decision", "dec:1", "join_decision"], ["org_role", "role:1", "role_change"],
        ["org_role", "sus:1", "membership_decision"], ["org_role", "rein:1", "membership_decision"], ["org_role", "rm:1", "membership_decision"],
        ["org_status", "orgst:1", "company_status"], ["org_status", "sitest:1", "site_status"], ["ca_deadline", "cad:1", "ca_deadline"],
        ["ca_decision", "cadec:1", "ca_decision"], ["report_status", "rs:1", null],
      ];
      for (const [kind, key, cat] of cases) {
        const id = await notify(run, f.opA, kind, key);
        const rows = await outboxFor(run, id);
        expect(rows.length).toBe(cat ? 1 : 0);
        if (cat) expect(rows[0].category).toBe(cat);
      }
    });
  });
  test("a restricted account is never queued", async () => {
    await withRole("postgres", null, async (run) => {
      await enable(run, f.opA);
      await asOwner(run);
      await run("update public.profiles set restricted_at = now() where id = $1", [f.opA]);
      const n = await notify(run, f.opA);
      expect((await outboxFor(run, n)).length).toBe(0);
    });
  });
});

describe("subscription registration and lifecycle", () => {
  test("only https endpoints on known push services are accepted; guests are refused", async () => {
    await withRole("postgres", null, async (run) => {
      await asAuthed(run, f.opA);
      for (const bad of ["http://fcm.googleapis.com/x", "https://evil.example.com/x", "https://127.0.0.1/x", "https://fcm.googleapis.com.evil.com/x"]) {
        expect(await fails(run("select public.mg_register_push_subscription($1,'k','a')", [bad]))).toContain("INVALID");
      }
      await run("select public.mg_register_push_subscription($1,'k','a')", [EP(1)]);
      await asGuest(run, f.guest);
      expect(await fails(run("select public.mg_register_push_subscription($1,'k','a')", [EP(2)]))).toContain("FORBIDDEN");
    });
  });
  test("restricting an account revokes its subscriptions and blocks new ones", async () => {
    await withRole("postgres", null, async (run) => {
      await subscribe(run, f.opA, 10);
      await asOwner(run);
      await run("update public.profiles set restricted_at = now() where id = $1", [f.opA]);
      const live = await run("select count(*)::int as c from public.push_subscriptions where user_id = $1 and revoked_at is null", [f.opA]);
      expect(live[0].c).toBe(0);
      await asAuthed(run, f.opA);
      expect(await fails(run("select public.mg_register_push_subscription($1,'k','a')", [EP(11)]))).toContain("restricted");
    });
  });
  test("deleting an account scrubs the subscription secrets", async () => {
    await withRole("postgres", null, async (run) => {
      await subscribe(run, f.opA, 12);
      await asOwner(run);
      await run("update public.profiles set deleted_at = now() where id = $1", [f.opA]);
      const left = await run("select endpoint, p256dh, auth from public.push_subscriptions where user_id = $1", [f.opA]);
      for (const r of left) { expect(String(r.endpoint)).toContain("deleted.invalid"); expect(r.p256dh).toBe("deleted"); expect(r.auth).toBe("deleted"); }
    });
  });
  test("explicit unregistering revokes only the caller's own subscription", async () => {
    await withRole("postgres", null, async (run) => {
      await subscribe(run, f.opA, 13);
      await asAuthed(run, f.opB);
      await run("select public.mg_unregister_push_subscription($1)", [EP(13)]);
      await asOwner(run);
      expect((await run("select revoked_at from public.push_subscriptions where endpoint = $1", [EP(13)]))[0].revoked_at).toBeNull();
      await asAuthed(run, f.opA);
      await run("select public.mg_unregister_push_subscription($1)", [EP(13)]);
      await asOwner(run);
      expect((await run("select revoked_at from public.push_subscriptions where endpoint = $1", [EP(13)]))[0].revoked_at).not.toBeNull();
    });
  });
});

describe("delivery: claim, record, eligibility, expiry (0063) and shared-device safety (0072)", () => {
  async function queued(run: Runner, user = f.opA, n = 20) {
    await subscribe(run, user, n);
    await enable(run, user);
    return notify(run, user);
  }
  test("claim returns one delivery per live subscription with a lease; accepted completes the message", async () => {
    await withRole("postgres", null, async (run) => {
      const nid = await queued(run);
      await asService(run);
      const c = await run("select * from public.mg_push_claim(100)");
      expect(c.length).toBe(1);
      expect(c[0].category).toBe("company_invitation");
      expect(Object.keys(c[0]).sort()).toEqual(["auth", "category", "delivery_id", "endpoint", "lease_id", "p256dh"]);
      await run("select public.mg_push_record($1,'service_accepted','accepted 201',$2)", [c[0].delivery_id, c[0].lease_id]);
      expect((await outboxFor(run, nid))[0].state).toBe("completed");
      await asService(run);
      expect((await run("select * from public.mg_push_claim(100)")).length).toBe(0);
    });
  });
  test("a late or foreign lease cannot record an outcome", async () => {
    await withRole("postgres", null, async (run) => {
      const nid = await queued(run);
      await asService(run);
      const c = await run("select * from public.mg_push_claim(100)");
      await run("select public.mg_push_record($1,'service_accepted','x','00000000-0000-4000-8000-000000000000')", [c[0].delivery_id]);
      expect((await outboxFor(run, nid))[0].state).toBe("sending");
    });
  });
  test("HTTP 404/410 style expiry marks the subscription expired and it is never claimed again", async () => {
    await withRole("postgres", null, async (run) => {
      await queued(run);
      await asService(run);
      const c = await run("select * from public.mg_push_claim(100)");
      await run("select public.mg_push_record($1,'subscription_expired','gone 410',$2)", [c[0].delivery_id, c[0].lease_id]);
      await asOwner(run);
      expect((await run("select expired_at from public.push_subscriptions where endpoint = $1", [EP(20)]))[0].expired_at).not.toBeNull();
    });
  });
  test("retry returns the delivery to the queue and stops after five attempts", async () => {
    await withRole("postgres", null, async (run) => {
      const nid = await queued(run);
      for (let i = 1; i <= 5; i++) {
        await asService(run);
        const c = await run("select * from public.mg_push_claim(100)");
        expect(c.length).toBe(1);
        await run("select public.mg_push_record($1,'retry','503',$2)", [c[0].delivery_id, c[0].lease_id]);
      }
      await asService(run);
      expect((await run("select * from public.mg_push_claim(100)")).length).toBe(0);
      expect((await outboxFor(run, nid))[0].state).toBe("failed");
    });
  });
  test("eligibility is re-checked at delivery: preference switched off, restricted account, notification already read", async () => {
    await withRole("postgres", null, async (run) => {
      const a = await queued(run, f.opA, 21);
      await asAuthed(run, f.opA); await run("select public.mg_push_prefs_set('{\"company_invitation\":false}'::jsonb)");
      await asService(run);
      expect((await run("select * from public.mg_push_claim(100)")).length).toBe(0);
      expect((await outboxFor(run, a))[0]).toMatchObject({ state: "skipped", detail: "category switched off" });

      const b = await queued(run, f.opB, 22);
      await asOwner(run); await run("update public.notifications set read_at = now() where id = $1", [b]);
      await asService(run);
      expect((await run("select * from public.mg_push_claim(100)")).length).toBe(0);
      expect((await outboxFor(run, b))[0].detail).toBe("notification no longer pending");
    });
  });
  test("a restricted account's queued message is skipped, not sent", async () => {
    await withRole("postgres", null, async (run) => {
      const nid = await queued(run, f.opA, 23);
      await asOwner(run); await run("update public.profiles set restricted_at = now() where id = $1", [f.opA]);
      await asService(run);
      expect((await run("select * from public.mg_push_claim(100)")).length).toBe(0);
      expect((await outboxFor(run, nid))[0].state).toBe("skipped");
    });
  });
  test("stale messages (older than 6 hours) are closed out, never pushed late", async () => {
    await withRole("postgres", null, async (run) => {
      const nid = await queued(run, f.opA, 24);
      await asOwner(run); await run("update public.general_push_outbox set created_at = now() - interval '7 hours' where notification_id = $1", [nid]);
      await asService(run);
      expect((await run("select * from public.mg_push_claim(100)")).length).toBe(0);
      expect((await outboxFor(run, nid))[0].state).toBe("expired");
    });
  });
  test("0072: a message queued for A is never handed to a device that B has since registered", async () => {
    await withRole("postgres", null, async (run) => {
      const nid = await queued(run, f.opA, 25);
      await asService(run);
      // claim fans out deliveries but we simulate the window BEFORE sending: put the delivery back in the queue
      const c = await run("select * from public.mg_push_claim(100)");
      await run("select public.mg_push_record($1,'release','not sent',$2)", [c[0].delivery_id, c[0].lease_id]);
      // device changes hands (shared device): B signs in and registers the same endpoint
      await subscribe(run, f.opB, 25);
      await asService(run);
      const again = await run("select * from public.mg_push_claim(100)");
      expect(again.length).toBe(0);
      const d = await (async () => { await asOwner(run); return run("select d.state, d.detail from public.general_push_deliveries d join public.general_push_outbox o on o.id = d.outbox_id where o.notification_id = $1", [nid]); })();
      expect(d[0]).toMatchObject({ state: "failed", detail: "device changed owner" });
      expect((await outboxFor(run, nid))[0].state).toBe("failed");
    });
  });
  test("rate limit: at most five released messages per user and category per hour; the rest wait", async () => {
    await withRole("postgres", null, async (run) => {
      await subscribe(run, f.opA, 26); await enable(run, f.opA);
      for (let i = 0; i < 7; i++) await notify(run, f.opA);
      await asService(run);
      const c = await run("select * from public.mg_push_claim(100)");
      expect(c.length).toBe(5);
      await asOwner(run);
      expect((await run("select count(*)::int as c from public.general_push_outbox where rate_limited_at is not null"))[0].c).toBe(2);
    });
  });
});

describe("0074: audience re-checked at delivery", () => {
  const UUIDISH = "00000000-0000-4000-8000-0000000000aa";
  async function adminOf(run: Runner) {
    await asOwner(run);
    const org = await firstOrg(run);
    // one live membership per person: clear both test users, then make opA this company's active admin
    await run("update public.organization_members set status = 'revoked' where user_id in ($1, $2) and status in ('pending','active')", [f.opA, f.opB]);
    const r = await run("insert into public.organization_members (organization_id, user_id, org_role, status) values ($1, $2, 'company_admin', 'active') returning id, organization_id, user_id", [org, f.opA]);
    return r[0] as { id: string; organization_id: string; user_id: string };
  }
  async function ok(run: Runner, user: string, nid: string) {
    await asOwner(run);
    return (await run("select public.mg_push_audience_ok($1, $2) as ok", [user, nid]))[0].ok as boolean;
  }
  test("company status: only a current active company admin of that company", async () => {
    await withRole("postgres", null, async (run) => {
      const a = await adminOf(run);
      const mine = await notify(run, a.user_id, "org_status", `orgst:${a.organization_id}:suspended:1`);
      expect(await ok(run, a.user_id, mine)).toBe(true);
      const other = await notify(run, f.opB, "org_status", `orgst:${a.organization_id}:suspended:2`);
      expect(await ok(run, f.opB, other)).toBe(false); // not an admin of that company
      await asOwner(run);
      await run("update public.organization_members set status = 'revoked' where id = $1", [a.id]);
      expect(await ok(run, a.user_id, mine)).toBe(false); // demoted/removed since it was queued
    });
  });
  test("join request: still pending and recipient still its company's admin", async () => {
    await withRole("postgres", null, async (run) => {
      const a = await adminOf(run);
      await asOwner(run);
      const req = (await run("insert into public.organization_members (organization_id, user_id, org_role, status) values ($1, $2, 'worker', 'pending') returning id", [a.organization_id, f.opB]))[0].id as string;
      // the real trigger already wrote the admin's notification for this request
      const n = (await run("select id from public.notifications where user_id = $1 and source_key = $2", [a.user_id, `req:${req}`]))[0].id as string;
      expect(await ok(run, a.user_id, n)).toBe(true);
      await asOwner(run);
      await run("update public.organization_members set status = 'revoked' where id = $1", [req]);
      expect(await ok(run, a.user_id, n)).toBe(false); // already decided
    });
  });
  test("invitation: only while pending and unexpired", async () => {
    await withRole("postgres", null, async (run) => {
      const inv = await invitation(run);
      const n = await notify(run, f.opA, "org_invitation", `inv:${inv}`);
      expect(await ok(run, f.opA, n)).toBe(true);
      await asOwner(run);
      await run("update public.organization_invitations set status = 'revoked' where id = $1", [inv]);
      expect(await ok(run, f.opA, n)).toBe(false);
    });
  });
  test("role change: the membership must still be the recipient's and active", async () => {
    await withRole("postgres", null, async (run) => {
      const a = await adminOf(run);
      const n = await notify(run, a.user_id, "org_role", `role:${a.id}:site_manager`);
      expect(await ok(run, a.user_id, n)).toBe(true);
      const wrong = await notify(run, f.opB, "org_role", `role:${a.id}:site_manager`);
      expect(await ok(run, f.opB, wrong)).toBe(false); // someone else's membership
    });
  });
  test("malformed keys fail closed for keyed kinds; unkeyed kinds are unaffected", async () => {
    await withRole("postgres", null, async (run) => {
      for (const [kind, key] of [["org_status", "orgst:not-a-uuid:x"], ["org_request", "req:123"], ["org_role", "role:xyz:worker"], ["org_invitation", "inv:7"], ["org_status", `sitest:${UUIDISH}:active:1`]] as const) {
        const n = await notify(run, f.opA, kind, key);
        expect(await ok(run, f.opA, n)).toBe(false);
      }
      for (const [kind, key] of [["org_decision", "dec:1"], ["ca_deadline", "cad:1"], ["ca_decision", "cadec:1"], ["org_role", "rm:1"]] as const) {
        const n = await notify(run, f.opA, kind, key);
        expect(await ok(run, f.opA, n)).toBe(true);
      }
    });
  });
  test("end to end: a queued company-status push is skipped once the recipient lost the admin role", async () => {
    await withRole("postgres", null, async (run) => {
      const a = await adminOf(run);
      await subscribe(run, a.user_id, 40);
      await enable(run, a.user_id, { company_status: true });
      const nid = await notify(run, a.user_id, "org_status", `orgst:${a.organization_id}:suspended:9`);
      expect((await outboxFor(run, nid)).length).toBe(1);
      await asOwner(run);
      await run("update public.organization_members set org_role = 'worker' where id = $1", [a.id]);
      await asService(run);
      expect((await run("select * from public.mg_push_claim(100)")).length).toBe(0);
      expect((await outboxFor(run, nid))[0]).toMatchObject({ state: "skipped", detail: "audience changed" });
    });
  });
  test("end to end: while still an admin the same push is delivered", async () => {
    await withRole("postgres", null, async (run) => {
      const a = await adminOf(run);
      await subscribe(run, a.user_id, 41);
      await enable(run, a.user_id, { company_status: true });
      await notify(run, a.user_id, "org_status", `orgst:${a.organization_id}:approved:9`);
      await asService(run);
      expect((await run("select * from public.mg_push_claim(100)")).length).toBe(1);
    });
  });
});

describe("privileges and monitoring", () => {
  test("clients cannot read the push tables or call the worker functions; the worker can", async () => {
    await withRole("postgres", null, async (run) => {
      await asAuthed(run, f.opA);
      for (const t of ["push_preferences", "general_push_outbox", "general_push_deliveries", "push_subscriptions"]) {
        expect(await fails(run(`select * from public.${t}`))).toContain("permission denied");
      }
      for (const q of ["select * from public.mg_push_claim(1)", "select public.mg_push_enqueue('00000000-0000-4000-8000-000000000000')", "select public.mg_push_queue_stats()", "select public.mg_push_prune(30)"]) {
        expect(await fails(run(q))).toContain("permission denied");
      }
      await asService(run);
      const stats = (await run("select public.mg_push_queue_stats() as s"))[0].s as any;
      expect(Object.keys(stats)).toEqual(expect.arrayContaining(["outbox", "deliveries", "oldest_pending_seconds", "failed_last_24h"]));
    });
  });
  test("anonymous (signed-out) callers cannot reach anything", async () => {
    await withRole("anon", null, async (run) => {
      for (const q of ["select public.mg_push_prefs_get()", "select public.mg_push_prefs_set('{\"role_change\":true}'::jsonb)", "select public.mg_register_push_subscription('https://fcm.googleapis.com/x','k','a')"]) {
        expect(await fails(run(q))).toContain("permission denied");
      }
    });
  });
});

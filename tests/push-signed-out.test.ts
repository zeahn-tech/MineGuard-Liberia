/* eslint-disable @typescript-eslint/no-explicit-any -- loosely typed RPC results in assertions */
// Migration 0090 — a signed-out person stays reachable (content-free) instead of silently losing every push.
// Real Postgres (PGlite). Covers: sign-out matrix, trust ownership, takeover, privileges, emergency payload, dashboard.
import { beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, getFixture, withRole, type Runner } from "./helpers/pglite-db";

let f: Awaited<ReturnType<typeof getFixture>>;
beforeAll(async () => { f = await getFixture(); });
// Other suites replay older migrations (resetting function bodies and grants): re-apply the idempotent push chain so these
// tests always observe the intended end state.
beforeEach(async () => {
  const db = await getDb();
  for (const m of ["0040_emergency_alerts", "0041_emergency_authority_corrections", "0062_push_subscription_lifecycle", "0064_push_endpoint_policy", "0073_emergency_claim_owner", "0090_push_signed_out_reachability"]) {
    await db.exec(readFileSync(join(import.meta.dir, "..", "supabase", "migrations", `${m}.sql`), "utf8"));
  }
});

const EP = (n: number) => `https://fcm.googleapis.com/fcm/send/signedout-${n}`;
const claimsOf = (uid: string) => `select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true)`;
async function asAuthed(run: Runner, uid: string) { await run("reset role"); await run("set local role authenticated"); await run(claimsOf(uid)); }
async function asAnon(run: Runner) { await run("reset role"); await run("set local role anon"); await run("select set_config('request.jwt.claims','', true)"); }
async function asGuest(run: Runner, uid: string) { await run("reset role"); await run("set local role authenticated"); await run(`select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated","is_anonymous":true}', true)`); }
async function asOwner(run: Runner) { await run("reset role"); await run("select set_config('request.jwt.claims','', true)"); }
async function fails(p: Promise<unknown>): Promise<string> { try { await p; } catch (e) { return String((e as Error).message); } return ""; }

async function register(run: Runner, uid: string, n: number) {
  await asAuthed(run, uid);
  await run("select public.mg_register_push_subscription($1,'p256','auth','UA')", [EP(n)]);
}
async function rowOf(run: Runner, n: number) {
  await asOwner(run);
  return (await run("select user_id, device_trust, signed_out_at, revoked_at, expired_at from public.push_subscriptions where endpoint = $1", [EP(n)]))[0];
}
async function signOut(run: Runner, uid: string, n: number, reason: string) {
  await asAuthed(run, uid);
  return (await run("select public.mg_push_sign_out($1, $2) as r", [EP(n), reason]))[0].r as string;
}
async function setTrust(run: Runner, uid: string, n: number, trust: string) {
  await asAuthed(run, uid);
  await run("select public.mg_set_push_device_trust($1, $2)", [EP(n), trust]);
}

describe("device trust and the sign-out outcome", () => {
  test("a new registration is a shared device, signed in", async () => {
    await withRole("postgres", null, async (run) => {
      await register(run, f.opA, 1);
      expect(await rowOf(run, 1)).toMatchObject({ user_id: f.opA, device_trust: "shared", signed_out_at: null, revoked_at: null });
    });
  });

  test("deliberate sign-out on a SHARED device revokes it (privacy preserved, as before)", async () => {
    await withRole("postgres", null, async (run) => {
      await register(run, f.opA, 2);
      expect(await signOut(run, f.opA, 2, "deliberate")).toBe("revoked");
      const r = await rowOf(run, 2);
      expect(r.revoked_at).not.toBeNull();
      expect(r.signed_out_at).toBeNull();
    });
  });

  test("deliberate sign-out on a PERSONAL device keeps it, marked signed out", async () => {
    await withRole("postgres", null, async (run) => {
      await register(run, f.opA, 3);
      await setTrust(run, f.opA, 3, "personal");
      expect(await signOut(run, f.opA, 3, "deliberate")).toBe("kept");
      const r = await rowOf(run, 3);
      expect(r.revoked_at).toBeNull();
      expect(r.signed_out_at).not.toBeNull();
    });
  });

  test("the idle timeout keeps ANY device (it is the same person returning), marked signed out", async () => {
    await withRole("postgres", null, async (run) => {
      await register(run, f.opA, 4);
      expect(await signOut(run, f.opA, 4, "idle")).toBe("kept");
      const r = await rowOf(run, 4);
      expect(r.revoked_at).toBeNull();
      expect(r.signed_out_at).not.toBeNull();
    });
  });

  test("signing out twice keeps the first signed-out time; an unknown or foreign endpoint is 'none' and untouched", async () => {
    await withRole("postgres", null, async (run) => {
      await register(run, f.opA, 5);
      await signOut(run, f.opA, 5, "idle");
      const first = (await rowOf(run, 5)).signed_out_at;
      await signOut(run, f.opA, 5, "idle");
      expect((await rowOf(run, 5)).signed_out_at).toEqual(first);
      // another person cannot sign out (or revoke) this device
      expect(await signOut(run, f.opB, 5, "deliberate")).toBe("none");
      expect((await rowOf(run, 5)).revoked_at).toBeNull();
      expect(await signOut(run, f.opA, 999, "deliberate")).toBe("none");
    });
  });

  test("signing back in clears the signed-out state and keeps the person's trust choice", async () => {
    await withRole("postgres", null, async (run) => {
      await register(run, f.opA, 6);
      await setTrust(run, f.opA, 6, "personal");
      await signOut(run, f.opA, 6, "deliberate");
      await register(run, f.opA, 6);
      expect(await rowOf(run, 6)).toMatchObject({ device_trust: "personal", signed_out_at: null, revoked_at: null });
    });
  });

  test("a different account taking over the device never inherits the previous person's trust or signed-out state", async () => {
    await withRole("postgres", null, async (run) => {
      await register(run, f.opA, 7);
      await setTrust(run, f.opA, 7, "personal");
      await signOut(run, f.opA, 7, "deliberate");
      await register(run, f.opB, 7);
      expect(await rowOf(run, 7)).toMatchObject({ user_id: f.opB, device_trust: "shared", signed_out_at: null, revoked_at: null });
    });
  });

  test("a revoked device that registers again starts from the safe default for a new owner but returns to service", async () => {
    await withRole("postgres", null, async (run) => {
      await register(run, f.opA, 8);
      await signOut(run, f.opA, 8, "deliberate"); // shared -> revoked
      await register(run, f.opA, 8);
      expect(await rowOf(run, 8)).toMatchObject({ revoked_at: null, signed_out_at: null });
    });
  });
});

describe("controls, validation and privileges", () => {
  test("only the owner can set or read the trust of a device; values are validated", async () => {
    await withRole("postgres", null, async (run) => {
      await register(run, f.opA, 10);
      await asAuthed(run, f.opB);
      expect(await fails(run("select public.mg_set_push_device_trust($1,'personal')", [EP(10)]))).toContain("NOT_FOUND");
      expect((await run("select public.mg_push_device_status($1) as s", [EP(10)]))[0].s).toEqual({ registered: false, device_trust: "shared" });
      await asAuthed(run, f.opA);
      expect(await fails(run("select public.mg_set_push_device_trust($1,'family')", [EP(10)]))).toContain("INVALID");
      expect(await fails(run("select public.mg_set_push_device_trust($1,null)", [EP(10)]))).toContain("INVALID");
      await run("select public.mg_set_push_device_trust($1,'personal')", [EP(10)]);
      expect((await run("select public.mg_push_device_status($1) as s", [EP(10)]))[0].s).toEqual({ registered: true, device_trust: "personal" });
      await run("select public.mg_set_push_device_trust($1,'shared')", [EP(10)]);
      expect((await run("select public.mg_push_device_status($1) as s", [EP(10)]))[0].s).toEqual({ registered: true, device_trust: "shared" });
    });
  });

  test("an unknown sign-out reason is refused; unauthenticated and guest callers cannot use any of the new functions", async () => {
    await withRole("postgres", null, async (run) => {
      await register(run, f.opA, 11);
      await asAuthed(run, f.opA);
      expect(await fails(run("select public.mg_push_sign_out($1,'whatever')", [EP(11)]))).toContain("INVALID");
      expect(await fails(run("select public.mg_push_sign_out($1,null)", [EP(11)]))).toContain("INVALID");
      await run("reset role"); await run("set local role authenticated"); await run("select set_config('request.jwt.claims','', true)");
      expect(await fails(run("select public.mg_push_sign_out($1,'idle')", [EP(11)]))).toContain("UNAUTHENTICATED");
      expect(await fails(run("select public.mg_set_push_device_trust($1,'personal')", [EP(11)]))).toContain("UNAUTHENTICATED");
      await asGuest(run, f.guest);
      expect(await fails(run("select public.mg_set_push_device_trust($1,'personal')", [EP(11)]))).toContain("FORBIDDEN");
      expect((await run("select public.mg_push_sign_out($1,'idle') as r", [EP(11)]))[0].r).toBe("none");
    });
  });

  test("anonymous (signed-out) database callers have no access; the table stays closed to clients", async () => {
    await withRole("postgres", null, async (run) => {
      await asAnon(run);
      for (const sql of [
        "select public.mg_push_sign_out('https://fcm.googleapis.com/fcm/send/x','idle')",
        "select public.mg_set_push_device_trust('https://fcm.googleapis.com/fcm/send/x','personal')",
        "select public.mg_push_device_status('https://fcm.googleapis.com/fcm/send/x')",
      ]) expect(await fails(run(sql))).toMatch(/permission denied/);
      await asAuthed(run, f.opA);
      expect(await fails(run("select device_trust, signed_out_at from public.push_subscriptions"))).toMatch(/permission denied/);
      expect(await fails(run("update public.push_subscriptions set device_trust = 'personal'"))).toMatch(/permission denied/);
    });
  });

  test("a restricted account is still revoked outright, signed out or not (0062 is unchanged)", async () => {
    await withRole("postgres", null, async (run) => {
      await register(run, f.opA, 12);
      await signOut(run, f.opA, 12, "idle");
      await asOwner(run);
      await run("update public.profiles set restricted_at = now() where id = $1", [f.opA]);
      const r = await rowOf(run, 12);
      expect(r.revoked_at).not.toBeNull();
      await run("update public.profiles set restricted_at = null where id = $1", [f.opA]);
    });
  });
});

// ---- emergency payload and dashboard -------------------------------------------------------------------------------------
const XA = "aaaaaaaa-0000-4000-8000-0000000000a1";
const WK = "aaaaaaaa-0000-4000-8000-0000000000c1";
const as = (run: Runner, uid: string) => run(`select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true)`);
async function world<T>(fn: (run: Runner, c: { siteA: string }) => Promise<T>) {
  return withRole("postgres", null, async (run) => {
    await run(`insert into auth.users (id, email, raw_user_meta_data) values
      ('${XA}','so-xa@agrilib.test','{"name":"Xavier Admin"}'), ('${WK}','so-wk@agrilib.test','{"name":"Wale Worker"}')`);
    const orgA = (await run("select id from public.organizations where name = 'AgriLib Mining'"))[0].id as string;
    await run(`update public.sites set organization_id = '${orgA}' where id = '${f.siteA}'`);
    await run("set local role authenticated");
    const accept = async (uid: string, email: string, role: string | null) => {
      await as(run, role ? XA : f.admin);
      const id = role
        ? (await run(`select public.mg_create_org_invitation('${orgA}', '${email}', '${role}') as id`))[0].id
        : (await run(`select public.mg_create_company_admin_invitation('${orgA}', '${email}') as id`))[0].id;
      await as(run, uid);
      await run(`select public.mg_accept_invitation('${id}')`);
    };
    await accept(XA, "so-xa@agrilib.test", null);
    await accept(WK, "so-wk@agrilib.test", "worker");
    await as(run, XA);
    const m = (await run(`select id from public.organization_members where user_id = '${WK}'`))[0].id;
    await run(`select public.mg_assign_member_site('${m}', '${f.siteA}', 'test fixture reason')`);
    return fn(run, { siteA: f.siteA });
  });
}
const activateAlert = async (run: Runner, site: string) => {
  await as(run, XA);
  const id = (await run("select public.mg_emergency_create($1,'Pit wall instability','critical','Move to the assembly point.',$2,'all','North pit','Gate 2','SOP-7') as id", [site, crypto.randomUUID()]))[0].id as string;
  const r = (await run("select public.mg_emergency_activate($1,'ACTIVATE',1) as r", [id]))[0].r;
  return { id, r };
};
const claim = async (run: Runner, id: string) => {
  await run("reset role"); await run("set local role service_role");
  const rows = await run("select * from public.mg_emergency_claim_push($1)", [id]);
  await run("reset role"); await run("set local role authenticated");
  return rows;
};

describe("emergency alerts reach a signed-out device, without details", () => {
  const EPW = "https://fcm.googleapis.com/fcm/send/worker-device";
  const reg = async (run: Runner, ep = EPW) => { await as(run, WK); await run("select public.mg_register_push_subscription($1,'k1','a1','UA')", [ep]); };

  test("signed in: the alert title is sent; signed out (idle): the SAME alert is sent with an empty title", async () => {
    await world(async (run, c) => {
      await reg(run);
      await as(run, WK);
      expect((await run("select public.mg_push_sign_out($1,'idle') as r", [EPW]))[0].r).toBe("kept");
      const { id, r } = await activateAlert(run, c.siteA);
      expect(r.push_queued).toBe(1); // the signed-out device is still a delivery target
      const rows = await claim(run, id);
      expect(rows).toHaveLength(1);
      expect(rows[0].title).toBe("");
      expect(rows[0].severity).toBe("critical");
      expect(rows[0].endpoint).toBe(EPW);
    });
  });

  test("a signed-in device still receives the real title", async () => {
    await world(async (run, c) => {
      await reg(run);
      const { id } = await activateAlert(run, c.siteA);
      const rows = await claim(run, id);
      expect(rows).toHaveLength(1);
      expect(rows[0].title).toBe("Pit wall instability");
    });
  });

  test("a shared device that signed out deliberately (revoked) receives nothing, as before", async () => {
    await world(async (run, c) => {
      await reg(run);
      await as(run, WK);
      expect((await run("select public.mg_push_sign_out($1,'deliberate') as r", [EPW]))[0].r).toBe("revoked");
      const { id, r } = await activateAlert(run, c.siteA);
      expect(r.push_queued).toBe(0);
      expect(await claim(run, id)).toHaveLength(0);
    });
  });

  test("a person who signs in again before dispatch gets the full alert (state is read at send time)", async () => {
    await world(async (run, c) => {
      await reg(run);
      await as(run, WK);
      await run("select public.mg_push_sign_out($1,'idle')", [EPW]);
      const { id } = await activateAlert(run, c.siteA);
      await reg(run); // signs back in
      const rows = await claim(run, id);
      expect(rows[0].title).toBe("Pit wall instability");
    });
  });

  test("the dashboard tells commanders who is reachable only while signed out, and does not count them as unreachable", async () => {
    await world(async (run, c) => {
      await reg(run);
      await as(run, WK);
      await run("select public.mg_push_sign_out($1,'idle')", [EPW]);
      const { id } = await activateAlert(run, c.siteA);
      await as(run, XA);
      const d = (await run("select public.mg_emergency_dashboard($1) as r", [id]))[0].r;
      const person = d.people.find((p: any) => p.user_id === WK);
      expect(person).toMatchObject({ has_push_subscription: true, push_signed_out: true });
      expect(d.counts.push_signed_out).toBe(1);
      expect(d.counts.no_push_subscription).toBe(d.counts.audience - 1);
      expect(d.limits.join(" ")).toMatch(/signed out on their device still receive a generic alert/);
      expect(JSON.stringify(d)).not.toMatch(/worker-device|"k1"|"a1"/); // no push secrets
    });
  });

  test("with one signed-in device and one signed-out device the person counts as signed in", async () => {
    await world(async (run, c) => {
      await reg(run, EPW);
      await reg(run, "https://fcm.googleapis.com/fcm/send/second-device");
      await as(run, WK);
      await run("select public.mg_push_sign_out($1,'idle')", [EPW]);
      const { id } = await activateAlert(run, c.siteA);
      await as(run, XA);
      const d = (await run("select public.mg_emergency_dashboard($1) as r", [id]))[0].r;
      expect(d.people.find((p: any) => p.user_id === WK).push_signed_out).toBe(false);
      expect(d.counts.push_signed_out).toBe(0);
    });
  });
});

describe("the previous guarantees still hold", () => {
  test("a device that changed hands is never sent the previous person's alert (0073)", async () => {
    await world(async (run, c) => {
      const ep = "https://fcm.googleapis.com/fcm/send/handover";
      await as(run, WK); await run("select public.mg_register_push_subscription($1,'k1','a1')", [ep]);
      await run("select public.mg_push_sign_out($1,'idle')", [ep]);
      const { id } = await activateAlert(run, c.siteA);
      await run("reset role"); await run("set local role authenticated");
      await as(run, f.opB);
      await run("select public.mg_register_push_subscription($1,'k2','a2')", [ep]);
      expect(await claim(run, id)).toHaveLength(0);
    });
  });
});

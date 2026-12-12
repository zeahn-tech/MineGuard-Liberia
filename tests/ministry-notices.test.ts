// ---------------------------------------------------------------------------
// MINISTRY NOTICES (migration 0095) — one notice to every company administrator.
//   - only a Ministry administrator can preview, send and read the history
//   - the audience is exactly: active administrators of approved companies (optionally only companies with a site in
//     the chosen counties); nobody else, ever
//   - all-or-nothing, retry-safe, rate-limited, immutable, closed to direct table access
//   - each recipient reads only their own copy; the Ministry sees counts, never who read it
//   - it feeds the existing opt-in push pipeline as the eleventh category
// Real data layer + real migrations (PGlite wire bridge).
// ---------------------------------------------------------------------------

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { api } from "../src/lib/backend";
import { __testSetSupabaseClient, __testSetAuthUserId } from "../src/lib/supabase";
import { adminExec, adminSql, createEdgeClient, edgeIdentity, EDGE_IDS as f, getEdgeDb } from "./helpers/backend-edge";

let swapped = false;
beforeAll(async () => {
  await getEdgeDb();
  if (!swapped) {
    __testSetSupabaseClient(createEdgeClient());
    swapped = true;
  }
  // the fixture's company users are safety officers; make them the administrators of their companies
  await adminSql(`update public.organization_members set org_role = 'company_admin' where user_id in ('${f.opA}', '${f.opB}')`);
});

afterAll(async () => {
  // leave the shared fixture exactly as found (the notice rows themselves are permanent records by design)
  await adminSql(`delete from public.general_push_outbox where category = 'ministry_notice'`);
  await adminSql(`delete from public.push_preferences where category = 'ministry_notice'`);
  await adminSql(`delete from public.notifications where kind = 'ministry_notice'`);
  await adminSql(`update public.organization_members set org_role = 'safety_officer' where user_id in ('${f.opA}', '${f.opB}')`);
  await adminSql(`update public.organizations set status = 'approved'`);
  await adminSql(`update public.profiles set restricted_at = null, deleted_at = null where id in ('${f.opA}', '${f.opB}')`);
});

function as(uid: string | null) {
  __testSetAuthUserId(uid);
  edgeIdentity.set(uid);
}
const rid = () => crypto.randomUUID();
/** Move every sent notice out of the one-hour window so a test starts with a full allowance. The immutability trigger is
 *  bypassed only for this test-only date shift (replica mode skips ordinary triggers); content is never touched. */
async function freshAllowance() {
  await adminExec(`set session_replication_role = replica;
    update public.ministry_notices set sent_at = sent_at - interval '2 hours' where sent_at > now() - interval '1 hour';
    reset session_replication_role;`);
}
const send = (over: Partial<Parameters<typeof api.notices.send>[0]> = {}) =>
  api.notices.send({
    requestId: rid(),
    title: "Quarterly safety returns",
    body: "Please submit your quarterly safety returns by the end of the month.",
    severity: "info",
    ...over,
  });
const inboxOf = (uid: string, noticeId?: string) =>
  adminSql(
    `select * from public.notifications where user_id = '${uid}' and kind = 'ministry_notice'${noticeId ? ` and source_key = 'mnotice:${noticeId}'` : ""}`,
  );
function first<T>(q: { subscribe: (cb: (v: T) => void) => () => void }): Promise<T | undefined> {
  return new Promise((resolve) => {
    const unsub = q.subscribe((v) => {
      unsub();
      resolve(v);
    });
  });
}

describe("who may send", () => {
  test("only the Ministry administrator can preview, send or read the history", async () => {
    for (const uid of [f.national, f.county, f.opA, f.opB, f.guest]) {
      as(uid);
      await expect(api.notices.preview()).rejects.toThrow(/FORBIDDEN/);
      await expect(send()).rejects.toThrow(/FORBIDDEN/);
      await expect(first(api.notices.history())).resolves.toBeUndefined();
    }
    as(null);
    await expect(send()).rejects.toThrow();
    expect(await adminSql(`select count(*)::int as n from public.ministry_notices`)).toEqual([{ n: 0 }]);
  });

  test("a restricted Ministry account cannot send", async () => {
    await adminSql(`update public.profiles set restricted_at = now() where id = '${f.admin}'`);
    try {
      as(f.admin);
      await expect(send()).rejects.toThrow(/FORBIDDEN/);
    } finally {
      await adminSql(`update public.profiles set restricted_at = null where id = '${f.admin}'`);
    }
  });

  test("the table itself is closed to every signed-in client, even the administrator", async () => {
    as(f.admin);
    const c = createEdgeClient();
    const r = await c.from("ministry_notices").select("*");
    expect(r.error).not.toBeNull();
    const w = await c.from("ministry_notices").insert({ title: "x", body: "y" });
    expect(w.error).not.toBeNull();
  });
});

describe("sending to every company administrator", () => {
  test("preview counts the audience before anything is sent", async () => {
    as(f.admin);
    expect(await api.notices.preview()).toEqual({ companies: 2, recipients: 2 });
    expect(await api.notices.preview(["Bomi"])).toEqual({ companies: 1, recipients: 1 });
    expect(await api.notices.preview(["Lofa"])).toEqual({ companies: 0, recipients: 0 });
    expect(await adminSql(`select count(*)::int as n from public.ministry_notices`)).toEqual([{ n: 0 }]);
  });

  test("every company administrator gets their own copy; nobody else gets anything", async () => {
    as(f.admin);
    const r = await send({ severity: "warning", title: "Licence renewals", body: "Renewals close on 31 January." });
    expect(r).toMatchObject({ companies: 2, recipients: 2, duplicate: false });

    for (const uid of [f.opA, f.opB]) {
      const rows = await inboxOf(uid, r.id);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        kind: "ministry_notice",
        severity: "warning",
        title: "Licence renewals",
        body: "Renewals close on 31 January.",
        link_to: "/operate/notices",
        read_at: null,
      });
    }
    for (const uid of [f.admin, f.national, f.county, f.guest]) expect(await inboxOf(uid, r.id)).toHaveLength(0);

    const rec = (await adminSql(`select * from public.ministry_notices where id = '${r.id}'`))[0];
    expect(rec).toMatchObject({ sent_by: f.admin, company_count: 2, recipient_count: 2, severity: "warning", audience_counties: null });
  });

  test("each administrator sees the notice in their own inbox and in the bell, and only their own", async () => {
    as(f.admin);
    const r = await send({ title: "Bell check", body: "This appears in the notification bell." });
    as(f.opA);
    const received = (await first(api.notices.received()))!;
    const mine = received.find((n) => n.noticeId === r.id)!;
    expect(mine).toMatchObject({ title: "Bell check", severity: "info", read: false });
    const bell = (await first(api.records.listNotifications()))!;
    expect(bell.some((n) => n.kind === "ministry_notice" && n.title === "Bell check" && n.linkTo === "/operate/notices")).toBe(true);

    // one person cannot read another's copy through the table
    const others = await createEdgeClient().from("notifications").select("user_id").eq("user_id", f.opB);
    expect((others.data ?? []).length).toBe(0);
  });

  test("a retry with the same request id delivers nothing twice", async () => {
    as(f.admin);
    const requestId = rid();
    const a = await send({ requestId, title: "Once only", body: "This must be delivered exactly once." });
    const b = await send({ requestId, title: "Once only", body: "This must be delivered exactly once." });
    expect(b).toMatchObject({ id: a.id, duplicate: true, companies: 2, recipients: 2 });
    expect(await inboxOf(f.opA, a.id)).toHaveLength(1);
    expect(await adminSql(`select count(*)::int as n from public.ministry_notices where request_id = '${requestId}'`)).toEqual([{ n: 1 }]);
  });

  test("the Ministry sees counts and delivery, never who read it", async () => {
    as(f.admin);
    const r = await send({ title: "Read counts", body: "Reading this is counted, not named." });
    as(f.opA);
    const mine = (await first(api.notices.received()))!.find((n) => n.noticeId === r.id)!;
    await api.records.markNotificationRead(mine.notificationId);

    as(f.admin);
    const h = (await first(api.notices.history()))!.find((n) => n.id === r.id)!;
    expect(h).toMatchObject({ companyCount: 2, recipientCount: 2, readCount: 1, severity: "info", sentByName: "Alice Admin" });
    expect(Object.keys(h)).not.toContain("readBy");
  });

  test("dismissing a notice from the bell does not remove it from the notices page", async () => {
    as(f.admin);
    const r = await send({ title: "Dismiss me", body: "Dismissing hides it from the bell only." });
    as(f.opB);
    const mine = (await first(api.notices.received()))!.find((n) => n.noticeId === r.id)!;
    await api.records.dismissNotification(mine.notificationId);
    expect((await first(api.notices.received()))!.some((n) => n.noticeId === r.id)).toBe(true);
    expect((await first(api.records.listNotifications()))!.some((n) => n.notificationId === mine.notificationId)).toBe(false);
  });
});

describe("the audience is exactly right", () => {
  test("county targeting reaches only companies with a site in those counties", async () => {
    as(f.admin);
    const bomi = await send({ counties: ["Bomi"], title: "Bomi only", body: "For companies working in Bomi county." });
    expect(bomi).toMatchObject({ companies: 1, recipients: 1 });
    expect(await inboxOf(f.opA, bomi.id)).toHaveLength(1);
    expect(await inboxOf(f.opB, bomi.id)).toHaveLength(0);

    const both = await send({ counties: ["Grand Cape Mount", "Bomi", "Bomi"], title: "Two counties", body: "For companies in these two counties." });
    expect(both).toMatchObject({ companies: 2, recipients: 2 });
    expect((await adminSql(`select audience_counties from public.ministry_notices where id = '${both.id}'`))[0].audience_counties).toEqual(["Bomi", "Grand Cape Mount"]);
  });

  test("a county nobody works in sends nothing and records nothing", async () => {
    as(f.admin);
    const before = await adminSql(`select count(*)::int as n from public.ministry_notices`);
    await expect(send({ counties: ["Lofa"] })).rejects.toThrow(/NO_RECIPIENTS/);
    expect(await adminSql(`select count(*)::int as n from public.ministry_notices`)).toEqual(before);
  });

  test("an unknown county is refused", async () => {
    as(f.admin);
    await expect(send({ counties: ["Atlantis"] })).rejects.toThrow(/unknown county/);
    await expect(api.notices.preview(["Atlantis"])).rejects.toThrow(/unknown county/);
  });

  test("suspended companies, restricted accounts and ended memberships receive nothing", async () => {
    as(f.admin);
    try {
      await adminSql(`update public.organizations set status = 'suspended' where name = 'OreCo Liberia'`);
      expect(await api.notices.preview()).toEqual({ companies: 1, recipients: 1 });

      await adminSql(`update public.organizations set status = 'approved' where name = 'OreCo Liberia'`);
      await adminSql(`update public.profiles set restricted_at = now() where id = '${f.opB}'`);
      expect(await api.notices.preview()).toEqual({ companies: 1, recipients: 1 });
      await adminSql(`update public.profiles set restricted_at = null where id = '${f.opB}'`);

      await adminSql(`update public.organization_members set status = 'revoked' where user_id = '${f.opB}'`);
      expect(await api.notices.preview()).toEqual({ companies: 1, recipients: 1 });
      await adminSql(`update public.organization_members set status = 'active' where user_id = '${f.opB}'`);

      // a company staff member who is not an administrator is never a recipient
      await adminSql(`update public.organization_members set org_role = 'site_manager' where user_id = '${f.opB}'`);
      expect(await api.notices.preview()).toEqual({ companies: 1, recipients: 1 });
    } finally {
      await adminSql(`update public.organizations set status = 'approved'`);
      await adminSql(`update public.profiles set restricted_at = null where id = '${f.opB}'`);
      await adminSql(`update public.organization_members set status = 'active', org_role = 'company_admin' where user_id = '${f.opB}'`);
    }
    expect(await api.notices.preview()).toEqual({ companies: 2, recipients: 2 });
  });
});

describe("validation, limits and records", () => {
  test("bad input is refused and nothing is recorded", async () => {
    as(f.admin);
    const before = await adminSql(`select count(*)::int as n from public.ministry_notices`);
    await expect(send({ title: "ab" })).rejects.toThrow(/title/);
    await expect(send({ body: "too short" })).rejects.toThrow(/message/);
    await expect(send({ title: "x".repeat(151) })).rejects.toThrow(/title/);
    await expect(send({ body: "y".repeat(1001) })).rejects.toThrow(/message/);
    await expect(send({ severity: "critical" as never })).rejects.toThrow(/urgency/);
    await expect(send({ title: "   ", body: "          " })).rejects.toThrow(/INVALID_INPUT/);
    await expect(send({ requestId: null as never })).rejects.toThrow();
    expect(await adminSql(`select count(*)::int as n from public.ministry_notices`)).toEqual(before);
  });

  test("the title and message are stored trimmed", async () => {
    as(f.admin);
    const r = await send({ title: "  Padded title  ", body: "   Padded message with spaces around it.   " });
    const row = (await adminSql(`select title, body from public.ministry_notices where id = '${r.id}'`))[0];
    expect(row).toEqual({ title: "Padded title", body: "Padded message with spaces around it." });
  });

  test("a sent notice can never be edited or deleted, even by the database owner", async () => {
    as(f.admin);
    const r = await send({ title: "Permanent", body: "A sent notice is a permanent record." });
    await expect(adminSql(`update public.ministry_notices set title = 'changed' where id = '${r.id}'`)).rejects.toThrow(/IMMUTABLE/);
    await expect(adminSql(`delete from public.ministry_notices where id = '${r.id}'`)).rejects.toThrow(/IMMUTABLE/);
  });

  test("sending is audited", async () => {
    as(f.admin);
    const r = await send({ title: "Audited", body: "Every notice leaves an audit entry." });
    const rows = await adminSql(`select action, actor_id from public.audit_log where entity_id = '${r.id}'`);
    expect(rows).toEqual([{ action: "ministry_notices.insert", actor_id: f.admin }]);
  });
});

describe("push (eleventh category)", () => {
  beforeAll(freshAllowance);
  async function enablePush(uid: string, n: number) {
    await adminSql(
      `insert into public.push_preferences (user_id, category, enabled) values ('${uid}', 'ministry_notice', true)
       on conflict (user_id, category) do update set enabled = true`,
    );
    await adminSql(
      `insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
       values ('${uid}', 'https://fcm.googleapis.com/fcm/send/notice-${n}', 'p256', 'auth')
       on conflict (endpoint) do nothing`,
    );
  }
  const outboxFor = (notificationId: string) =>
    adminSql(`select * from public.general_push_outbox where notification_id = '${notificationId}'`);

  test("push is queued only for administrators who opted in", async () => {
    await adminSql(`delete from public.push_preferences where category = 'ministry_notice'`);
    await enablePush(f.opA, 1);
    as(f.admin);
    const r = await send({ title: "Push check", body: "Only opted-in administrators get a push." });
    const a = (await inboxOf(f.opA, r.id))[0].id as string;
    const b = (await inboxOf(f.opB, r.id))[0].id as string;
    const boxA = await outboxFor(a);
    expect(boxA).toHaveLength(1);
    expect(boxA[0]).toMatchObject({ category: "ministry_notice", state: "queued" });
    expect(await outboxFor(b)).toHaveLength(0); // default OFF
  });

  test("the audience is re-checked at delivery: a demoted or removed administrator gets no push", async () => {
    as(f.admin);
    const r = await send({ title: "Audience check", body: "Delivery re-checks who may receive this." });
    const n = (await inboxOf(f.opA, r.id))[0].id as string;
    const ok = () => adminSql(`select public.mg_push_audience_ok('${f.opA}', '${n}') as ok`).then((x) => x[0].ok);
    expect(await ok()).toBe(true);
    await adminSql(`update public.organization_members set org_role = 'site_manager' where user_id = '${f.opA}'`);
    expect(await ok()).toBe(false);
    await adminSql(`update public.organization_members set org_role = 'company_admin' where user_id = '${f.opA}'`);
    expect(await ok()).toBe(true);
    await adminSql(`update public.organizations set status = 'suspended' where name = 'AgriLib Mining'`);
    expect(await ok()).toBe(false);
    await adminSql(`update public.organizations set status = 'approved' where name = 'AgriLib Mining'`);
    // somebody else's notification is never the recipient's
    expect(await adminSql(`select public.mg_push_audience_ok('${f.opB}', '${n}') as ok`).then((x) => x[0].ok)).toBe(false);
  });

  test("a company administrator can switch the category on and off", async () => {
    as(f.opB);
    const c = createEdgeClient();
    const on = await c.rpc("mg_push_prefs_set", { p_prefs: { ministry_notice: true } });
    expect(on.error).toBeNull();
    const off = await c.rpc("mg_push_prefs_set", { p_prefs: { ministry_notice: false } });
    expect(off.error).toBeNull();
    const bad = await c.rpc("mg_push_prefs_set", { p_prefs: { ministry_notices: true } });
    expect(bad.error).not.toBeNull();
  });
});

// LAST: it uses up the sender's hourly allowance.
describe("rate limit", () => {
  beforeAll(freshAllowance);
  test("one sender can send at most ten notices an hour", async () => {
    as(f.admin);
    const used = (await adminSql(`select count(*)::int as n from public.ministry_notices where sent_by = '${f.admin}' and sent_at > now() - interval '1 hour'`))[0].n as number;
    expect(used).toBe(0);
    for (let i = used; i < 10; i++) await send({ title: `Allowance ${i}`, body: "Using up the hourly allowance." });
    await expect(send({ title: "One too many", body: "This one must be refused." })).rejects.toThrow(/RATE_LIMITED/);
    expect((await adminSql(`select count(*)::int as n from public.ministry_notices where sent_by = '${f.admin}' and sent_at > now() - interval '1 hour'`))[0].n).toBe(10);
    // another hour later the allowance is back
    await freshAllowance();
    await expect(send({ title: "After the hour", body: "Allowed again once the hour has passed." })).resolves.toMatchObject({ duplicate: false });
  });
});

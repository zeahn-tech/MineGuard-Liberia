// ---------------------------------------------------------------------------
// MINISTRY NOTICES (migration 0098) — one notice to every company administrator.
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
let orgA = "";
let orgB = "";
let original: { user_id: string; org_role: string }[] = [];
let originalStatus: { id: string; status: string }[] = [];
beforeAll(async () => {
  await getEdgeDb();
  if (!swapped) {
    __testSetSupabaseClient(createEdgeClient());
    swapped = true;
  }
  // Other test files share this database, so nothing below may assume it holds only these two companies: the fixture
  // companies are addressed by id, and every expected audience is computed independently (audienceOracle).
  original = await adminSql(`select user_id, org_role from public.organization_members where user_id in ('${f.opA}', '${f.opB}')`) as typeof original;
  orgA = (await adminSql(`select organization_id from public.organization_members where user_id = '${f.opA}'`))[0].organization_id as string;
  orgB = (await adminSql(`select organization_id from public.organization_members where user_id = '${f.opB}'`))[0].organization_id as string;
  originalStatus = await adminSql(`select id, status from public.organizations where id in ('${orgA}', '${orgB}')`) as typeof originalStatus;
  // the fixture's company users are safety officers; make them the administrators of their companies
  await adminSql(`update public.organization_members set org_role = 'company_admin' where user_id in ('${f.opA}', '${f.opB}')`);
});

afterAll(async () => {
  // leave the shared fixture exactly as found (the notice rows themselves are permanent records by design)
  await adminSql(`delete from public.general_push_outbox where category = 'ministry_notice'`);
  await adminSql(`delete from public.push_preferences where category = 'ministry_notice'`);
  await adminSql(`delete from public.notifications where kind = 'ministry_notice'`);
  for (const o of original) await adminSql(`update public.organization_members set org_role = '${o.org_role}', status = 'active' where user_id = '${o.user_id}'`);
  for (const o of originalStatus) await adminSql(`update public.organizations set status = '${o.status}' where id = '${o.id}'`);
  await adminSql(`update public.profiles set restricted_at = null, deleted_at = null where id in ('${f.opA}', '${f.opB}')`);
});

function as(uid: string | null) {
  __testSetAuthUserId(uid);
  edgeIdentity.set(uid);
}
const rid = () => crypto.randomUUID();
/** Who SHOULD receive a notice, worked out independently of the function under test. */
async function audienceOracle(counties: string[] | null = null) {
  const list = counties ? counties.map((c) => `'${c.replace(/'/g, "''")}'`).join(", ") : "";
  const r = (await adminSql(
    `select count(distinct m.organization_id)::int as companies, count(*)::int as recipients
       from public.organization_members m
       join public.organizations o on o.id = m.organization_id and o.status = 'approved'
       join public.profiles p on p.id = m.user_id and p.deleted_at is null and p.restricted_at is null
      where m.org_role = 'company_admin' and m.status = 'active'
        ${counties ? `and exists (select 1 from public.sites s where s.organization_id = m.organization_id and s.county in (${list}))` : ""}`,
  ))[0];
  return { companies: r.companies as number, recipients: r.recipients as number };
}
/** A county in which no approved company has an administrator with a site. */
async function emptyCounty() {
  for (const row of await adminSql(`select county from public.county_codes order by county`)) {
    const c = row.county as string;
    if ((await audienceOracle([c])).recipients === 0) return c;
  }
  throw new Error("every county has a recipient in this database");
}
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
    const all = await audienceOracle();
    expect(all.recipients).toBeGreaterThanOrEqual(2); // at least the two fixture administrators
    expect(await api.notices.preview()).toEqual(all);
    expect(await api.notices.preview(["Bomi"])).toEqual(await audienceOracle(["Bomi"]));
    const none = await emptyCounty();
    expect(await api.notices.preview([none])).toEqual({ companies: 0, recipients: 0 });
    expect(await adminSql(`select count(*)::int as n from public.ministry_notices`)).toEqual([{ n: 0 }]);
  });

  test("every company administrator gets their own copy; nobody else gets anything", async () => {
    as(f.admin);
    const expected = await audienceOracle();
    const r = await send({ severity: "warning", title: "Licence renewals", body: "Renewals close on 31 January." });
    expect(r).toMatchObject({ ...expected, duplicate: false });
    expect((await adminSql(`select count(*)::int as n from public.notifications where source_key = 'mnotice:${r.id}'`))[0].n).toBe(expected.recipients);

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
    expect(rec).toMatchObject({ sent_by: f.admin, company_count: expected.companies, recipient_count: expected.recipients, severity: "warning", audience_counties: null });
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
    const expected = await audienceOracle();
    const a = await send({ requestId, title: "Once only", body: "This must be delivered exactly once." });
    const b = await send({ requestId, title: "Once only", body: "This must be delivered exactly once." });
    expect(b).toMatchObject({ id: a.id, duplicate: true, ...expected });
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
    expect(h).toMatchObject({ ...(await audienceOracle().then((o) => ({ companyCount: o.companies, recipientCount: o.recipients }))), readCount: 1, severity: "info", sentByName: "Alice Admin" });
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
    const expectedBomi = await audienceOracle(["Bomi"]);
    const bomi = await send({ counties: ["Bomi"], title: "Bomi only", body: "For companies working in Bomi county." });
    expect(bomi).toMatchObject(expectedBomi);
    expect(await inboxOf(f.opA, bomi.id)).toHaveLength(1);
    expect(await inboxOf(f.opB, bomi.id)).toHaveLength(0);

    const expectedBoth = await audienceOracle(["Bomi", "Grand Cape Mount"]);
    const both = await send({ counties: ["Grand Cape Mount", "Bomi", "Bomi"], title: "Two counties", body: "For companies in these two counties." });
    expect(both).toMatchObject(expectedBoth);
    expect(await inboxOf(f.opA, both.id)).toHaveLength(1);
    expect(await inboxOf(f.opB, both.id)).toHaveLength(1);
    expect((await adminSql(`select audience_counties from public.ministry_notices where id = '${both.id}'`))[0].audience_counties).toEqual(["Bomi", "Grand Cape Mount"]);
  });

  test("a county nobody works in sends nothing and records nothing", async () => {
    as(f.admin);
    const before = await adminSql(`select count(*)::int as n from public.ministry_notices`);
    await expect(send({ counties: [await emptyCounty()] })).rejects.toThrow(/NO_RECIPIENTS/);
    expect(await adminSql(`select count(*)::int as n from public.ministry_notices`)).toEqual(before);
  });

  test("an unknown county is refused", async () => {
    as(f.admin);
    await expect(send({ counties: ["Atlantis"] })).rejects.toThrow(/unknown county/);
    await expect(api.notices.preview(["Atlantis"])).rejects.toThrow(/unknown county/);
  });

  test("suspended companies, restricted accounts and ended memberships receive nothing", async () => {
    as(f.admin);
    const base = await api.notices.preview();
    expect(base).toEqual(await audienceOracle());
    // OreCo's only administrator is opB: each change below removes exactly that one company and that one person
    const minusOne = { companies: base.companies - 1, recipients: base.recipients - 1 };
    try {
      await adminSql(`update public.organizations set status = 'suspended' where id = '${orgB}'`);
      expect(await api.notices.preview()).toEqual(minusOne);
      await adminSql(`update public.organizations set status = 'approved' where id = '${orgB}'`);
      expect(await api.notices.preview()).toEqual(base);

      await adminSql(`update public.profiles set restricted_at = now() where id = '${f.opB}'`);
      expect(await api.notices.preview()).toEqual(minusOne);
      await adminSql(`update public.profiles set restricted_at = null where id = '${f.opB}'`);

      await adminSql(`update public.organization_members set status = 'revoked' where user_id = '${f.opB}'`);
      expect(await api.notices.preview()).toEqual(minusOne);
      await adminSql(`update public.organization_members set status = 'active' where user_id = '${f.opB}'`);

      // a company staff member who is not an administrator is never a recipient
      await adminSql(`update public.organization_members set org_role = 'site_manager' where user_id = '${f.opB}'`);
      expect(await api.notices.preview()).toEqual(minusOne);
    } finally {
      await adminSql(`update public.organizations set status = '${originalStatus.find((o) => o.id === orgB)!.status}' where id = '${orgB}'`);
      await adminSql(`update public.profiles set restricted_at = null where id = '${f.opB}'`);
      await adminSql(`update public.organization_members set status = 'active', org_role = 'company_admin' where user_id = '${f.opB}'`);
    }
    expect(await api.notices.preview()).toEqual(base);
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
    await adminSql(`update public.organizations set status = 'suspended' where id = '${orgA}'`);
    expect(await ok()).toBe(false);
    await adminSql(`update public.organizations set status = '${originalStatus.find((o) => o.id === orgA)!.status}' where id = '${orgA}'`);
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

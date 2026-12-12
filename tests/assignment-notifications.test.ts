// ---------------------------------------------------------------------------
// ASSIGNMENT NOTIFICATIONS + ASSIGNEE ACCESS (migrations 0079/0081/0082)
//   - a new assignment writes an in-app notification for the assignee only
//   - it feeds the existing opt-in push pipeline as the tenth category
//   - push is content-free, dropped when the assignment is no longer open
//   - an assignee who cannot work at the site is refused (and not offered)
// Real data layer + real migrations (PGlite wire bridge).
// ---------------------------------------------------------------------------

import { beforeAll, describe, expect, test } from "bun:test";
import { api } from "../src/lib/backend";
import { generalPushPayload } from "../supabase/functions/_shared/push/general";
import { __testSetSupabaseClient, __testSetAuthUserId } from "../src/lib/supabase";
import { adminSql, createEdgeClient, edgeIdentity, EDGE_IDS as f, getEdgeDb } from "./helpers/backend-edge";

let swapped = false;
beforeAll(async () => {
  await getEdgeDb();
  if (!swapped) {
    __testSetSupabaseClient(createEdgeClient());
    swapped = true;
  }
});

function as(uid: string | null) {
  __testSetAuthUserId(uid);
  edgeIdentity.set(uid);
}
const DAY = 24 * 60 * 60 * 1000;
let seq = 0;

async function template(name = "Notify me") {
  as(f.admin);
  return api.inspections.saveTemplate({
    name: `${name} ${++seq}`,
    active: true,
    sections: [{ title: "S", questions: [{ label: "ok?", answerType: "boolean", required: true }] }],
  });
}
async function assign(by: string, to: string, tpl: string, siteId = f.siteA) {
  as(by);
  return api.inspections.createAssignment({ siteId, templateId: tpl, assigneeId: to, dueAt: Date.now() + DAY });
}
const notifFor = (id: string) =>
  adminSql(`select * from public.notifications where source_key = 'asg:${id}'`);
const outboxFor = (notificationId: string) =>
  adminSql(`select * from public.general_push_outbox where notification_id = '${notificationId}'`);

async function enablePush(uid: string, n: number) {
  await adminSql(
    `insert into public.push_preferences (user_id, category, enabled) values ('${uid}', 'inspection_assignment', true)
     on conflict (user_id, category) do update set enabled = true`,
  );
  await adminSql(
    `insert into public.push_subscriptions (user_id, endpoint, p256dh, auth)
     values ('${uid}', 'https://fcm.googleapis.com/fcm/send/asg-${n}', 'p256', 'auth')
     on conflict (endpoint) do nothing`,
  );
}

describe("in-app notification", () => {
  test("the assignee is notified with where and when; nobody else is", async () => {
    const tpl = await template();
    const id = await assign(f.national, f.county, tpl);
    const rows = await notifFor(id);
    expect(rows).toHaveLength(1);
    expect(rows[0].user_id).toBe(f.county);
    expect(rows[0].kind).toBe("inspection_assignment");
    expect(rows[0].link_to).toBe("/portal/inspections");
    expect(rows[0].title).toBe("New inspection assigned");
    expect(rows[0].body).toContain("Notify me"); // the template
    expect(rows[0].resolved_at).toBeNull();
  });

  test("assigning to yourself notifies nobody", async () => {
    const tpl = await template();
    const id = await assign(f.admin, f.admin, tpl);
    expect(await notifFor(id)).toHaveLength(0);
  });

  test("completing or cancelling resolves the notification", async () => {
    const tpl = await template();
    const cancelled = await assign(f.national, f.county, tpl);
    as(f.national);
    await api.inspections.cancelAssignment({ assignmentId: cancelled });
    expect((await notifFor(cancelled))[0].resolved_at).not.toBeNull();

    const done = await assign(f.national, f.county, tpl);
    as(f.county);
    const insp = await api.inspections.createDraft({ siteId: f.siteA, templateId: tpl, assignmentId: done });
    await api.inspections.updateDraft({ inspectionId: insp, answers: { "0:0": true } });
    await api.inspections.submit({ inspectionId: insp });
    expect((await notifFor(done))[0].resolved_at).not.toBeNull();
  });
});

describe("push (tenth category)", () => {
  test("nothing is queued unless the assignee opted in; opting in queues exactly one message", async () => {
    const tpl = await template();
    await adminSql(`delete from public.push_preferences where user_id = '${f.county}' and category = 'inspection_assignment'`);
    const a = await assign(f.national, f.county, tpl);
    const n1 = (await notifFor(a))[0].id as string;
    expect(await outboxFor(n1)).toHaveLength(0); // default OFF

    await enablePush(f.county, 1);
    const b = await assign(f.national, f.county, tpl);
    const n2 = (await notifFor(b))[0].id as string;
    const box = await outboxFor(n2);
    expect(box).toHaveLength(1);
    expect(box[0].category).toBe("inspection_assignment");
    expect(box[0].state).toBe("queued");
  });

  test("the payload is content-free", () => {
    expect(JSON.parse(generalPushPayload("inspection_assignment")!)).toEqual({
      v: 1,
      t: "gn",
      c: "inspection_assignment",
    });
  });

  test("a push for an assignment that was cancelled is never sent", async () => {
    const tpl = await template();
    await adminSql(`delete from public.general_push_outbox`); // earlier tests left valid queued messages
    await enablePush(f.county, 2);
    const a = await assign(f.national, f.county, tpl);
    const n = (await notifFor(a))[0].id as string;
    as(f.national);
    await api.inspections.cancelAssignment({ assignmentId: a });
    const claimed = await adminSql(`select * from public.mg_push_claim(100)`);
    expect(claimed.filter((r) => r.category === "inspection_assignment")).toHaveLength(0);
    const box = await outboxFor(n);
    expect(box[0].state).toBe("skipped");
  });

  test("audience re-check: even if the notification were still pending, a closed assignment fails it", async () => {
    const tpl = await template();
    const a = await assign(f.national, f.county, tpl);
    const n = (await notifFor(a))[0].id as string;
    expect((await adminSql(`select public.mg_push_audience_ok('${f.county}', '${n}') as ok`))[0].ok).toBe(true);
    as(f.national);
    await api.inspections.cancelAssignment({ assignmentId: a });
    await adminSql(`update public.notifications set resolved_at = null where id = '${n}'`);
    expect((await adminSql(`select public.mg_push_audience_ok('${f.county}', '${n}') as ok`))[0].ok).toBe(false);
    // and it is the assignee's, not anyone else's
    expect((await adminSql(`select public.mg_push_audience_ok('${f.admin}', '${n}') as ok`))[0].ok).toBe(false);
  });
});

describe("assignee must be able to work at the site", () => {
  test("the database refuses an assignee whose area does not cover the site", async () => {
    const tpl = await template();
    // Dave is a county-scoped inspector for Bomi; site B is elsewhere.
    const site = await adminSql(`select county from public.sites where id = '${f.siteB}'`);
    const dave = await adminSql(`select county from public.profiles where id = '${f.county}'`);
    expect(site[0].county).not.toBe(dave[0].county);
    as(f.national);
    await expect(
      api.inspections.createAssignment({
        siteId: f.siteB,
        templateId: tpl,
        assigneeId: f.county,
        dueAt: Date.now() + DAY,
      }),
    ).rejects.toThrow(/ASSIGNEE_NO_ACCESS/);
  });

  test("the assignable-staff list is filtered by site: the county inspector appears for their own county only", async () => {
    const db = createEdgeClient();
    as(f.national);
    const forA = await db.rpc("mg_assignable_staff", { p_site: f.siteA });
    const forB = await db.rpc("mg_assignable_staff", { p_site: f.siteB });
    const idsA = ((forA.data ?? []) as { id: string }[]).map((r) => r.id);
    const idsB = ((forB.data ?? []) as { id: string }[]).map((r) => r.id);
    expect(idsA).toContain(f.county);
    expect(idsB).not.toContain(f.county);
    expect(idsB).toContain(f.admin); // administrators work everywhere
    expect(idsB).toContain(f.national); // national scope covers every site
  });

  test("restricted accounts are never offered", async () => {
    await adminSql(`update public.profiles set restricted_at = now() where id = '${f.county}'`);
    try {
      const db = createEdgeClient();
      as(f.national);
      const r = await db.rpc("mg_assignable_staff", { p_site: f.siteA });
      const ids = ((r.data ?? []) as { id: string }[]).map((x) => x.id);
      expect(ids).not.toContain(f.county);
    } finally {
      await adminSql(`update public.profiles set restricted_at = null where id = '${f.county}'`);
    }
  });
});

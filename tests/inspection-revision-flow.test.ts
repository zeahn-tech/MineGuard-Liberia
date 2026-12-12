// ---------------------------------------------------------------------------
// REJECTION IS NOT A DEAD END (migrations 0095, 0096, 0097 + app)
//   - rejecting needs a reason (app and database)
//   - rejecting opens a revision assignment for the inspector, tells them in the
//     app and by push, and starts no second "new assignment" notification
//   - the revision starts from the earlier answers (not photos/signatures), is
//     linked to the rejected inspection and numbered; the rejected one is untouched
//   - a rejected record is closed to new evidence
//   - a wrong file is withdrawn with a reason, never deleted
// Real data layer + real migrations (PGlite wire bridge).
// ---------------------------------------------------------------------------

import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { api } from "../src/lib/backend";
import { describeError } from "../src/lib/error-messages";
import { mayAttachToInspection, mayWithdrawEvidence } from "../src/lib/evidence-governance";
import { __testSetAuthUserId, __testSetSupabaseClient } from "../src/lib/supabase";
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

async function expectError(fn: () => Promise<unknown>, token: string) {
  try {
    await fn();
  } catch (e) {
    expect(e instanceof Error ? e.message : String(e)).toContain(token);
    return;
  }
  throw new Error(`expected error containing "${token}", but the call succeeded`);
}

async function publish(name: string, withPhoto = false) {
  as(f.admin);
  const questions = [{ label: "ok?", answerType: "boolean" as const, required: true }];
  if (withPhoto) questions.push({ label: "photo", answerType: "photo" as never, required: false });
  return api.inspections.saveTemplate({ name, active: true, sections: [{ title: "S", questions }] });
}

/** supervisor assigns -> inspector drafts -> submits. Returns ids. */
async function submitted(tpl: string, answers: Record<string, unknown> = { "0:0": true }) {
  as(f.national);
  const assignmentId = await api.inspections.createAssignment({
    siteId: f.siteA, templateId: tpl, assigneeId: f.county, dueAt: Date.now() + DAY,
  });
  as(f.county);
  const id = await api.inspections.createDraft({ siteId: f.siteA, templateId: tpl, assignmentId });
  await api.inspections.updateDraft({ inspectionId: id, answers });
  await api.inspections.submit({ inspectionId: id });
  return { id, assignmentId };
}

/** Other suites share this database and may have removed the inspector's
 *  preference rows; a test that depends on the push setting states it. */
async function setDecisionPush(enabled: boolean) {
  await adminSql(
    `insert into public.push_preferences (user_id, category, enabled)
     values ('${f.county}', 'inspection_decision', ${enabled})
     on conflict (user_id, category) do update set enabled = excluded.enabled`,
  );
}

/** Read a live query once, the way a screen does. */
function readLive<T>(handle: unknown): Promise<T> {
  return new Promise<T>((resolve) => {
    const q = handle as { subscribe: (cb: (x: T) => void) => () => void };
    const un = q.subscribe((x) => {
      un();
      resolve(x);
    });
  });
}

async function reject(id: string, note = "Wrong site photographed; redo the water-quality check") {
  as(f.national);
  await api.inspections.review({ inspectionId: id, decision: "rejected", note });
}

describe("rejecting needs a reason", () => {
  test("data layer", async () => {
    const tpl = await publish("Reason needed");
    const { id } = await submitted(tpl);
    as(f.national);
    await expectError(() => api.inspections.review({ inspectionId: id, decision: "rejected" }), "REVIEW_NOTE_REQUIRED");
    await expectError(() => api.inspections.review({ inspectionId: id, decision: "rejected", note: "   " }), "REVIEW_NOTE_REQUIRED");
    await api.inspections.review({ inspectionId: id, decision: "approved" }); // approving needs no note
  });

  test("database: a direct update without a reason is refused", async () => {
    const tpl = await publish("Reason needed db");
    const { id } = await submitted(tpl);
    as(f.national);
    const r = await createEdgeClient()
      .from("inspections")
      .update({ status: "rejected", reviewed_at: new Date().toISOString(), reviewer_id: f.national })
      .eq("id", id);
    expect(JSON.stringify(r.error)).toContain("REVIEW_NOTE_REQUIRED");
  });
});

describe("a rejection opens a revision and tells the inspector", () => {
  test("the revision assignment, in-app notification and push message", async () => {
    await setDecisionPush(true);
    const tpl = await publish("Rejection opens revision");
    const { id } = await submitted(tpl);
    await reject(id);

    const asg = await adminSql(
      `select id, assignee_id, status, note, due_at > now() as future from public.inspection_assignments
        where revises_inspection_id = '${id}'`,
    );
    expect(asg).toHaveLength(1);
    expect(asg[0].assignee_id).toBe(f.county);
    expect(asg[0].status).toBe("open");
    expect(asg[0].future).toBe(true);
    expect(asg[0].note).toContain("Wrong site photographed");

    const n = await adminSql(
      `select kind, severity, title, body, link_to from public.notifications
        where user_id = '${f.county}' and source_key = 'insp:${id}:rejected'`,
    );
    expect(n).toHaveLength(1);
    expect(n[0].kind).toBe("inspection_decision");
    expect(n[0].severity).toBe("warning");
    expect(n[0].body).toContain("Wrong site photographed");
    expect(n[0].link_to).toBe(`/portal/inspections/${id}`);

    // the revision assignment is announced by the decision, not as a second "new assignment"
    const dup = await adminSql(
      `select 1 from public.notifications where user_id = '${f.county}' and source_key = 'asg:${asg[0].id}'`,
    );
    expect(dup).toHaveLength(0);

    // push: on by default for staff
    const push = await adminSql(
      `select category, state from public.general_push_outbox
        where user_id = '${f.county}' and category = 'inspection_decision'
          and notification_id = (select id from public.notifications where user_id = '${f.county}' and source_key = 'insp:${id}:rejected')`,
    );
    expect(push).toHaveLength(1);
    expect(push[0].state).toBe("queued");
  });

  test("approval notifies in-app and by push too", async () => {
    await setDecisionPush(true);
    const tpl = await publish("Approval notifies");
    const { id } = await submitted(tpl);
    as(f.national);
    await api.inspections.review({ inspectionId: id, decision: "approved" });
    const n = await adminSql(
      `select kind, severity, title from public.notifications where user_id = '${f.county}' and source_key = 'insp:${id}:approved'`,
    );
    expect(n).toHaveLength(1);
    expect(n[0].severity).toBe("info");
    expect(n[0].title).toBe("Inspection approved");
    const push = await adminSql(
      `select 1 from public.general_push_outbox where user_id = '${f.county}' and category = 'inspection_decision'
         and notification_id = (select id from public.notifications where user_id = '${f.county}' and source_key = 'insp:${id}:approved')`,
    );
    expect(push).toHaveLength(1);
  });

  test("an inspector who switched the category off gets the in-app notice but no push", async () => {
    const tpl = await publish("Opted out");
    await setDecisionPush(false);
    try {
      const { id } = await submitted(tpl);
      as(f.national);
      await api.inspections.review({ inspectionId: id, decision: "approved" });
      const inApp = await adminSql(`select 1 from public.notifications where user_id = '${f.county}' and source_key = 'insp:${id}:approved'`);
      expect(inApp).toHaveLength(1);
      const push = await adminSql(
        `select 1 from public.general_push_outbox where user_id = '${f.county}' and category = 'inspection_decision'
           and notification_id = (select id from public.notifications where user_id = '${f.county}' and source_key = 'insp:${id}:approved')`,
      );
      expect(push).toHaveLength(0);
    } finally {
      await setDecisionPush(true);
    }
  });

  test("push is on by default for staff (and only staff), and a person's own choice is never overwritten", async () => {
    // Staff: the row is (re)created when the account becomes / is touched as staff.
    await adminSql(`delete from public.push_preferences where user_id = '${f.county}' and category = 'inspection_decision'`);
    await adminSql(`update public.profiles set role = role where id = '${f.county}'`);
    const staff = await adminSql(
      `select enabled from public.push_preferences where user_id = '${f.county}' and category = 'inspection_decision'`,
    );
    expect(staff).toHaveLength(1);
    expect(staff[0].enabled).toBe(true);
    // Their own choice survives a later touch.
    await setDecisionPush(false);
    await adminSql(`update public.profiles set role = role where id = '${f.county}'`);
    const kept = await adminSql(
      `select enabled from public.push_preferences where user_id = '${f.county}' and category = 'inspection_decision'`,
    );
    expect(kept[0].enabled).toBe(false);
    await setDecisionPush(true);
    // A company operator is never seeded: every category stays opt-in for them.
    await adminSql(`delete from public.push_preferences where user_id = '${f.opA}' and category = 'inspection_decision'`);
    await adminSql(`update public.profiles set role = role where id = '${f.opA}'`);
    const operator = await adminSql(
      `select 1 from public.push_preferences where user_id = '${f.opA}' and category = 'inspection_decision'`,
    );
    expect(operator).toHaveLength(0);
  });
});

describe("the revision", () => {
  test("starts from the earlier answers, is linked and numbered, and the rejected record is untouched", async () => {
    const tpl = await publish("Revision lineage", true);
    const { id } = await submitted(tpl, { "0:0": true, "0:1": ["photo-marker-1"] });
    await reject(id, "Redo the photo");
    const asg = (await adminSql(`select id from public.inspection_assignments where revises_inspection_id = '${id}'`))[0].id as string;

    as(f.county);
    const seed = await api.inspections.revisionSeed({ assignmentId: asg });
    expect(seed?.previousId).toBe(id);
    expect(seed?.reason).toBe("Redo the photo");
    expect(seed?.answers).toEqual({ "0:0": true }); // the photo answer is not carried over

    const rev = await api.inspections.createDraft({ siteId: f.siteA, templateId: tpl, assignmentId: asg, templateVersion: seed?.templateVersion });
    const row = (await adminSql(`select revision_of, revision_number, assignment_id from public.inspections where id = '${rev}'`))[0];
    expect(row.revision_of).toBe(id);
    expect(row.revision_number).toBe(2);
    expect(row.assignment_id).toBe(asg);
    await api.inspections.updateDraft({ inspectionId: rev, answers: seed!.answers });
    await api.inspections.submit({ inspectionId: rev });

    as(f.national);
    await api.inspections.review({ inspectionId: rev, decision: "approved" });

    const original = (await adminSql(`select status, review_note from public.inspections where id = '${id}'`))[0];
    expect(original.status).toBe("rejected");
    expect(original.review_note).toBe("Redo the photo");

    // lineage, read the way the detail page reads it
    const ofRevision = await readLive(api.inspections.getRevisionContext({ inspectionId: rev }));
    expect(ofRevision.previous?._id).toBe(id);
    expect(ofRevision.previous?.reviewNote).toBe("Redo the photo");
    expect(ofRevision.previous?.revisionNumber).toBe(1);
    expect(ofRevision.next).toBeUndefined();
    const ofOriginal = await readLive(api.inspections.getRevisionContext({ inspectionId: id }));
    expect(ofOriginal.previous).toBeUndefined();
    expect(ofOriginal.next?._id).toBe(rev);
    expect(ofOriginal.next?.revisionNumber).toBe(2);
  });

  test("only the inspector of the rejected inspection gets a seed; a plain assignment has none", async () => {
    const tpl = await publish("Seed access");
    const { id, assignmentId } = await submitted(tpl);
    await reject(id);
    const asg = (await adminSql(`select id from public.inspection_assignments where revises_inspection_id = '${id}'`))[0].id as string;
    as(f.national);
    expect(await api.inspections.revisionSeed({ assignmentId: asg })).toBeNull();
    as(f.county);
    expect(await api.inspections.revisionSeed({ assignmentId })).toBeNull();
  });

  test("a revision assignment pointing at an inspection that was not rejected is refused", async () => {
    const tpl = await publish("Mismatch");
    const { id } = await submitted(tpl); // under_review, not rejected
    as(f.national);
    const asgId = await api.inspections.createAssignment({ siteId: f.siteA, templateId: tpl, assigneeId: f.county, dueAt: Date.now() + DAY });
    await adminSql(`update public.inspection_assignments set revises_inspection_id = '${id}' where id = '${asgId}'`);
    as(f.county);
    await expectError(() => api.inspections.createDraft({ siteId: f.siteA, templateId: tpl, assignmentId: asgId }), "REVISION_MISMATCH");
  });
});

describe("a rejected record is closed to new evidence", () => {
  const upload = (inspectionId: string, capturedAt?: number) =>
    api.evidence.upload({
      file: new Blob([new Uint8Array(8)]), fileName: "p.jpg", mimeType: "image/jpeg",
      parentType: "inspection", parentId: inspectionId, siteId: f.siteA, capturedAt,
    });

  test("owner and supervisor are refused; an administrator adds an addendum", async () => {
    const tpl = await publish("Closed rejected");
    const { id } = await submitted(tpl);
    await reject(id);
    as(f.county);
    await expectError(() => upload(id), "EVIDENCE_LOCKED");
    as(f.national);
    await expectError(() => upload(id), "EVIDENCE_LOCKED");
    as(f.admin);
    await upload(id);
  });

  test("rules (pure)", () => {
    const rej = { status: "rejected", inspectorId: "me", submittedAt: 1, reviewedAt: 2 };
    expect(mayAttachToInspection({ uid: "me", role: "inspector" }, rej).allowed).toBe(false);
    expect(mayAttachToInspection({ uid: "s", role: "supervisor" }, rej).allowed).toBe(false);
    expect(mayAttachToInspection({ uid: "a", role: "admin" }, rej)).toEqual({ allowed: true, addendum: true });
  });
});

describe("withdrawing a wrong file", () => {
  async function inspectionWithFile(status: "draft" | "under_review" | "approved", uploader: string) {
    const tpl = await publish(`Withdraw ${status}`);
    const r = await adminSql(
      `insert into public.inspections (site_id, template_id, inspector_id, status, submitted_at, reviewed_at)
       values ('${f.siteA}', '${tpl}', '${f.county}', '${status}',
               ${status === "draft" ? "null" : "now()"}, ${status === "approved" ? "now()" : "null"}) returning id`,
    );
    const inspectionId = r[0].id as string;
    const evId = "88888888-0000-4000-8000-" + String(Math.floor(Math.random() * 1e12)).padStart(12, "0");
    await adminSql(
      `insert into public.evidence (id, storage_path, parent_type, parent_id, site_id, kind, file_name, mime_type, size_bytes, uploaded_by_id)
       values ('${evId}', '${uploader}/${evId}__w.jpg', 'inspection', '${inspectionId}', '${f.siteA}', 'photo', 'w.jpg', 'image/jpeg', 8, '${uploader}')`,
    );
    return { inspectionId, evId };
  }

  test("a supervisor withdraws with a reason; the file is kept, never deleted", async () => {
    const { inspectionId, evId } = await inspectionWithFile("under_review", f.county);
    as(f.national);
    await expectError(() => api.evidence.withdraw({ evidenceId: evId, reason: "x" }), "REASON_REQUIRED");
    await api.evidence.withdraw({ evidenceId: evId, reason: "Wrong site photographed" });
    const row = (await adminSql(`select withdrawn_at, withdrawn_by_id, withdrawn_reason from public.evidence where id = '${evId}'`))[0];
    expect(row.withdrawn_at).not.toBeNull();
    expect(row.withdrawn_by_id).toBe(f.national);
    expect(row.withdrawn_reason).toBe("Wrong site photographed");
    expect((await adminSql(`select 1 from public.evidence where parent_id = '${inspectionId}'`))).toHaveLength(1);
    await expectError(() => api.evidence.withdraw({ evidenceId: evId, reason: "again" }), "ALREADY_WITHDRAWN");
  });

  test("who may withdraw, by stage", async () => {
    const draft = await inspectionWithFile("draft", f.county);
    const review = await inspectionWithFile("under_review", f.county);
    const done = await inspectionWithFile("approved", f.county);
    as(f.county); // the owner, their own file, only while a draft
    await expectError(() => api.evidence.withdraw({ evidenceId: review.evId, reason: "mine" }), "EVIDENCE_LOCKED");
    await api.evidence.withdraw({ evidenceId: draft.evId, reason: "taken by mistake" });
    as(f.national); // supervisor: not once the record is approved
    await expectError(() => api.evidence.withdraw({ evidenceId: done.evId, reason: "late" }), "EVIDENCE_LOCKED");
    as(f.admin); // administrator: any stage
    await api.evidence.withdraw({ evidenceId: done.evId, reason: "addendum: wrong file" });
    as(f.opA); // a company operator: never
    await expectError(() => api.evidence.withdraw({ evidenceId: review.evId, reason: "not allowed" }), "EVIDENCE_LOCKED");
  });

  test("a direct client update cannot withdraw (or un-withdraw) a file", async () => {
    const { evId } = await inspectionWithFile("under_review", f.county);
    as(f.admin);
    await createEdgeClient().from("evidence").update({ withdrawn_reason: "sneaky" }).eq("id", evId);
    const row = (await adminSql(`select withdrawn_reason from public.evidence where id = '${evId}'`))[0];
    expect(row.withdrawn_reason).toBeNull();
  });

  test("rules (pure)", () => {
    const review = { status: "under_review", inspectorId: "me" };
    const done = { status: "approved", inspectorId: "me" };
    expect(mayWithdrawEvidence({ uid: "s", role: "supervisor" }, review, {})).toBe(true);
    expect(mayWithdrawEvidence({ uid: "s", role: "supervisor" }, done, {})).toBe(false);
    expect(mayWithdrawEvidence({ uid: "a", role: "admin" }, done, {})).toBe(true);
    expect(mayWithdrawEvidence({ uid: "me", role: "inspector" }, { status: "draft", inspectorId: "me" }, { uploadedById: "me" })).toBe(true);
    expect(mayWithdrawEvidence({ uid: "me", role: "inspector" }, review, { uploadedById: "me" })).toBe(false);
    expect(mayWithdrawEvidence({ uid: "o", role: "operator" }, review, { uploadedById: "o" })).toBe(false);
  });
});

describe("messages and screens", () => {
  const ROOT = join(import.meta.dir, "..");
  const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

  test("the new rules have plain-language errors", () => {
    for (const t of ["REVIEW_NOTE_REQUIRED", "EVIDENCE_LOCKED", "FINDING_LOCKED", "REASON_REQUIRED", "ALREADY_WITHDRAWN", "REVISION_MISMATCH"]) {
      const d = describeError(new Error(t));
      expect(d.reference).toBe(t);
      expect(d.what.length).toBeGreaterThan(10);
      expect(d.what).not.toContain("_");
    }
  });

  test("the detail page: reject needs a reason, lineage, next step and withdraw", () => {
    const detail = read("src/pages/InspectionDetail.tsx");
    expect(detail).toContain("disabled={!reviewNote.trim()}");
    expect(detail).toContain("revisionCtx?.previous");
    expect(detail).toContain("Rejected — this record is closed");
    expect(detail).toContain("canWithdraw={(ev) => mayWithdrawEvidence(actor, inspection, ev)}");
  });

  test("Assigned to you: a revision is labelled and starts from the earlier answers", () => {
    const a = read("src/components/InspectionAssignments.tsx");
    expect(a).toContain("Revision of a rejected inspection");
    expect(a).toContain("api.inspections.revisionSeed");
    expect(a).toContain("answers: seed?.answers ?? {}");
  });

  test("the list shows the revision number, withdrawn files are hidden behind a toggle", () => {
    expect(read("src/pages/Inspections.tsx")).toContain("Revision {i.revisionNumber}");
    expect(read("src/components/EvidenceSection.tsx")).toContain("withdrawn file");
  });
});

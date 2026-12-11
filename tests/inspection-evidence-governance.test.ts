// ---------------------------------------------------------------------------
// AN INSPECTION IS A RECORD (migration 0091 + app)
//   - evidence that is part of the submission is always accepted from its
//     inspector, even though it uploads after the inspection is submitted
//   - later additions follow status and role: owner/supervisor/admin while a
//     draft; reviewers while under review; admin only (an addendum) once approved
//   - other inspectors and company operators cannot add to an inspection
//   - an inspector cannot record a finding on an approved inspection
//   - enforced in the data layer AND the database (a direct insert is refused)
// Real data layer + real migrations (PGlite wire bridge).
// ---------------------------------------------------------------------------

import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { api } from "../src/lib/backend";
import {
  capturedBeforeSubmission,
  mayAttachToInspection,
  mayRecordFinding,
  timingAgainstInspection,
} from "../src/lib/evidence-governance";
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

async function expectError(fn: () => Promise<unknown>, token: string) {
  try {
    await fn();
  } catch (e) {
    expect(e instanceof Error ? e.message : String(e)).toContain(token);
    return;
  }
  throw new Error(`expected error containing "${token}", but the call succeeded`);
}

const T0 = Date.parse("2026-12-01T10:00:00Z");
const SUBMITTED = T0 + 60_000;
const BEFORE = T0 + 30_000;
const AFTER = T0 + 120_000;

/** An inspection at siteA, owned by `inspector`, in the given state. */
async function inspectionIn(status: "draft" | "under_review" | "approved", inspector = f.county) {
  const submitted = status === "draft" ? "null" : `'${new Date(SUBMITTED).toISOString()}'`;
  const reviewed = status === "approved" ? `'${new Date(SUBMITTED + 60_000).toISOString()}'` : "null";
  const r = await adminSql(
    `insert into public.inspections (site_id, template_id, inspector_id, status, submitted_at, reviewed_at)
     values ('${f.siteA}', '${f.template}', '${inspector}', '${status}', ${submitted}, ${reviewed})
     returning id`,
  );
  return r[0].id as string;
}

const upload = (inspectionId: string, capturedAt?: number) =>
  api.evidence.upload({
    file: new Blob([new Uint8Array(8)]),
    fileName: "proof.jpg",
    mimeType: "image/jpeg",
    parentType: "inspection",
    parentId: inspectionId,
    siteId: f.siteA,
    capturedAt,
  });

describe("rules (pure)", () => {
  const insp = (status: string) => ({ status, inspectorId: "me", submittedAt: SUBMITTED, reviewedAt: SUBMITTED + 60_000 });
  const me = { uid: "me", role: "inspector" };

  test("submission files are accepted from the owner at any stage; additions are not", () => {
    expect(capturedBeforeSubmission(BEFORE, insp("under_review"))).toBe(true);
    expect(capturedBeforeSubmission(AFTER, insp("under_review"))).toBe(false);
    expect(capturedBeforeSubmission(undefined, insp("under_review"))).toBe(false);
    expect(mayAttachToInspection(me, insp("approved"), BEFORE).allowed).toBe(true);
    expect(mayAttachToInspection(me, insp("under_review")).allowed).toBe(false);
    expect(mayAttachToInspection(me, insp("draft")).allowed).toBe(true);
  });

  test("role matrix for a later addition", () => {
    const sup = { uid: "s", role: "supervisor" };
    const adm = { uid: "a", role: "admin" };
    expect(mayAttachToInspection(sup, insp("under_review")).allowed).toBe(true);
    expect(mayAttachToInspection(sup, insp("approved")).allowed).toBe(false);
    expect(mayAttachToInspection(adm, insp("approved"))).toEqual({ allowed: true, addendum: true });
    expect(mayAttachToInspection(adm, insp("under_review"))).toEqual({ allowed: true, addendum: false });
    expect(mayAttachToInspection({ uid: "x", role: "inspector" }, insp("draft")).allowed).toBe(false);
    expect(mayAttachToInspection({ uid: "o", role: "operator" }, insp("draft")).allowed).toBe(false);
  });

  test("findings: reviewers always, inspectors until approval", () => {
    expect(mayRecordFinding("supervisor", insp("approved"))).toBe(true);
    expect(mayRecordFinding("admin", insp("approved"))).toBe(true);
    expect(mayRecordFinding("inspector", insp("under_review"))).toBe(true);
    expect(mayRecordFinding("inspector", insp("approved"))).toBe(false);
    expect(mayRecordFinding("operator", insp("draft"))).toBe(false);
  });

  test("timing labels", () => {
    const a = insp("approved");
    expect(timingAgainstInspection(BEFORE, a)).toBeNull();
    expect(timingAgainstInspection(AFTER, insp("under_review"))).toBe("after_submission");
    expect(timingAgainstInspection(SUBMITTED + 120_000, a)).toBe("after_approval");
    expect(timingAgainstInspection(undefined, a)).toBeNull();
  });
});

describe("evidence on an inspection (data layer + database)", () => {
  test("owner, draft: a file can be attached", async () => {
    const id = await inspectionIn("draft");
    as(f.county);
    await upload(id);
  });

  test("owner, under review: the submission's own files upload; later additions are refused", async () => {
    const id = await inspectionIn("under_review");
    as(f.county);
    await upload(id, BEFORE);
    await expectError(() => upload(id), "EVIDENCE_LOCKED");
    await expectError(() => upload(id, AFTER), "EVIDENCE_LOCKED");
  });

  test("owner, approved: the submission's own files still upload; additions are refused", async () => {
    const id = await inspectionIn("approved");
    as(f.county);
    await upload(id, BEFORE);
    await expectError(() => upload(id, AFTER), "EVIDENCE_LOCKED");
  });

  test("supervisor adds while under review, not once approved; admin adds an addendum", async () => {
    const review = await inspectionIn("under_review");
    const done = await inspectionIn("approved");
    as(f.national);
    await upload(review);
    await expectError(() => upload(done), "EVIDENCE_LOCKED");
    as(f.admin);
    await upload(review);
    await upload(done);
  });

  test("another inspector and a company operator cannot add to someone else's inspection", async () => {
    const id = await inspectionIn("draft", f.admin);
    as(f.county);
    await expectError(() => upload(id), "EVIDENCE_LOCKED");
    as(f.opA);
    await expectError(() => upload(id), "EVIDENCE_LOCKED");
  });

  test("the database refuses a direct insert that skips the data layer", async () => {
    const id = await inspectionIn("under_review");
    as(f.county);
    const rowId = "99999999-0000-4000-8000-0000000000aa";
    const r = await createEdgeClient()
      .from("evidence")
      .insert({
        id: rowId,
        storage_path: `${f.county}/${rowId}__x.jpg`,
        parent_type: "inspection",
        parent_id: id,
        site_id: f.siteA,
        kind: "photo",
        file_name: "x.jpg",
        mime_type: "image/jpeg",
        size_bytes: 8,
        uploaded_by_id: f.county,
      });
    expect(JSON.stringify(r.error)).toContain("EVIDENCE_LOCKED");
  });

  test("other parents are unchanged: an operator still attaches to their own incident", async () => {
    as(f.opA);
    await api.evidence.upload({
      file: new Blob([new Uint8Array(8)]),
      fileName: "i.jpg",
      mimeType: "image/jpeg",
      parentType: "incident",
      parentId: f.incidentA,
      siteId: f.siteA,
    });
  });

  test("seed / maintenance SQL (no signed-in user) is not blocked", async () => {
    const id = await inspectionIn("approved");
    const rowId = "99999999-0000-4000-8000-0000000000bb";
    await adminSql(
      `insert into public.evidence (id, storage_path, parent_type, parent_id, site_id, kind, file_name, mime_type, size_bytes, uploaded_by_id)
       values ('${rowId}', '${f.admin}/${rowId}__s.jpg', 'inspection', '${id}', '${f.siteA}', 'photo', 's.jpg', 'image/jpeg', 8, '${f.admin}')`,
    );
  });
});

describe("findings on an inspection (data layer + database)", () => {
  test("an inspector cannot record a finding on an approved inspection; reviewers can", async () => {
    const id = await inspectionIn("approved");
    as(f.county);
    await expectError(
      () => api.inspections.addFinding({ inspectionId: id, title: "late", severity: "low" }),
      "FINDING_LOCKED",
    );
    as(f.national);
    await api.inspections.addFinding({ inspectionId: id, title: "by supervisor", severity: "low" });
    as(f.admin);
    await api.inspections.addFinding({ inspectionId: id, title: "by admin", severity: "low" });
  });

  test("an inspector can record a finding while it is under review", async () => {
    const id = await inspectionIn("under_review");
    as(f.county);
    await api.inspections.addFinding({ inspectionId: id, title: "ok", severity: "low" });
  });

  test("the database refuses a direct finding insert by an inspector on an approved inspection", async () => {
    const id = await inspectionIn("approved");
    as(f.county);
    const r = await createEdgeClient()
      .from("findings")
      .insert({
        inspection_id: id,
        site_id: f.siteA,
        title: "direct",
        severity: "low",
        status: "open",
        created_by_id: f.county,
      });
    expect(JSON.stringify(r.error)).toContain("FINDING_LOCKED");
  });
});

describe("inspection detail page contract", () => {
  const detail = readFileSync(join(import.meta.dir, "..", "src/pages/InspectionDetail.tsx"), "utf8");
  const section = readFileSync(join(import.meta.dir, "..", "src/components/EvidenceSection.tsx"), "utf8");

  test("the Attach button and its notices come from the governance rules", () => {
    expect(detail).toContain("mayAttachToInspection(actor, inspection)");
    expect(detail).toMatch(/<EvidenceSection[^>]*canAttach=\{attach\.allowed\}/s);
    expect(detail).toContain("lockedNotice={attachLockedNotice}");
    expect(section).toContain("const canUpload = canAttach ?? roleAllows;");
  });

  test("files and findings added after submission / approval are labelled", () => {
    expect(detail).toContain("timingAgainstInspection(ev.capturedAt, inspection)");
    expect(detail).toContain("Recorded after approval");
  });

  test("the finding form is hidden from an inspector once approved", () => {
    expect(detail).toContain("{isStaff && canRecordFinding && (");
  });
});

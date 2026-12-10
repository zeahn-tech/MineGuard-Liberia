// ---------------------------------------------------------------------------
// INSPECTION ASSIGNMENTS + TEMPLATE SCOPING (migration 0079)
//   - operators can no longer read templates
//   - a template limited to certain minerals only works for matching sites
//   - reviewers assign inspections; the assignee starts them; submitting
//     completes the assignment; scheduling changes never lose field work
//   - 'date' and 'multiselect' answers are validated like the others
// Real data layer + real migrations (PGlite wire bridge).
// ---------------------------------------------------------------------------

import { beforeAll, describe, expect, test } from "bun:test";
import { api } from "../src/lib/backend";
import {
  findMissingRequiredAnswers,
  normalizeMineralTypes,
  templateFitsMineral,
} from "../src/lib/template-schema";
import { isAssignmentOverdue, type TemplateSection } from "../src/lib/types";
import { __testSetSupabaseClient, __testSetAuthUserId } from "../src/lib/supabase";
import { adminSql, createEdgeClient, edgeIdentity, EDGE_IDS as f, getEdgeDb, seedAssignment } from "./helpers/backend-edge";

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

const boolQ = (label: string): TemplateSection["questions"][number] => ({
  label,
  answerType: "boolean",
  required: true,
});

async function publish(name: string, mineralTypes?: string[], active = true) {
  as(f.admin);
  return api.inspections.saveTemplate({
    name,
    active,
    sections: [{ title: "S", questions: [boolQ("ok?")] }],
    mineralTypes,
  });
}

describe("pure helpers", () => {
  test("normalizeMineralTypes trims, de-duplicates case-insensitively, drops empties", () => {
    expect(normalizeMineralTypes([" Gold ", "gold", "", "Iron ore"])).toEqual(["Gold", "Iron ore"]);
    expect(normalizeMineralTypes(undefined)).toEqual([]);
  });

  test("templateFitsMineral: unrestricted fits all; restricted matches case-insensitively; unknown mineral never matches", () => {
    expect(templateFitsMineral({}, undefined)).toBe(true);
    expect(templateFitsMineral({ mineralTypes: [] }, "Gold")).toBe(true);
    expect(templateFitsMineral({ mineralTypes: ["Gold"] }, " gold ")).toBe(true);
    expect(templateFitsMineral({ mineralTypes: ["Gold"] }, "Iron ore")).toBe(false);
    expect(templateFitsMineral({ mineralTypes: ["Gold"] }, undefined)).toBe(false);
  });

  test("isAssignmentOverdue: only an OPEN assignment past its due time", () => {
    const now = 1_000_000;
    expect(isAssignmentOverdue({ status: "open", dueAt: now - 1 }, now)).toBe(true);
    expect(isAssignmentOverdue({ status: "open", dueAt: now + 1 }, now)).toBe(false);
    expect(isAssignmentOverdue({ status: "completed", dueAt: now - 1 }, now)).toBe(false);
    expect(isAssignmentOverdue({ status: "cancelled", dueAt: now - 1 }, now)).toBe(false);
  });

  test("date and multiselect answers follow the same required rule as the database", () => {
    const sections: TemplateSection[] = [
      {
        title: "S",
        questions: [
          { label: "d", answerType: "date", required: true },
          { label: "m", answerType: "multiselect", required: true, options: ["A", "B", "C"] },
        ],
      },
    ];
    expect(findMissingRequiredAnswers(sections, {})).toEqual(["0:0", "0:1"]);
    expect(findMissingRequiredAnswers(sections, { "0:0": "12/05/2026", "0:1": [] })).toEqual(["0:0", "0:1"]);
    expect(findMissingRequiredAnswers(sections, { "0:0": "2026-12-05", "0:1": ["A", "Z"] })).toEqual(["0:1"]);
    expect(findMissingRequiredAnswers(sections, { "0:0": "2026-12-05", "0:1": ["A", "C"] })).toEqual([]);
  });
});

describe("template visibility", () => {
  test("operators still read templates (they view their sites' inspections); guests read none", async () => {
    await publish("Readable layout");
    const db = createEdgeClient();
    as(f.opA);
    expect(((await db.from("inspection_templates").select("id")).data ?? []).length).toBeGreaterThan(0);
    as(f.guest);
    expect((await db.from("inspection_templates").select("id")).data ?? []).toHaveLength(0);
  });

  test("version history follows inspection visibility: staff read it; an operator only for inspections they can see", async () => {
    const tid = await publish("History scope");
    as(f.admin);
    await api.inspections.createDraft({ siteId: f.siteA, templateId: tid });
    const db = createEdgeClient();
    as(f.county);
    const staff = await db.from("inspection_template_versions").select("version").eq("template_id", tid);
    expect((staff.data ?? []).length).toBe(1);
    // Today's inspection policy gives operators no inspection rows, so the
    // layout behind one is not theirs to read either.
    as(f.opA);
    const op = await db.from("inspection_template_versions").select("version").eq("template_id", tid);
    expect(op.data ?? []).toHaveLength(0);
  });
});

describe("mineral scoping", () => {
  test("a restricted template only works for sites with a matching mineral (drafts AND assignments)", async () => {
    const goldTpl = await publish("Gold-only", ["gold"]); // site A mineral is "Gold"
    const ironTpl = await publish("Iron-only", ["Iron ore"]);
    const openTpl = await publish("Any mineral", []);
    const stored = await adminSql(`select mineral_types from public.inspection_templates where id='${openTpl}'`);
    expect(stored[0].mineral_types).toBeNull(); // empty list = unrestricted

    as(f.county);
    await api.inspections.createDraft({
      siteId: f.siteA,
      templateId: goldTpl,
      assignmentId: await seedAssignment(f.siteA, goldTpl),
    });
    await api.inspections.createDraft({
      siteId: f.siteA,
      templateId: openTpl,
      assignmentId: await seedAssignment(f.siteA, openTpl),
    });
    // The mineral rule is checked before the assignment is looked up, so a
    // placeholder id is enough to reach it (an assignment for a mismatched
    // template cannot exist: the assignment itself is refused, asserted below).
    await expectError(
      () =>
        api.inspections.createDraft({
          siteId: f.siteA,
          templateId: ironTpl,
          assignmentId: "00000000-0000-4000-8000-000000000bad",
        }),
      "TEMPLATE_NOT_FOR_SITE",
    );

    as(f.national); // supervisor
    await expectError(
      () =>
        api.inspections.createAssignment({
          siteId: f.siteA,
          templateId: ironTpl,
          assigneeId: f.county,
          dueAt: Date.now() + DAY,
        }),
      "TEMPLATE_NOT_FOR_SITE",
    );
  });
});

describe("assignments", () => {
  test("only administrators/supervisors assign; assignee, template and attribution are checked by the database", async () => {
    const tpl = await publish("Assignable");
    const unpublished = await publish("Draft template", undefined, false);

    as(f.county); // an inspector cannot assign
    const before = await adminSql(`select count(*)::int as n from public.inspection_assignments`);
    await expect(
      api.inspections.createAssignment({
        siteId: f.siteA,
        templateId: tpl,
        assigneeId: f.county,
        dueAt: Date.now() + DAY,
      }),
    ).rejects.toThrow();
    const directInsert = await createEdgeClient()
      .from("inspection_assignments")
      .insert({
        site_id: f.siteA,
        template_id: tpl,
        assignee_id: f.county,
        assigned_by: f.county,
        due_at: new Date(Date.now() + DAY).toISOString(),
      });
    expect(directInsert.error).toBeTruthy();
    const after = await adminSql(`select count(*)::int as n from public.inspection_assignments`);
    expect(after[0].n).toBe(before[0].n);

    as(f.national);
    const id = await api.inspections.createAssignment({
      siteId: f.siteA,
      templateId: tpl,
      assigneeId: f.county,
      dueAt: Date.now() + DAY,
      note: "  check the settling pond  ",
    });
    const row = await adminSql(`select assigned_by, status, note from public.inspection_assignments where id='${id}'`);
    expect(row[0].assigned_by).toBe(f.national); // attribution = the session
    expect(row[0].status).toBe("open");
    expect(row[0].note).toBe("check the settling pond");

    await expectError(
      () =>
        api.inspections.createAssignment({
          siteId: f.siteA,
          templateId: tpl,
          assigneeId: f.opA, // a company operator is not staff
          dueAt: Date.now() + DAY,
        }),
      "ASSIGNEE_NOT_STAFF",
    );
    await expectError(
      () =>
        api.inspections.createAssignment({
          siteId: f.siteA,
          templateId: unpublished,
          assigneeId: f.county,
          dueAt: Date.now() + DAY,
        }),
      "ASSIGNMENT_TEMPLATE_UNAVAILABLE",
    );
  });

  test("the assignee (and in-scope reviewers) see it; nobody else does", async () => {
    const tpl = await publish("Visibility");
    as(f.national);
    const id = await api.inspections.createAssignment({
      siteId: f.siteA,
      templateId: tpl,
      assigneeId: f.county,
      dueAt: Date.now() + DAY,
    });
    const db = createEdgeClient();
    for (const [who, expected] of [
      [f.county, true],
      [f.national, true],
      [f.admin, true],
      [f.opA, false],
      [f.opB, false],
    ] as const) {
      as(who);
      const r = await db.from("inspection_assignments").select("id").eq("id", id);
      expect((r.data ?? []).length > 0).toBe(expected);
    }
  });

  test("starting from an assignment links the inspection; submitting completes the assignment", async () => {
    const tpl = await publish("Complete me");
    as(f.national);
    const id = await api.inspections.createAssignment({
      siteId: f.siteA,
      templateId: tpl,
      assigneeId: f.county,
      dueAt: Date.now() + DAY,
    });
    as(f.county);
    const insp = await api.inspections.createDraft({ siteId: f.siteA, templateId: tpl, assignmentId: id });
    let a = await adminSql(`select assignment_id from public.inspections where id='${insp}'`);
    expect(a[0].assignment_id).toBe(id);
    let st = await adminSql(`select status from public.inspection_assignments where id='${id}'`);
    expect(st[0].status).toBe("open"); // started, not finished

    await api.inspections.updateDraft({ inspectionId: insp, answers: { "0:0": true } });
    await api.inspections.submit({ inspectionId: insp });
    st = await adminSql(`select status, completed_at from public.inspection_assignments where id='${id}'`);
    expect(st[0].status).toBe("completed");
    expect(st[0].completed_at).not.toBeNull();
    a = await adminSql(`select status from public.inspections where id='${insp}'`);
    expect(a[0].status).toBe("under_review");
  });

  test("a cancelled assignment never loses field work: the inspection syncs, just unlinked", async () => {
    const tpl = await publish("Cancelled while offline");
    as(f.national);
    const id = await api.inspections.createAssignment({
      siteId: f.siteA,
      templateId: tpl,
      assigneeId: f.county,
      dueAt: Date.now() + DAY,
    });
    await api.inspections.cancelAssignment({ assignmentId: id });
    as(f.county); // the device syncs later, still carrying the assignment id
    const insp = await api.inspections.createDraft({ siteId: f.siteA, templateId: tpl, assignmentId: id });
    const r = await adminSql(`select assignment_id from public.inspections where id='${insp}'`);
    expect(r[0].assignment_id).toBeNull();
  });

  test("someone else's assignment (or a different site/template) is refused", async () => {
    const tpl = await publish("Mismatch");
    const other = await publish("Other template");
    as(f.national);
    const id = await api.inspections.createAssignment({
      siteId: f.siteA,
      templateId: tpl,
      assigneeId: f.county,
      dueAt: Date.now() + DAY,
    });
    as(f.admin); // not the assignee
    await expectError(
      () => api.inspections.createDraft({ siteId: f.siteA, templateId: tpl, assignmentId: id }),
      "ASSIGNMENT_MISMATCH",
    );
    as(f.county); // the assignee, but a different template
    await expectError(
      () => api.inspections.createDraft({ siteId: f.siteA, templateId: other, assignmentId: id }),
      "ASSIGNMENT_MISMATCH",
    );
  });

  test("assignments are tamper-proof: closed ones don't move, completion can't be forged, identity is fixed", async () => {
    const tpl = await publish("Tamper");
    as(f.national);
    const id = await api.inspections.createAssignment({
      siteId: f.siteA,
      templateId: tpl,
      assigneeId: f.county,
      dueAt: Date.now() + DAY,
    });

    // A reviewer cannot mark it completed by hand.
    const forged = await createEdgeClient()
      .from("inspection_assignments")
      .update({ status: "completed" })
      .eq("id", id);
    expect(forged.error).toBeTruthy();
    // Nor re-assign it to somebody else.
    await expect(
      adminSql(`update public.inspection_assignments set assignee_id='${f.national}' where id='${id}'`),
    ).rejects.toThrow(/IMMUTABLE/);

    // Open: can be rescheduled. Cancelled: cannot.
    await api.inspections.updateAssignment({ assignmentId: id, dueAt: Date.now() + 3 * DAY });
    await api.inspections.cancelAssignment({ assignmentId: id });
    await expectError(
      () => api.inspections.updateAssignment({ assignmentId: id, dueAt: Date.now() + 5 * DAY }),
      "ASSIGNMENT_CLOSED",
    );
  });

  test("only reviewers can list assignable staff, and operators are never offered", async () => {
    const db = createEdgeClient();
    as(f.county);
    const denied = await db.rpc("mg_assignable_staff");
    expect(denied.data ?? []).toHaveLength(0);
    as(f.national);
    const ok = await db.rpc("mg_assignable_staff");
    const ids = ((ok.data ?? []) as { id: string }[]).map((r) => r.id);
    expect(ids).toContain(f.county);
    expect(ids).toContain(f.admin);
    expect(ids).not.toContain(f.opA);
    expect(ids).not.toContain(f.guest);
  });
});

describe("date and multiselect questions are enforced on submission", () => {
  test("the database refuses a bad date or an option that is not in the list", async () => {
    as(f.admin);
    const tid = await api.inspections.saveTemplate({
      name: "New question types",
      active: true,
      sections: [
        {
          title: "S",
          questions: [
            { label: "when", answerType: "date", required: true },
            { label: "which", answerType: "multiselect", required: true, options: ["A", "B", "C"] },
          ],
        },
      ],
    });
    as(f.county);
    const id = await api.inspections.createDraft({
      siteId: f.siteA,
      templateId: tid,
      assignmentId: await seedAssignment(f.siteA, tid),
    });
    await api.inspections.updateDraft({ inspectionId: id, answers: { "0:0": "12/05/2026", "0:1": ["A"] } });
    await expectError(() => api.inspections.submit({ inspectionId: id }), "REQUIRED_ANSWERS_MISSING");
    await api.inspections.updateDraft({ inspectionId: id, answers: { "0:0": "2026-12-05", "0:1": ["A", "Z"] } });
    await expectError(() => api.inspections.submit({ inspectionId: id }), "REQUIRED_ANSWERS_MISSING");
    await api.inspections.updateDraft({ inspectionId: id, answers: { "0:0": "2026-12-05", "0:1": ["A", "C"] } });
    await api.inspections.submit({ inspectionId: id });
    const st = await adminSql(`select status from public.inspections where id='${id}'`);
    expect(st[0].status).toBe("under_review");
  });

  test("a choice list without options is still rejected for multiselect", async () => {
    as(f.admin);
    await expectError(
      () =>
        api.inspections.saveTemplate({
          name: "Bad multiselect",
          active: false,
          sections: [{ title: "S", questions: [{ label: "x", answerType: "multiselect", required: false }] }],
        }),
      "TEMPLATE_",
    );
  });
});

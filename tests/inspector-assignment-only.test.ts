// ---------------------------------------------------------------------------
// INSPECTORS START FROM ASSIGNMENTS (migration 0088 + app)
//   - an inspector cannot start an inspection without an assignment
//     (data layer AND database trigger)
//   - administrators and supervisors can still record an unscheduled inspection
//   - an assignment cancelled while the phone was offline still syncs the work
//   - someone else's assignment is still refused (0079), not "required"
//   - the Inspections page hides "New inspection" from inspectors and marks
//     unassigned inspections for staff
// Real data layer + real migrations (PGlite wire bridge).
// ---------------------------------------------------------------------------

import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { api } from "../src/lib/backend";
import { classifyFailure } from "../src/lib/offline-retry";
import type { TemplateSection } from "../src/lib/types";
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

async function publish(name: string) {
  as(f.admin);
  return api.inspections.saveTemplate({
    name,
    active: true,
    sections: [{ title: "S", questions: [boolQ("ok?")] }],
  });
}

describe("an inspector starts an inspection from an assignment", () => {
  test("data layer: an inspector with no assignment is refused", async () => {
    const tpl = await publish("Assignment required");
    as(f.county); // inspector
    await expectError(
      () => api.inspections.createDraft({ siteId: f.siteA, templateId: tpl }),
      "ASSIGNMENT_REQUIRED",
    );
  });

  test("database: a direct insert by the inspector with no assignment is refused", async () => {
    const tpl = await publish("Direct insert");
    as(f.county);
    const r = await createEdgeClient()
      .from("inspections")
      .insert({
        site_id: f.siteA,
        template_id: tpl,
        inspector_id: f.county,
        status: "draft",
      });
    expect(JSON.stringify(r.error)).toContain("ASSIGNMENT_REQUIRED");
  });

  test("an inspector can start a draft from their own open assignment", async () => {
    const tpl = await publish("Assigned start");
    as(f.national); // supervisor assigns
    const id = await api.inspections.createAssignment({
      siteId: f.siteA,
      templateId: tpl,
      assigneeId: f.county,
      dueAt: Date.now() + DAY,
    });
    as(f.county);
    const insp = await api.inspections.createDraft({ siteId: f.siteA, templateId: tpl, assignmentId: id });
    const r = await adminSql(`select assignment_id from public.inspections where id='${insp}'`);
    expect(r[0].assignment_id).toBe(id);
  });

  test("an assignment cancelled while the phone was offline still syncs the work", async () => {
    const tpl = await publish("Cancelled offline 0088");
    as(f.national);
    const id = await api.inspections.createAssignment({
      siteId: f.siteA,
      templateId: tpl,
      assigneeId: f.county,
      dueAt: Date.now() + DAY,
    });
    await api.inspections.cancelAssignment({ assignmentId: id });
    as(f.county);
    const insp = await api.inspections.createDraft({ siteId: f.siteA, templateId: tpl, assignmentId: id });
    const r = await adminSql(`select assignment_id from public.inspections where id='${insp}'`);
    expect(r[0].assignment_id).toBeNull(); // work kept, link dropped (0079)
  });

  test("a forged or someone else's assignment id is still a mismatch, not a bypass", async () => {
    const tpl = await publish("Forged id");
    as(f.county);
    await expectError(
      () =>
        api.inspections.createDraft({
          siteId: f.siteA,
          templateId: tpl,
          assignmentId: "00000000-0000-4000-8000-00000000dead",
        }),
      "ASSIGNMENT_MISMATCH",
    );
  });

  test("administrators and supervisors can still record an unscheduled inspection", async () => {
    const tpl = await publish("Unscheduled");
    for (const uid of [f.admin, f.national]) {
      as(uid);
      const insp = await api.inspections.createDraft({ siteId: f.siteA, templateId: tpl });
      const r = await adminSql(`select assignment_id from public.inspections where id='${insp}'`);
      expect(r[0].assignment_id).toBeNull();
    }
  });

  test("seed / maintenance SQL (no signed-in user) is not blocked", async () => {
    const tpl = await publish("Seed insert");
    await adminSql(
      `insert into public.inspections (site_id, template_id, inspector_id, status)
       values ('${f.siteA}', '${tpl}', '${f.county}', 'draft')`,
    );
  });

  test("the offline queue treats ASSIGNMENT_REQUIRED as a permanent failure", () => {
    const c = classifyFailure(new Error("ASSIGNMENT_REQUIRED"));
    expect(JSON.stringify(c)).not.toMatch(/retry/i);
  });
});

describe("the Inspections list reports which rows came from an assignment (0089)", () => {
  test("assigned rows say so; unscheduled rows are marked unassigned", async () => {
    const tpl = await publish("List marker");
    as(f.national);
    const aid = await api.inspections.createAssignment({
      siteId: f.siteA,
      templateId: tpl,
      assigneeId: f.county,
      dueAt: Date.now() + DAY,
    });
    as(f.county);
    const fromAssignment = await api.inspections.createDraft({ siteId: f.siteA, templateId: tpl, assignmentId: aid });
    as(f.admin);
    const unscheduled = await api.inspections.createDraft({ siteId: f.siteA, templateId: tpl });
    const { rows } = await api.inspections.inspectionsPage({ limit: 500 });
    expect(rows.find((r) => r._id === fromAssignment)?.assigned).toBe(true);
    expect(rows.find((r) => r._id === unscheduled)?.assigned).toBe(false);
  });
});

describe("Inspections page contract", () => {
  const ROOT = join(import.meta.dir, "..");
  const page = readFileSync(join(ROOT, "src/pages/Inspections.tsx"), "utf8");

  test("'New inspection' is shown to administrators and supervisors only", () => {
    expect(page).toMatch(
      /canStartUnscheduled =\s*user\?\.role === ROLES\.ADMIN \|\| user\?\.role === ROLES\.SUPERVISOR/,
    );
    expect(page).toMatch(/\{canStartUnscheduled && \(\s*<Button ref=\{newBtnRef\}/);
  });

  test("staff see an 'Unassigned' marker on inspections with no assignment", () => {
    expect(page).toMatch(/isStaff && i\.assigned === false/);
    expect(page).toContain("Unassigned");
  });

  test("inspectors keep the 'Assigned to you' panel", () => {
    expect(page).toMatch(/\{isStaff && <InspectionAssignments/);
  });
});

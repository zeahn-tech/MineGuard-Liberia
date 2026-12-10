// ---------------------------------------------------------------------------
// TEMPLATE HARDENING (migration 0078) — three guarantees:
//   1. only an administrator can write templates, in the DATABASE (not just
//      the UI / data layer);
//   2. a template edit never re-interprets existing answers: every inspection
//      stays pinned to the layout version it was started on;
//   3. required questions are enforced on submission, by the database too.
// Runs the REAL data layer against the REAL migrations (PGlite wire bridge).
// ---------------------------------------------------------------------------

import { beforeAll, describe, expect, test } from "bun:test";
import { api } from "../src/lib/backend";
import { findMissingRequiredAnswers } from "../src/lib/template-schema";
import { __testSetSupabaseClient, __testSetAuthUserId } from "../src/lib/supabase";
import type { TemplateSection } from "../src/lib/types";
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

async function expectError(fn: () => Promise<unknown>, token: string) {
  try {
    await fn();
  } catch (e) {
    expect(e instanceof Error ? e.message : String(e)).toContain(token);
    return;
  }
  throw new Error(`expected error containing "${token}", but the call succeeded`);
}

const Q = (label: string, required = true): TemplateSection["questions"][number] => ({
  label,
  answerType: "boolean",
  required,
});

describe("findMissingRequiredAnswers (shared form/queue rule)", () => {
  const sections: TemplateSection[] = [
    {
      title: "S",
      questions: [
        { label: "bool", answerType: "boolean", required: true },
        { label: "num", answerType: "number", required: true },
        { label: "txt", answerType: "text", required: true },
        { label: "sel", answerType: "select", required: true, options: ["A", "B"] },
        { label: "optional", answerType: "text", required: false },
      ],
    },
  ];

  test("nothing answered → every required key, in order; optional is never listed", () => {
    expect(findMissingRequiredAnswers(sections, {})).toEqual(["0:0", "0:1", "0:2", "0:3"]);
    expect(findMissingRequiredAnswers(sections, undefined)).toHaveLength(4);
  });

  test("false and 0 are real answers; blank text and an unknown option are not", () => {
    expect(
      findMissingRequiredAnswers(sections, { "0:0": false, "0:1": 0, "0:2": "  ", "0:3": "Z" }),
    ).toEqual(["0:2", "0:3"]);
    expect(
      findMissingRequiredAnswers(sections, { "0:0": true, "0:1": 3, "0:2": "ok", "0:3": "B" }),
    ).toEqual([]);
  });
});

describe("1. template writes are administrator-only in the database", () => {
  test("an inspector calling the database directly cannot edit, publish or create a template", async () => {
    as(f.admin);
    const id = await api.inspections.saveTemplate({
      name: "Direct-write target",
      active: false,
      sections: [{ title: "S", questions: [Q("ok?")] }],
    });
    const db = createEdgeClient();
    as(f.county); // county-scoped inspector
    const upd = await db.from("inspection_templates").update({ active: true, name: "pwned" }).eq("id", id);
    void upd; // RLS may filter silently; the post-condition is what matters
    const ins = await db
      .from("inspection_templates")
      .insert({ name: "rogue", sections: [], created_by: f.county });
    expect(ins.error).toBeTruthy();
    const row = await adminSql(`select name, active from public.inspection_templates where id='${id}'`);
    expect(row[0].name).toBe("Direct-write target");
    expect(row[0].active).toBe(false);
  });
});

describe("2. template edits never re-interpret recorded answers", () => {
  test("an inspection stays on the layout it was started on; new drafts get the new one", async () => {
    as(f.admin);
    const tid = await api.inspections.saveTemplate({
      name: "Versioned",
      active: true,
      sections: [{ title: "S", questions: [Q("First?"), Q("Second?", false)] }],
    });
    let v = await adminSql(`select version from public.inspection_templates where id='${tid}'`);
    expect(v[0].version).toBe(1);

    as(f.county);
    const oldDraft = await api.inspections.createDraft({ siteId: f.siteA, templateId: tid, assignmentId: await seedAssignment(f.siteA, tid) });
    let pin = await adminSql(`select template_version from public.inspections where id='${oldDraft}'`);
    expect(pin[0].template_version).toBe(1);

    // Admin INSERTS a question at the top — positions shift for everything after it.
    as(f.admin);
    await api.inspections.saveTemplate({
      templateId: tid,
      name: "Versioned",
      active: true,
      sections: [{ title: "S", questions: [Q("Brand new first?"), Q("First?"), Q("Second?", false)] }],
    });
    v = await adminSql(`select version from public.inspection_templates where id='${tid}'`);
    expect(v[0].version).toBe(2);
    const versions = await adminSql(
      `select version from public.inspection_template_versions where template_id='${tid}' order by 1`,
    );
    expect(versions.map((r) => r.version)).toEqual([1, 2]);

    // Re-saving identical sections must NOT mint a version.
    await api.inspections.saveTemplate({
      templateId: tid,
      name: "Versioned (renamed)",
      active: true,
      sections: [{ title: "S", questions: [Q("Brand new first?"), Q("First?"), Q("Second?", false)] }],
    });
    v = await adminSql(`select version from public.inspection_templates where id='${tid}'`);
    expect(v[0].version).toBe(2);

    // The old inspection is still pinned to v1 and still reads the v1 layout.
    pin = await adminSql(`select template_version from public.inspections where id='${oldDraft}'`);
    expect(pin[0].template_version).toBe(1);
    as(f.county);
    const layout = await new Promise<{ sections: TemplateSection[] } | null | undefined>((resolve) => {
      const q = api.inspections.getTemplateVersion({ templateId: tid, version: 1 }) as unknown as {
        subscribe: (cb: (x: { sections: TemplateSection[] } | null) => void) => () => void;
      };
      const un = q.subscribe((x) => {
        un();
        resolve(x);
      });
    });
    expect(layout?.sections[0].questions.map((q) => q.label)).toEqual(["First?", "Second?"]);

    // A draft started now gets the new version unless the device says otherwise.
    const newDraft = await api.inspections.createDraft({ siteId: f.siteA, templateId: tid, assignmentId: await seedAssignment(f.siteA, tid) });
    pin = await adminSql(`select template_version from public.inspections where id='${newDraft}'`);
    expect(pin[0].template_version).toBe(2);

    // An offline device that filled in v1 can still sync as v1.
    const offlineDraft = await api.inspections.createDraft({
      siteId: f.siteA,
      templateId: tid,
      assignmentId: await seedAssignment(f.siteA, tid),
      templateVersion: 1,
      clientRef: "offline-v1-ref",
    });
    pin = await adminSql(`select template_version from public.inspections where id='${offlineDraft}'`);
    expect(pin[0].template_version).toBe(1);

    // A version that never existed is refused; the pin cannot be changed later.
    await expectError(
      async () =>
        api.inspections.createDraft({
          siteId: f.siteA,
          templateId: tid,
          assignmentId: await seedAssignment(f.siteA, tid),
          templateVersion: 99,
        }),
      "TEMPLATE_VERSION_UNKNOWN",
    );
    await expect(
      adminSql(`update public.inspections set template_version = 2 where id='${oldDraft}'`),
    ).rejects.toThrow(/IMMUTABLE/);
  });
});

describe("3. required questions are enforced on submission", () => {
  test("submit is refused until every required question is answered (client rule == database rule)", async () => {
    as(f.admin);
    const tid = await api.inspections.saveTemplate({
      name: "Required rules",
      active: true,
      sections: [
        {
          title: "S",
          questions: [
            { label: "bool", answerType: "boolean", required: true },
            { label: "txt", answerType: "text", required: true },
            { label: "sel", answerType: "select", required: true, options: ["A", "B"] },
            { label: "opt", answerType: "text", required: false },
          ],
        },
      ],
    });
    as(f.county);
    const id = await api.inspections.createDraft({ siteId: f.siteA, templateId: tid, assignmentId: await seedAssignment(f.siteA, tid) });

    await expectError(() => api.inspections.submit({ inspectionId: id }), "REQUIRED_ANSWERS_MISSING");

    // false is an answer; blank text and an option that does not exist are not.
    await api.inspections.updateDraft({
      inspectionId: id,
      answers: { "0:0": false, "0:1": "   ", "0:2": "Z" },
    });
    await expectError(() => api.inspections.submit({ inspectionId: id }), "REQUIRED_ANSWERS_MISSING");

    await api.inspections.updateDraft({
      inspectionId: id,
      answers: { "0:0": false, "0:1": "fine", "0:2": "B" },
    });
    await api.inspections.submit({ inspectionId: id });
    const st = await adminSql(`select status from public.inspections where id='${id}'`);
    expect(st[0].status).toBe("under_review");
  });
});

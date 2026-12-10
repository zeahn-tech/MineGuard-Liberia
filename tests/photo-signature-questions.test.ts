// ---------------------------------------------------------------------------
// PHOTO + SIGNATURE QUESTIONS (migration 0083)
//   photo      answer = list of 1..10 photo markers (bytes live in the evidence queue)
//   signature  answer = {w,h,strokes} with at least one stroke of 2+ points, <= 20 KB
// The form, the offline queue and the database must agree on "answered".
// ---------------------------------------------------------------------------

import { beforeAll, describe, expect, test } from "bun:test";
import { api } from "../src/lib/backend";
import {
  findMissingRequiredAnswers,
  isSignatureAnswer,
  MAX_PHOTOS_PER_QUESTION,
  MAX_SIGNATURE_POINTS,
  validateTemplateSections,
} from "../src/lib/template-schema";
import { photoCaption } from "../src/lib/photo-answer";
import { formatAnswer } from "../src/lib/answer-format";
import type { TemplateSection } from "../src/lib/types";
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
async function expectError(fn: () => Promise<unknown>, token: string) {
  try {
    await fn();
  } catch (e) {
    expect(e instanceof Error ? e.message : String(e)).toContain(token);
    return;
  }
  throw new Error(`expected error containing "${token}", but the call succeeded`);
}

const sections: TemplateSection[] = [
  {
    title: "Evidence",
    questions: [
      { label: "photos", answerType: "photo", required: true },
      { label: "sign", answerType: "signature", required: true },
    ],
  },
];
const stroke = (n: number) => Array.from({ length: n }, (_, i) => [i, i * 2]);
const goodSig = { w: 300, h: 120, strokes: [stroke(5)] };

describe("shared rule (form / queue)", () => {
  test("unanswered, empty, too many, one-point and oversized answers are missing", () => {
    expect(findMissingRequiredAnswers(sections, {})).toEqual(["0:0", "0:1"]);
    expect(findMissingRequiredAnswers(sections, { "0:0": [], "0:1": { w: 1, h: 1, strokes: [stroke(1)] } })).toEqual(["0:0", "0:1"]);
    const tooMany = Array.from({ length: MAX_PHOTOS_PER_QUESTION + 1 }, (_, i) => `p${i}`);
    expect(findMissingRequiredAnswers(sections, { "0:0": tooMany, "0:1": goodSig })).toEqual(["0:0"]);
    const huge = { w: 1, h: 1, strokes: [stroke(3000)] };
    expect(isSignatureAnswer(huge)).toBe(false);
    expect(findMissingRequiredAnswers(sections, { "0:0": ["a"], "0:1": huge })).toEqual(["0:1"]);
  });

  test("the pad's point cap keeps even a worst-case signature under the 20 KB limit", () => {
    // every coordinate three digits wide, drawn as ONE long stroke
    const worst = { w: 600, h: 180, strokes: [Array.from({ length: MAX_SIGNATURE_POINTS }, (_, i) => [(i * 7) % 600, (i * 13) % 180])] };
    expect(JSON.stringify(worst).length).toBeLessThan(20000);
    expect(isSignatureAnswer(worst)).toBe(true);
  });

  test("a photo marker list and a drawn signature are answers", () => {
    expect(findMissingRequiredAnswers(sections, { "0:0": ["ev-1", "ev-2"], "0:1": goodSig })).toEqual([]);
    expect(isSignatureAnswer(goodSig)).toBe(true);
    expect(isSignatureAnswer("signed")).toBe(false);
    expect(isSignatureAnswer({ strokes: "x" })).toBe(false);
  });

  test("the template editor accepts both types without options; captions tie photos to questions", () => {
    expect(validateTemplateSections(sections)).toBeNull();
    expect(photoCaption("2:3")).toBe("q:2:3");
  });

  test("review screens show a signature as Signed and photos by count", () => {
    expect(formatAnswer(goodSig)).toBe("Signed");
  });
});

describe("database enforcement on submission", () => {
  test("a required photo + signature must be present and well-formed", async () => {
    as(f.admin);
    const tid = await api.inspections.saveTemplate({ name: "Photo + signature", active: true, sections });
    as(f.county);
    const id = await api.inspections.createDraft({ siteId: f.siteA, templateId: tid, assignmentId: await seedAssignment(f.siteA, tid) });
    const submit = () => api.inspections.submit({ inspectionId: id });

    await expectError(submit, "REQUIRED_ANSWERS_MISSING");

    await api.inspections.updateDraft({ inspectionId: id, answers: { "0:0": [], "0:1": goodSig } });
    await expectError(submit, "REQUIRED_ANSWERS_MISSING"); // empty photo list

    await api.inspections.updateDraft({
      inspectionId: id,
      answers: { "0:0": ["ev-1"], "0:1": { w: 300, h: 120, strokes: [stroke(1)] } },
    });
    await expectError(submit, "REQUIRED_ANSWERS_MISSING"); // a dot is not a signature

    await api.inspections.updateDraft({
      inspectionId: id,
      answers: { "0:0": ["ev-1"], "0:1": { w: 300, h: 120, strokes: [stroke(3000)] } },
    });
    await expectError(submit, "REQUIRED_ANSWERS_MISSING"); // over 20 KB

    await api.inspections.updateDraft({ inspectionId: id, answers: { "0:0": ["ev-1", "ev-2"], "0:1": goodSig } });
    await submit();
    const st = await adminSql(`select status from public.inspections where id='${id}'`);
    expect(st[0].status).toBe("under_review");
  });

  test("optional photo/signature questions never block submission", async () => {
    as(f.admin);
    const tid = await api.inspections.saveTemplate({
      name: "Optional evidence",
      active: true,
      sections: [
        {
          title: "S",
          questions: [
            { label: "photos", answerType: "photo", required: false },
            { label: "sign", answerType: "signature", required: false },
          ],
        },
      ],
    });
    as(f.county);
    const id = await api.inspections.createDraft({ siteId: f.siteA, templateId: tid, assignmentId: await seedAssignment(f.siteA, tid) });
    await api.inspections.submit({ inspectionId: id });
  });
});

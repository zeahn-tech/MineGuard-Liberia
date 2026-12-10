// ---------------------------------------------------------------------------
// REGRESSIONS — submitting an ASSIGNED inspection, evidence/answers display,
// and the status colours.
//   1. The submit path used to drop the draft's assignmentId, so an inspector's
//      assigned inspection was refused (ASSIGNMENT_REQUIRED), the assignment
//      stayed open and admin-submitted work showed as "Unassigned".
//   2. Photo-question photos were listed twice (under the answer AND in the
//      Evidence section) and the cards were narrower than the page.
//   3. Approved = green border, under review = orange border.
// ---------------------------------------------------------------------------

import { describe, expect, test, beforeEach } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  enqueueInspectionSubmission,
  ensureOfflineReady,
  readQueue,
  syncQueue,
  upsertDraft,
  __resetOfflineQueue,
} from "../src/lib/offline-queue";

const store = new Map<string, string>();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
(globalThis as any).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
};

beforeEach(async () => {
  store.clear();
  await __resetOfflineQueue();
  await ensureOfflineReady();
});

const ROOT = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

function recordingApi() {
  const created: Array<Record<string, unknown>> = [];
  return {
    created,
    api: {
      createDraft: async (args: Record<string, unknown>) => {
        created.push(args);
        return "insp-1";
      },
      updateDraft: async () => undefined,
      submit: async () => undefined,
    },
  };
}

const base = {
  clientRef: "c-1",
  siteId: "site-1",
  siteCode: "MGL-1",
  templateId: "tpl-1",
  answers: {},
};

describe("an assigned inspection keeps its assignment through submit", () => {
  test("the assignment on the item reaches createDraft", async () => {
    await enqueueInspectionSubmission({ ...base, assignmentId: "asg-1" });
    const { created, api } = recordingApi();
    await syncQueue(api);
    expect(created[0].assignmentId).toBe("asg-1");
  });

  test("a caller that forgets it still carries the local draft's assignment", async () => {
    await upsertDraft({ ...base, assignmentId: "asg-2", updatedAt: Date.now() });
    await enqueueInspectionSubmission({ ...base });
    expect(readQueue()[0].assignmentId).toBe("asg-2");
  });

  test("an item queued WITHOUT it by the earlier build is recovered from the kept draft on retry", async () => {
    // The earlier build queued the item with no assignment and (here) no draft
    // lookup; the draft is still on the device until a sync succeeds.
    await enqueueInspectionSubmission({ ...base, clientRef: "c-legacy" });
    expect(readQueue().find((i) => i.clientRef === "c-legacy")?.assignmentId).toBeUndefined();
    await upsertDraft({ ...base, clientRef: "c-legacy", assignmentId: "asg-3", updatedAt: Date.now() });
    const { created, api } = recordingApi();
    await syncQueue(api);
    expect(created.find((c) => c.clientRef === "c-legacy")?.assignmentId).toBe("asg-3");
  });

  test("an item with no assignment and no draft stays unassigned (nothing is invented)", async () => {
    await enqueueInspectionSubmission({ ...base, clientRef: "c-none" });
    const { created, api } = recordingApi();
    await syncQueue(api);
    expect(created.find((c) => c.clientRef === "c-none")?.assignmentId).toBeUndefined();
  });
});

describe("source contracts", () => {
  test("the inspection form passes the draft's assignmentId when enqueueing", () => {
    const src = read("src/pages/Inspections.tsx");
    const call = src.slice(src.indexOf("await enqueueInspectionSubmission({"));
    expect(call.slice(0, 700)).toContain("assignmentId: draft.assignmentId");
  });

  test("photos live in the Evidence section only; the answer points to it", () => {
    const detail = read("src/pages/InspectionDetail.tsx");
    // the answer no longer renders the image cards
    expect(detail).not.toContain("<EvidenceCard");
    expect(detail).toContain("see Evidence");
    expect(detail).toMatch(/<EvidenceSection[^>]*questionLabels=\{questionLabels\}/s);
    const ev = read("src/components/EvidenceSection.tsx");
    expect(ev).not.toContain("hideQuestionPhotos");
    expect(ev).toContain("Photo for:");
    expect(ev).toContain('id="evidence"');
  });

  test("evidence images fill the card width (no narrow letterbox)", () => {
    for (const f of ["src/components/EvidenceSection.tsx", "src/components/ReporterEvidenceSection.tsx"]) {
      const s = read(f);
      expect(s).toContain("block h-auto max-h-[85dvh] w-full object-contain");
      expect(s).not.toContain("max-h-72 w-full object-contain");
    }
  });

  test("approved is green and under review is orange, on the list and the detail page", () => {
    const badge = read("src/components/InspectionStatusBadge.tsx");
    expect(badge).toMatch(/case "approved":\s*return "border-emerald-600/);
    expect(badge).toMatch(/case "under_review":\s*return "border-orange-500/);
    expect(read("src/pages/Inspections.tsx")).toContain("<InspectionStatusBadge status={i.status} />");
    expect(read("src/pages/InspectionDetail.tsx")).toContain("<InspectionStatusBadge status={inspection.status} />");
  });
});

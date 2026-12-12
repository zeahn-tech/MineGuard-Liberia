// ---------------------------------------------------------------------------
// OPERATORS SEE A FINDING ONLY ONCE ITS INSPECTION IS APPROVED (migration 0093)
//   - draft / under review / rejected inspection: finding is Ministry-only
//   - approved inspection: the company operator sees it (read-only, as before)
//   - Ministry staff keep seeing every finding in their scope
//   - another company's operator never sees it (tenant scope is unchanged)
// Real data layer + real migrations (PGlite wire bridge).
// ---------------------------------------------------------------------------

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { api } from "../src/lib/backend";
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

// The edge database is shared with other test files: remove what this file adds.
const createdInspections: string[] = [];
afterAll(async () => {
  for (const id of createdInspections) {
    await adminSql(`delete from public.findings where inspection_id = '${id}'`);
    await adminSql(`delete from public.inspections where id = '${id}'`);
  }
});

function as(uid: string | null) {
  __testSetAuthUserId(uid);
  edgeIdentity.set(uid);
}

async function findingOn(status: "draft" | "under_review" | "rejected" | "approved", title: string) {
  const insp = await adminSql(
    `insert into public.inspections (site_id, template_id, inspector_id, status)
     values ('${f.siteA}', '${f.template}', '${f.county}', '${status}') returning id`,
  );
  createdInspections.push(insp[0].id as string);
  const fin = await adminSql(
    `insert into public.findings (inspection_id, site_id, title, severity, status, created_by_id)
     values ('${insp[0].id}', '${f.siteA}', '${title}', 'high', 'open', '${f.county}') returning id`,
  );
  return fin[0].id as string;
}

function first<T>(q: { subscribe: (cb: (v: T) => void) => () => void }): Promise<T | undefined> {
  return new Promise((resolve) => {
    const unsub = q.subscribe((v) => {
      unsub();
      resolve(v);
    });
  });
}

const titles = async (uid: string) => {
  as(uid);
  const rows = (await first(api.inspections.listMyFindings())) ?? [];
  return rows.map((x) => x.title);
};

describe("operator findings visibility", () => {
  test("only findings on an approved inspection reach the operator", async () => {
    await findingOn("draft", "T-draft");
    await findingOn("under_review", "T-review");
    await findingOn("rejected", "T-rejected");
    await findingOn("approved", "T-approved");

    const op = await titles(f.opA);
    expect(op).toContain("T-approved");
    for (const hidden of ["T-draft", "T-review", "T-rejected"]) expect(op).not.toContain(hidden);
  });

  test("Ministry staff still see every finding in scope", async () => {
    const admin = await titles(f.admin);
    for (const t of ["T-draft", "T-review", "T-rejected", "T-approved"]) expect(admin).toContain(t);
    const inspector = await titles(f.county);
    expect(inspector).toContain("T-draft");
    expect(inspector).toContain("T-approved");
  });

  test("another company's operator sees none of them", async () => {
    const other = await titles(f.opB);
    for (const t of ["T-draft", "T-review", "T-rejected", "T-approved"]) expect(other).not.toContain(t);
  });

  test("a finding appears for the operator when the reviewer approves its inspection", async () => {
    const id = await findingOn("under_review", "T-later");
    expect(await titles(f.opA)).not.toContain("T-later");
    const row = await adminSql(`select inspection_id from public.findings where id = '${id}'`);
    as(f.admin);
    await api.inspections.review({ inspectionId: row[0].inspection_id as string, decision: "approved" });
    expect(await titles(f.opA)).toContain("T-later");
  });
});

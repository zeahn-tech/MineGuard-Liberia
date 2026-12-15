// ---------------------------------------------------------------------------
// INCIDENT STATUS IS THE COMPANY'S (migration 0106)
//   - only an active administrator of the company that owns the site can change an incident's status
//   - the Ministry (admin, supervisor, inspector) can read the record but not change its status, through the app
//     function or through a direct table write
//   - another company's administrator, and a non-administrator member of the right company, are refused
//   - the change is audited, invalid statuses and unknown incidents are rejected, a repeat is a quiet no-op
// Real data layer + real migrations (PGlite wire bridge).
// ---------------------------------------------------------------------------

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { api } from "../src/lib/backend";
import { __testSetSupabaseClient, __testSetAuthUserId } from "../src/lib/supabase";
import { adminSql, createEdgeClient, edgeIdentity, EDGE_IDS as f, getEdgeDb } from "./helpers/backend-edge";

let swapped = false;
let original: { user_id: string; org_role: string }[] = [];
let originalStatus = "reported";

function as(uid: string | null) {
  __testSetAuthUserId(uid);
  edgeIdentity.set(uid);
}
const setRole = (uid: string, role: string) =>
  adminSql(`update public.organization_members set org_role = '${role}' where user_id = '${uid}'`);
const statusInDb = async () =>
  (await adminSql(`select status from public.incidents where id = '${f.incidentA}'`))[0].status as string;

async function expectError(fn: () => Promise<unknown>, token: string) {
  try {
    await fn();
  } catch (e) {
    expect(e instanceof Error ? e.message : String(e)).toContain(token);
    return;
  }
  throw new Error(`expected an error containing "${token}", but the call succeeded`);
}

beforeAll(async () => {
  await getEdgeDb();
  if (!swapped) {
    __testSetSupabaseClient(createEdgeClient());
    swapped = true;
  }
  original = (await adminSql(
    `select user_id, org_role from public.organization_members where user_id in ('${f.opA}', '${f.opB}')`,
  )) as typeof original;
  originalStatus = await statusInDb();
}, 120_000); // the first user of the shared edge database boots it (every migration), which can outlast the 5 s default

afterAll(async () => {
  // put the shared fixture back exactly as found
  await setRole(f.opA, "company_admin");
  as(f.opA);
  await api.records.setIncidentStatus({ incidentId: f.incidentA, status: originalStatus as "reported" });
  for (const o of original) await setRole(o.user_id, o.org_role);
}, 60_000);

describe("company administrator", () => {
  test("changes the status of their own company's incident, in any direction", async () => {
    await setRole(f.opA, "company_admin");
    as(f.opA);
    for (const status of ["investigating", "closed", "reported", "investigating"] as const) {
      await api.records.setIncidentStatus({ incidentId: f.incidentA, status });
      expect(await statusInDb()).toBe(status);
    }
  });

  test("the change is audited", async () => {
    await setRole(f.opA, "company_admin");
    as(f.opA);
    await api.records.setIncidentStatus({ incidentId: f.incidentA, status: "closed" });
    const rows = await adminSql(
      `select actor_id from public.audit_log where entity_id = '${f.incidentA}' order by 1 limit 50`,
    );
    expect(rows.some((r) => r.actor_id === f.opA)).toBe(true);
  });

  test("setting the status it already has is a quiet no-op", async () => {
    as(f.opA);
    await api.records.setIncidentStatus({ incidentId: f.incidentA, status: "closed" });
    await api.records.setIncidentStatus({ incidentId: f.incidentA, status: "closed" });
    expect(await statusInDb()).toBe("closed");
  });

  test("an invalid status is rejected and an unknown incident is NOT_FOUND", async () => {
    as(f.opA);
    await expectError(
      () => api.records.setIncidentStatus({ incidentId: f.incidentA, status: "resolved" as never }),
      "INVALID",
    );
    await expectError(
      () => api.records.setIncidentStatus({ incidentId: "ffffffff-0000-4000-8000-0000000000ee", status: "closed" }),
      "NOT_FOUND",
    );
    expect(await statusInDb()).toBe("closed");
  });
});

describe("production lineage", () => {
  test("works when the status enum has a different name (production calls it incident_status)", async () => {
    await setRole(f.opA, "company_admin");
    as(f.opA);
    await adminSql(`alter type incident_state rename to incident_status`);
    // A production connection is fresh: it has never planned the function. Drop this session's cached plans so the
    // function is parsed again against the renamed type, exactly as a new connection would.
    await adminSql(`discard plans`);
    try {
      await api.records.setIncidentStatus({ incidentId: f.incidentA, status: "investigating" });
      expect(await statusInDb()).toBe("investigating");
      await api.records.setIncidentStatus({ incidentId: f.incidentA, status: "closed" });
      expect(await statusInDb()).toBe("closed");
    } finally {
      await adminSql(`alter type incident_status rename to incident_state`);
      await adminSql(`discard plans`);
    }
  });
});

describe("everyone else is refused", () => {
  test("a non-administrator member of the owning company", async () => {
    await setRole(f.opA, "safety_officer");
    as(f.opA);
    await expectError(() => api.records.setIncidentStatus({ incidentId: f.incidentA, status: "investigating" }), "FORBIDDEN");
    expect(await statusInDb()).toBe("closed");
  });

  test("the administrator of a different company", async () => {
    await setRole(f.opB, "company_admin");
    as(f.opB);
    await expectError(() => api.records.setIncidentStatus({ incidentId: f.incidentA, status: "investigating" }), "FORBIDDEN");
    expect(await statusInDb()).toBe("closed");
  });

  for (const [who, uid] of [
    ["Ministry administrator", f.admin],
    ["Ministry national staff", f.national],
    ["Ministry county inspector", f.county],
  ] as const) {
    test(`${who}: refused through the app function`, async () => {
      as(uid);
      await expectError(() => api.records.setIncidentStatus({ incidentId: f.incidentA, status: "investigating" }), "FORBIDDEN");
      expect(await statusInDb()).toBe("closed");
    });
  }

  test("Ministry staff cannot change it with a direct table write either", async () => {
    for (const uid of [f.admin, f.national, f.county]) {
      as(uid);
      const client = createEdgeClient();
      await client.from("incidents").update({ status: "investigating" }).eq("id", f.incidentA);
      expect(await statusInDb()).toBe("closed");
    }
  });

  test("a company user cannot change it with a direct table write", async () => {
    await setRole(f.opA, "company_admin");
    as(f.opA);
    const client = createEdgeClient();
    await client.from("incidents").update({ status: "investigating" }).eq("id", f.incidentA);
    expect(await statusInDb()).toBe("closed");
  });
});

describe("the Ministry still reads the record", () => {
  test("incident list and record are visible to Ministry staff", async () => {
    as(f.national);
    const one = await new Promise<{ status: string } | null>((resolve) => {
      const off = api.records.getIncident({ incidentId: f.incidentA }).subscribe((v) => {
        if (v !== undefined) {
          resolve(v);
          setTimeout(() => off(), 0);
        }
      });
    });
    expect(one?.status).toBe("closed");
  });
});

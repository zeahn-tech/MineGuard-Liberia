// ---------------------------------------------------------------------------
// BACKEND EDGE — Gap Closure Directive v1.0, Priority A, Gap #3.
//
// docs/13's SQL suites (rls / rate-limit / evidence-url) prove the SERVER
// boundary in SQL. This suite proves the CLIENT boundary: the real
// src/lib/backend.ts — its error shaping (backendError), authorization
// re-derivation (requireAuthed/requireStaff/requireAdmin/requireReviewer),
// row mapping, offline-dedupe contract and audit writes — driven unmodified
// through a wire-protocol bridge (tests/helpers/backend-edge.ts) that
// translates supabase-js vocabulary into RLS-enforced SQL against the same
// migrations, with per-request identities exactly like PostgREST.
//
// Acceptance (Gap Closure Directive): every exported function exercised with
// at least one authorized-path and one denied-path test; error-shaping
// verified for the tokens the UI renders (FORBIDDEN / NOT_FOUND /
// RATE_LIMITED / UNAUTHENTICATED …). Mutations commit, so post-conditions
// are verified in SQL afterwards (adminSql) — nothing is rolled back except
// failed requests themselves.
// ---------------------------------------------------------------------------

import { beforeAll, afterEach, describe, expect, test, spyOn } from "bun:test";
import { api, ensureProfileDoc } from "../src/lib/backend";
import { backendError, __testSetSupabaseClient, __testSetAuthUserId } from "../src/lib/supabase";
import {
  adminSql,
  createEdgeClient,
  EDGE_IDS as f,
  edgeIdentity,
  getEdgeDb,
  seedAssignment,
} from "./helpers/backend-edge";
import type { QueryHandle } from "../src/lib/backend";

let clientSwapped = false;

beforeAll(async () => {
  // Boot the dedicated PGlite (stub → migrations → compact seed) and swap the
  // live ESM binding so backend.ts's `supabase` is the bridge client.
  await getEdgeDb();
  if (!clientSwapped) {
    __testSetSupabaseClient(createEdgeClient());
    clientSwapped = true;
  }
});

// Identity helpers — TWO stores must agree, exactly like the real wire:
//   * backend.ts's authUserId() (src/lib/supabase.ts module state) drives its
//     authorization re-derivation; the __testSetAuthUserId hook sets it.
//   * the bridge's per-request session (edgeIdentity) drives SET LOCAL role /
//     request.jwt.claims, i.e. what PostgREST would inject from the JWT.
function setIdentity(uid: string | null) {
  __testSetAuthUserId(uid);
  edgeIdentity.set(uid);
}
function asAdmin() {
  setIdentity(f.admin);
}
function asOpA() {
  setIdentity(f.opA);
}
function asOpB() {
  setIdentity(f.opB);
}
function asCounty() {
  setIdentity(f.county);
}
function asNational() {
  setIdentity(f.national);
}
function asGuest() {
  setIdentity(f.guest);
}
function asAnon() {
  setIdentity(null);
}

/** First value from a live() subscription (or undefined if it errored). */
function first<T>(q: QueryHandle<T>): Promise<T | undefined> {
  return new Promise((resolve) => {
    const unsub = q.subscribe((v) => {
      unsub();
      resolve(v);
    });
  });
}

/**
 * live() queries SWALLOW fetcher errors by design (log + resolve undefined so
 * a bad subscription never crashes the UI). Denied-path assertions capture
 * the logged error so we can still prove the denial token. Restored after
 * each test by afterEach below.
 */
async function withCapturedErrors<T>(fn: () => Promise<T>): Promise<T> {
  const captured: string[] = [];
  const spy = spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    captured.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" "));
  });
  try {
    return await fn();
  } finally {
    spy.mockRestore();
    if (captured.length > 0) {
      lastCapturedErrors = captured;
    }
  }
}
let lastCapturedErrors: string[] = [];
afterEach(() => {
  lastCapturedErrors = [];
});

/** Expect fn to reject with exactly the stable token (or a prefix match). */
async function expectError(fn: () => Promise<unknown>, token: string) {
  try {
    await fn();
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    expect(msg).toContain(token);
    return;
  }
  throw new Error(`expected error containing "${token}", but the call succeeded`);
}

// ===========================================================================
// 0. backendError — the error-shaping layer itself (the literal [object
//    Object] bug from the forensic audit, now pinned by contract).
// ===========================================================================

describe("backendError: error shaping", () => {
  test("plain PostgREST object with row-level-security text → FORBIDDEN", () => {
    expect(backendError({ message: 'new row violates row-level security policy for table "sites"' }).message).toBe(
      "FORBIDDEN",
    );
  });
  test("a 42501-shaped PostgREST error (the wire shape for RLS denials) → FORBIDDEN", () => {
    expect(
      backendError({ code: "42501", message: "permission denied for table sites" }).message,
    ).toBe("FORBIDDEN");
  });
  test("RATE_LIMITED / NOT_FOUND / UNAUTHENTICATED passthrough", () => {
    expect(backendError({ message: "RATE_LIMITED: too many" }).message).toBe("RATE_LIMITED");
    expect(backendError({ message: "NOT_FOUND" }).message).toBe("NOT_FOUND");
    expect(backendError({ test: "x", message: "UNAUTHENTICATED" }).message).toBe("UNAUTHENTICATED");
  });
  test("plain object WITHOUT message never yields [object Object]", () => {
    const e = backendError({ code: "23505", details: null, hint: "dup" });
    expect(e.message).not.toContain("[object Object]");
    expect(e.message).toContain("23505");
  });
  test("plain object with empty message never yields [object Object]", () => {
    expect(backendError({ message: "" }).message).not.toContain("[object Object]");
  });
  test("plain Error passes through untouched", () => {
    expect(backendError(new Error("NOT_EDITABLE")).message).toBe("NOT_EDITABLE");
  });
  test("string input passes through", () => {
    expect(backendError("boom").message).toBe("boom");
  });
  test("UNREGISTERED_USER and USER_NOT_FOUND map to human text", () => {
    expect(backendError({ message: "USER_NOT_FOUND: no profile" }).message).toContain("sign up first");
    expect(backendError({ message: "UNREGISTERED_USER" }).message).toContain("no profile row yet");
  });
  test("PGRST116 / no-rows → NOT_FOUND", () => {
    expect(backendError({ message: "PGRST116: no rows" }).message).toBe("NOT_FOUND");
  });
});

// ===========================================================================
// 1. Auth gate — unauthenticated / unregistered / unassigned accounts.
// ===========================================================================

describe("auth gate", () => {
  test("anonymous caller: UNAUTHENTICATED on a staff mutation", async () => {
    asAnon();
    await expectError(() => api.sites.create({ name: "X", operatorName: "Y", county: "Bomi" }), "UNAUTHENTICATED");
  });

  test("unassigned guest (signed in, no role): sites.list returns empty, staff mutations FORBIDDEN", async () => {
    asGuest();
    const sites = await first(api.sites.list());
    expect(sites).toEqual([]);
    await expectError(
      () => api.inspections.createDraft({ siteId: f.siteA, templateId: f.template }),
      "FORBIDDEN",
    );
    // Staff-only list: empty, not an error (documents the no-hang contract).
    const reports = await first(api.records.listCommunityReports());
    expect(reports).toEqual([]);
  });

  test("UNREGISTERED_USER for an auth uid with no profile row", async () => {
    // A fresh auth.users row whose trigger-created profile was deleted.
    const created = await adminSql(
      `insert into auth.users (id, email, raw_user_meta_data)
       values (gen_random_uuid(), 'orphan@edge.test', '{}'::jsonb) returning id`,
    );
    const orphan = String(created[0].id);
    await adminSql(`delete from public.profiles where id = '${orphan}'`);
    setIdentity(orphan);
    // requireAuthed() throws UNREGISTERED_USER inside the live() fetcher, so
    // the subscription resolves undefined and logs the token (never NOT_FOUND
    // — the old backendError substring-ordering bug would have mapped it so).
    const result = await withCapturedErrors(() => first(api.inspections.listTemplates()));
    expect(result).toBeUndefined();
    expect(lastCapturedErrors.some((m) => m.includes("UNREGISTERED_USER"))).toBe(true);
  });

  test("signUp through the bridge creates the profile via the real trigger; duplicate email maps to EMAIL_IN_USE", async () => {
    const { signUpEmail, signInEmail } = await import("../src/lib/backend");
    const email = `edge-${Date.now()}@edge.test`;
    await signUpEmail(email, "whatever", "Edge User");
    const prof = await adminSql(`select name, role from public.profiles where email = '${email}'`);
    expect(prof.length).toBe(1);
    expect(prof[0].name).toBe("Edge User");

    // Duplicate sign-up → EMAIL_IN_USE via authErrorMessage mapping.
    let msg = "";
    try {
      await signUpEmail(email, "whatever");
    } catch (e) {
      msg = e instanceof Error ? e.message : String(e);
    }
    expect(msg).toBe("EMAIL_IN_USE");
    void signInEmail;
  });

  test("signInEmail with an unknown email maps to INCORRECT_CREDENTIALS", async () => {
    const { signInEmail } = await import("../src/lib/backend");
    let msg = "";
    try {
      await signInEmail(`nobody-${Date.now()}@edge.test`, "pw");
    } catch (e) {
      msg = e instanceof Error ? e.message : String(e);
    }
    expect(msg).toBe("INCORRECT_CREDENTIALS");
  });
});

// ===========================================================================
// 2. Sites.
// ===========================================================================

describe("sites", () => {
  test("authorized: admin creates a site with a generated code, audits it, status-settable", async () => {
    asAdmin();
    const id = await api.sites.create({
      name: "Edge Suite Site",
      operatorName: "AgriLib Mining",
      mineralType: "Gold",
      county: "Bomi",
      district: "Senjeh",
      latitude: 6.9,
      longitude: -10.9,
    });
    expect(id).toBeTruthy();
    const row = await adminSql(`select code, status, operator_name from public.sites where id = '${id}'`);
    expect(row[0].status).toBe("pending_verification");
    expect(String(row[0].code)).toMatch(/^MGL-BOMI-\d{4}$/);
    expect(row[0].operator_name).toBe("AgriLib Mining");
    // SEC-1 (0009): the audit row is written by the server's mg_audit_row
    // trigger — the client no longer writes audit_log at all.
    const audit = await adminSql(
      `select 1 from public.audit_log where action = 'sites.insert' and entity_id = '${id}'`,
    );
    expect(audit.length).toBe(1);

    await api.sites.setStatus({ siteId: id, status: "active" });
    const st = await adminSql(`select status from public.sites where id = '${id}'`);
    expect(st[0].status).toBe("active");
  });

  test("denied: operator cannot create or status-set sites (FORBIDDEN); INVALID_STATUS rejected", async () => {
    asOpA();
    await expectError(() => api.sites.create({ name: "Nope", operatorName: "X", county: "Bomi" }), "FORBIDDEN");
    await expectError(() => api.sites.setStatus({ siteId: f.siteA, status: "closed" }), "FORBIDDEN");
    asAdmin();
    await expectError(() => api.sites.setStatus({ siteId: f.siteA, status: "nonsense" }), "INVALID_STATUS");
  });

  test("authorized: admin edit persists, bumps row_version, and leaves the server-written audit diff", async () => {
    asAdmin();
    // a company the edit may move the site to must be REGISTERED first (migration 0033)
    await adminSql("insert into public.organizations (name, status) values ('Probe NewCo', 'approved')");
    const id = await api.sites.create({
      name: "Edge Edit Probe",
      operatorName: "AgriLib Mining",
      mineralType: "Gold",
      county: "Bomi",
      district: "Senjeh",
    });
    try {
      const before = await adminSql(`select row_version from public.sites where id = '${id}'`);
      const updated = await api.sites.update({
        siteId: id,
        name: "Edge Edit Probe Renamed",
        district: "Kpaileah",
        community: "Probe Village",
        mineralType: "Iron",
        latitude: 6.5,
        longitude: -10.5,
        notes: "edited by suite",
      });
      expect(updated.name).toBe("Edge Edit Probe Renamed");
      expect(updated.district).toBe("Kpaileah");
      expect(updated.community).toBe("Probe Village");
      expect(updated.mineralType).toBe("Iron");
      expect(updated.notes).toBe("edited by suite");

      const row = await adminSql(
        `select row_version, updated_by, name from public.sites where id = '${id}'`,
      );
      expect(Number(row[0].row_version)).toBe(Number(before[0].row_version) + 1);
      expect(row[0].updated_by).toBe(f.admin);
      expect(row[0].name).toBe("Edge Edit Probe Renamed");

      // SEC-1: the authoritative before/after diff is written by the
      // SERVER's mg_audit_row trigger in the same transaction — the client
      // cannot write audit_log at all (0009 revoke).
      const audit = await adminSql(
        `select actor_id, details from public.audit_log
          where action = 'sites.update' and entity_id = '${id}'`,
      );
      expect(audit.length).toBe(1);
      expect(audit[0].actor_id).toBe(f.admin);
      // The bridge hands jsonb back already parsed — accept either shape.
      const raw = audit[0].details;
      const d = typeof raw === "string" ? JSON.parse(raw) : raw;
      expect(d.before.name).toBe("Edge Edit Probe");
      expect(d.after.name).toBe("Edge Edit Probe Renamed");
      expect(d.after.notes).toBe("edited by suite");

      // No-op edit: nothing to change → no write, no row_version bump,
      // no extra audit row (idempotent contract).
      const same = await api.sites.update({
        siteId: id,
        name: "Edge Edit Probe Renamed",
        notes: "edited by suite",
      });
      expect(same.name).toBe("Edge Edit Probe Renamed");
      const after = await adminSql(`select row_version from public.sites where id = '${id}'`);
      expect(Number(after[0].row_version)).toBe(Number(row[0].row_version));
      const audit2 = await adminSql(
        `select 1 from public.audit_log where action = 'sites.update' and entity_id = '${id}'`,
      );
      expect(audit2.length).toBe(1);

      // Operator re-point: changing the name clears organization_id and the
      // sites_org trigger resolves (or mints) the tenant by name — the same
      // contract sites.create uses.
      const repointed = await api.sites.update({ siteId: id, operatorName: "Probe NewCo" });
      expect(repointed.operatorName).toBe("Probe NewCo");
      expect(repointed.organizationId).toBeTruthy();
      const binds = await adminSql(
        `select o.name as org_name from public.sites s
           join public.organizations o on o.id = s.organization_id
          where s.id = '${id}'`,
      );
      expect(binds[0].org_name).toBe("Probe NewCo");
      // Same-name write on the re-pointed row: display follows the binding,
      // never re-resolving a bound row against a same-named sibling.
      const again = await api.sites.update({ siteId: id, operatorName: "Probe NewCo" });
      expect(again.organizationId).toBe(repointed.organizationId);
    } finally {
      // No row cleanup: the platform NEVER deletes a registered site
      // (mg_guard_site_write) nor an organization (mg_guard_org_write) — the
      // probe and its tenant remain exactly as a real registration would,
      // and every assertion in this suite is membership-based, not
      // exact-count (same precedent as the earlier "Edge Suite Site").
    }
  });

  test("denied: site edit is admin-only — non-admins FORBIDDEN, anon UNAUTHENTICATED, bad input rejected", async () => {
    asOpA();
    await expectError(() => api.sites.update({ siteId: f.siteA, notes: "x" }), "FORBIDDEN");
    asCounty();
    await expectError(() => api.sites.update({ siteId: f.siteA, notes: "x" }), "FORBIDDEN");
    asGuest();
    await expectError(() => api.sites.update({ siteId: f.siteA, notes: "x" }), "FORBIDDEN");
    asAnon();
    await expectError(() => api.sites.update({ siteId: f.siteA, notes: "x" }), "UNAUTHENTICATED");
    asAdmin();
    await expectError(
      () => api.sites.update({ siteId: "00000000-0000-4000-8000-000000000099", notes: "x" }),
      "NOT_FOUND",
    );
    await expectError(() => api.sites.update({ siteId: f.siteA, name: "   " }), "INVALID_NAME");
    await expectError(() => api.sites.update({ siteId: f.siteA, latitude: 120 }), "INVALID_LATITUDE");
    // None of the denied/rejected paths moved the fixture row.
    const row = await adminSql(
      `select name, notes from public.sites where id = '${f.siteA}'`,
    );
    expect(row[0].name).toBe("Bomi River Wash Plant");
    expect(row[0].notes).toBeNull();
  });

  test("scoping: operator sees only own tenant; county inspector only own county; detail is null-masked for out-of-scope ids", async () => {
    asOpB();
    const list = await first(api.sites.list());
    expect(list!.map((s) => s._id)).toEqual([f.siteB]);
    expect(list![0].openActions).toBe(0);

    // Detail of another tenant's site masks to null (not an error).
    const masked = await first(api.sites.get({ siteId: f.siteA }));
    expect(masked).toBeNull();

    asCounty();
    const countyList = await first(api.sites.list());
    // Bomi only — which includes sites created by earlier tests in this file,
    // so assert membership + county rather than an exact list.
    expect(countyList!.some((s) => s._id === f.siteA)).toBe(true);
    expect(countyList!.every((s) => s.county === "Bomi")).toBe(true);

    asAdmin();
    const all = await first(api.sites.list());
    expect(all!.length).toBeGreaterThanOrEqual(2);
  });

  test("openActions counts only non-closed/verified CAs per site", async () => {
    asAdmin();
    const list = await first(api.sites.list());
    const siteA = list!.find((s) => f.siteA === s._id)!;
    // Ground truth from the database rather than a hard-coded 1: other suites share this
    // database and may legitimately hold their own open CAs on siteA (CI file order
    // differs from local order). The seeded open CA on findingA guarantees >= 1.
    const truth = await adminSql(
      `select count(*)::int as n from public.corrective_actions
        where site_id = '${f.siteA}' and status not in ('closed', 'verified')`,
    );
    expect(siteA.openActions).toBe(Number(truth[0].n));
    expect(siteA.openActions).toBeGreaterThanOrEqual(1);
  });

  test("riskScores: explainable factors include the seeded overdue-corrective-action factor for staff", async () => {
    // Seed a past-due CA so a deterministic factor exists.
    const due = await adminSql(
      `insert into public.corrective_actions (finding_id, site_id, description, due_at, opened_by_id)
       values ('${f.findingA}', '${f.siteA}', 'Edge overdue CA', now() - interval '2 days', '${f.admin}')
       returning id`,
    );
    asNational();
    const scores = await first(api.sites.riskScores());
    const entry = scores![f.siteA];
    expect(entry.score).toBeGreaterThan(0);
    expect(entry.factors.some((x) => /overdue/i.test(x.label))).toBe(true);
    // INVARIANT: the score equals the sum of its own explainable factors
    // (regression 2026-09-29: a refactor dropped non-finding factors from
    // the total — caught by the AI explanation-consistency test in CI).
    const factorSum = entry.factors.reduce((n, x) => n + (x as { points: number }).points, 0);
    expect(entry.score).toBe(factorSum);
    // Cleanup: leave siteA exactly as we found it. Suites share this
    // database and run in arbitrary file order — a leftover past-due CA
    // would double the overdue factor for any later exact-weight assertion
    // (caught by the AI explanation suite after an order flip).
    await adminSql(
      `delete from public.corrective_actions where id = '${due[0].id}'`,
    );
  });
});

// ===========================================================================
// 3. Inspections lifecycle (draft → submit → review) + findings + CAs.
// ===========================================================================

describe("inspections lifecycle", () => {
  test("authorized: county inspector drafts, updates, submits; supervisor reviews", async () => {
    asCounty();
    const id = await api.inspections.createDraft({
      siteId: f.siteA,
      templateId: f.template,
      assignmentId: await seedAssignment(f.siteA, f.template),
    });
    expect(id).toBeTruthy();

    await api.inspections.updateDraft({ inspectionId: id, answers: { "0:0": true }, notes: "edge notes" });
    const upd = await adminSql(`select answers, notes from public.inspections where id = '${id}'`);
    expect((upd[0].answers as Record<string, unknown>)["0:0"]).toBe(true);

    await api.inspections.submit({ inspectionId: id });
    const st = await adminSql(`select status, submitted_at is not null as has_sub from public.inspections where id = '${id}'`);
    expect(st[0].status).toBe("under_review");
    expect(st[0].has_sub).toBe(true);

    // Ownership guard: another inspector cannot edit someone else's draft.
    asNational();
    await expectError(() => api.inspections.updateDraft({ inspectionId: id, notes: "hijack" }), "FORBIDDEN");

    asNational();
    await api.inspections.review({ inspectionId: id, decision: "approved", note: "ok" });
    const rev = await adminSql(
      `select status, reviewer_id, review_note from public.inspections where id = '${id}'`,
    );
    expect(rev[0].status).toBe("approved");
    expect(rev[0].reviewer_id).toBe(f.national);
  });

  test("denied: operator cannot draft; status transitions are enforced (NOT_EDITABLE / NOT_REVIEWABLE)", async () => {
    asOpA();
    await expectError(
      () => api.inspections.createDraft({ siteId: f.siteA, templateId: f.template }),
      "FORBIDDEN",
    );

    // NOT_EDITABLE: a submitted inspection can't be draft-edited by its owner.
    asCounty();
    const draft = await api.inspections.createDraft({
      siteId: f.siteA,
      templateId: f.template,
      assignmentId: await seedAssignment(f.siteA, f.template),
    });
    await api.inspections.updateDraft({ inspectionId: draft, answers: { "0:0": true } });
    await api.inspections.submit({ inspectionId: draft });
    await expectError(() => api.inspections.updateDraft({ inspectionId: draft, notes: "late edit" }), "NOT_EDITABLE");

    // NOT_REVIEWABLE: approving an already-approved inspection.
    asNational();
    await api.inspections.review({ inspectionId: draft, decision: "approved" });
    await expectError(() => api.inspections.review({ inspectionId: draft, decision: "rejected" }), "NOT_REVIEWABLE");
  });

  test("live() denied path: anonymous listTemplates surfaces UNAUTHENTICATED via the captured log", async () => {
    asAnon();
    const result = await withCapturedErrors(() => first(api.inspections.listTemplates()));
    expect(result).toBeUndefined(); // swallowed from the subscription…
    expect(lastCapturedErrors.some((m) => m.includes("UNAUTHENTICATED"))).toBe(true); // …logged with the token
  });

  test("inspections.list: county inspector sees only own-county + own rows", async () => {
    asCounty();
    const list = await first(api.inspections.list());
    // The seeded inspection belongs to admin at siteA; the county inspector
    // (non-national) must NOT see it.
    expect(list!.some((i) => i._id === f.inspection)).toBe(false);
    // But their own submitted one from the earlier test is visible.
    expect(list!.length).toBeGreaterThanOrEqual(1);
    expect(list!.every((i) => i.county === "Bomi")).toBe(true);
  });

  test("addFinding + updateFindingStatus: staff creates, operator can only acknowledge", async () => {
    // Staff creates the finding on the approved seeded inspection: an operator
    // only sees (and so can acknowledge) findings on an approved inspection.
    asAdmin();
    const fid = await api.inspections.addFinding({
      inspectionId: f.inspectionApproved,
      title: "Edge finding",
      severity: "high",
    });
    expect(fid).toBeTruthy();

    asOpA();
    await api.inspections.updateFindingStatus({ findingId: fid, status: "acknowledged" });
    const ack = await adminSql(`select status from public.findings where id = '${fid}'`);
    expect(ack[0].status).toBe("acknowledged");

    await expectError(() => api.inspections.updateFindingStatus({ findingId: fid, status: "resolved" }), "FORBIDDEN");

    // Admin (reviewer) may resolve.
    asAdmin();
    await api.inspections.updateFindingStatus({ findingId: fid, status: "resolved" });

    // Cleanup: leave the fixture as we found it. Suites share this database
    // and run in arbitrary file order — a leftover high-severity finding on
    // siteA doubles the high-finding factor for any later exact-weight
    // assertion (caught by the AI explanation suite after an order flip).
    await adminSql(`delete from public.findings where id = '${fid}'`);
  });

  test("corrective actions: staff opens, operator responds, reviewer closes; respond by non-matching operator FORBIDDEN", async () => {
    // CA on findingA (siteA — AgriLib tenant).
    asAdmin();
    const caId = await api.inspections.openCorrectiveAction({
      findingId: f.findingA,
      description: "Edge CA",
      dueAt: Date.now() + 7 * 86_400_000,
    });
    expect(caId).toBeTruthy();

    asOpA(); // matches AgriLib Mining
    await api.inspections.respondCorrectiveAction({ caId, operatorNote: "fixed" });
    const note = await adminSql(`select operator_note, status from public.corrective_actions where id = '${caId}'`);
    expect(note[0].operator_note).toBe("fixed");
    expect(note[0].status).toBe("submitted");

    // Cross-tenant respond is existence-masked: opB cannot even see the CA
    // row (RLS on corrective_actions) → NOT_FOUND, not FORBIDDEN.
    asOpB();
    await expectError(
      () => api.inspections.respondCorrectiveAction({ caId, operatorNote: "not mine" }),
      "NOT_FOUND",
    );
    // Guard-level deny: the owning operator may respond only ONCE (open →
    // submitted); a second respond hits mg_guard_ca_update → FORBIDDEN.
    asOpA();
    await expectError(
      () => api.inspections.respondCorrectiveAction({ caId, operatorNote: "again" }),
      "FORBIDDEN",
    );

    asNational();
    await api.inspections.decideCorrectiveAction({ caId, decision: "closed" });
    const closed = await adminSql(`select status, closed_at is not null as has_closed, verified_by_id from public.corrective_actions where id = '${caId}'`);
    expect(closed[0].status).toBe("closed");
    expect(closed[0].has_closed).toBe(true);
    expect(closed[0].verified_by_id).toBe(f.national);
  });
});

// ===========================================================================
// 4. Records: incidents, observations, community reports.
// ===========================================================================

describe("records", () => {
  test("incidents: operator files at own site (authorized); cross-tenant site is NOT_FOUND-masked", async () => {
    asOpA();
    const id = await api.records.reportIncident({ jsaNotApplicableReason: "no_jsa_existed",
      siteId: f.siteA,
      type: "injury",
      severity: "medium",
      description: "Edge incident",
      occurredAt: Date.now(),
    });
    expect(id).toBeTruthy();
    const src = await adminSql(`select report_source from public.incidents where id = '${id}'`);
    expect(src[0].report_source).toBe("operator");

    // getSite() runs in the operator's session and cannot see siteB — the
    // client maps that to NOT_FOUND (existence masking), not FORBIDDEN.
    await expectError(
      () =>
        api.records.reportIncident({ jsaNotApplicableReason: "no_jsa_existed",
          siteId: f.siteB,
          type: "injury",
          severity: "low",
          description: "not my site",
          occurredAt: Date.now(),
        }),
      "NOT_FOUND",
    );
  });

  test("incident status: company administrator only; operator and Ministry FORBIDDEN (full matrix in incident-status-company.test.ts)", async () => {
    asOpA();
    await expectError(
      () => api.records.setIncidentStatus({ incidentId: f.incidentA, status: "investigating" }),
      "FORBIDDEN",
    );
    asNational();
    await expectError(
      () => api.records.setIncidentStatus({ incidentId: f.incidentA, status: "investigating" }),
      "FORBIDDEN",
    );
    const st = await adminSql(`select status from public.incidents where id = '${f.incidentA}'`);
    expect(st[0].status).toBe("reported");
  });

  test("clientRef dedupe: replaying the same queued incident submission creates ONE row", async () => {
    asCounty();
    const args = { jsaNotApplicableReason: "no_jsa_existed",
      siteId: f.siteA,
      type: "near_miss" as const,
      severity: "low" as const,
      description: "dedupe probe",
      occurredAt: Date.now(),
      clientRef: `edge-dedupe-${Date.now()}`,
    };
    const firstId = await api.records.reportIncident(args);
    const replayedId = await api.records.reportIncident(args);
    expect(replayedId).toBe(firstId);
    const cnt = await adminSql(`select count(*) as n from public.incidents where client_ref = '${args.clientRef}'`);
    expect(Number(cnt[0].n)).toBe(1);
  });

  test("observation: staff reports + statuses; operator cannot set status", async () => {
    asNational();
    const id = await api.records.reportObservation({
      siteId: f.siteB,
      category: "water_pollution",
      verification: "measured",
      description: "Edge observation",
      observedAt: Date.now(),
    });
    expect(id).toBeTruthy();
    await api.records.setObservationStatus({ observationId: id, status: "monitoring" });
    const st = await adminSql(`select status from public.environmental_observations where id = '${id}'`);
    expect(st[0].status).toBe("monitoring");

    asOpB();
    await expectError(() => api.records.setObservationStatus({ observationId: id, status: "open" }), "FORBIDDEN");
  });

  test("community report: public submission (no auth) returns tracking code; RATE_LIMITED shapes through", async () => {
    asAnon();
    const out = await api.records.submitCommunityReport({
      category: "pollution",
      description: "Edge public report",
      county: "Bomi",
    });
    expect(out.trackingCode).toMatch(/^CR-/);
    const trk = await adminSql(`select status from public.report_tracking where tracking_code = '${out.trackingCode}'`);
    expect(trk[0].status).toBe("submitted");

    // Coarse tracking lookup is public.
    const tracked = await first(api.records.trackCommunityReport({ trackingCode: out.trackingCode }));
    expect(tracked!.status).toBe("submitted");
  });

  test("community report triage: reviewer two-step transition authorized, operator FORBIDDEN", async () => {
    const rep = await adminSql(
      `select id from public.community_reports where tracking_code = 'CR-TEST0001'`,
    );
    asNational();
    // submitted → under_review is the only legal first step (guard trigger).
    await api.records.triageCommunityReport({
      reportId: String(rep[0].id),
      decision: "under_review",
    });
    await api.records.triageCommunityReport({
      reportId: String(rep[0].id),
      decision: "verified",
      note: "confirmed",
    });
    const st = await adminSql(`select status from public.report_tracking where tracking_code = 'CR-TEST0001'`);
    expect(st[0].status).toBe("verified");
    asOpA();
    await expectError(
      () => api.records.triageCommunityReport({ reportId: String(rep[0].id), decision: "dismissed" }),
      "FORBIDDEN",
    );
  });

  test("listCommunityReports: staff sees the queue, operator sees empty", async () => {
    asNational();
    const staff = await first(api.records.listCommunityReports());
    expect(staff!.length).toBeGreaterThanOrEqual(1);
    asOpA();
    const op = await first(api.records.listCommunityReports());
    expect(op).toEqual([]);
  });
});

// ===========================================================================
// 5. Stats + users + audit.
// ===========================================================================

describe("stats and users", () => {
  test("commandCenter: national staff gets real aggregates; guest gets zeroed stats without denied queries", async () => {
    asNational();
    const s = await first(api.stats.commandCenter());
    expect(s!.sites).toBeGreaterThanOrEqual(2);
    expect(s!.communityReports).toBeGreaterThanOrEqual(1);
    asGuest();
    const g = await first(api.stats.commandCenter());
    expect(g!.sites).toBe(0);
    expect(g!.communityReports).toBe(0);
  });

  test("listUsers is admin-only: supervisor and operator FORBIDDEN; admin sees the directory", async () => {
    // requireAdminUser throws inside the live() fetcher → swallowed + logged.
    asNational();
    const deniedStaff = await withCapturedErrors(() => first(api.stats.listUsers()));
    expect(deniedStaff).toBeUndefined();
    expect(lastCapturedErrors.some((m) => m.includes("FORBIDDEN"))).toBe(true);
    asOpA();
    const deniedOp = await withCapturedErrors(() => first(api.stats.listUsers()));
    expect(deniedOp).toBeUndefined();
    expect(lastCapturedErrors.some((m) => m.includes("FORBIDDEN"))).toBe(true);
    asAdmin();
    const users = await first(api.stats.listUsers());
    expect(users!.some((u) => u.email === "alice@mineguard.test")).toBe(true);
  });

  test("setUserRole is admin-only and updates the row + audit", async () => {
    asAdmin();
    await api.stats.setUserRole({ userId: f.guest, role: "inspector", scope: "county", county: "Bomi" });
    const p = await adminSql(`select role, scope, county from public.profiles where id = '${f.guest}'`);
    expect(p[0].role).toBe("inspector");
    // Restore guest to role-less for later tests.
    await adminSql(`update public.profiles set role = null, scope = null, county = null where id = '${f.guest}'`);
    asOpA();
    await expectError(() => api.stats.setUserRole({ userId: f.guest, role: "admin" }), "FORBIDDEN");
  });

  test("provisionByEmail is admin-only; unknown email maps to human text", async () => {
    asOpA();
    await expectError(
      () => api.stats.provisionByEmail({ email: "x@x.test", role: "inspector", scope: "county" }),
      "FORBIDDEN",
    );
    asAdmin();
    await expectError(
      () => api.stats.provisionByEmail({ email: "missing@edge.test", role: "inspector", scope: "county" }),
      "sign up first",
    );
  });

  test("completeProfile: role holders write job title/organization only; role-less FORBIDDEN; anonymous UNAUTHENTICATED", async () => {
    // Role-less account (a registered public user): staff profile completion is refused (0047).
    asGuest();
    const gBefore = await adminSql(`select job_title, organization, profile_complete, role, scope, county from public.profiles where id = '${f.guest}'`);
    await expectError(() => api.stats.completeProfile({ jobTitle: "Field Officer", organization: "Edge Org" }), "FORBIDDEN");
    const g = await adminSql(`select job_title, organization, profile_complete, role, scope, county from public.profiles where id = '${f.guest}'`);
    expect(g[0]).toEqual(gBefore[0]); // nothing written
    expect(g[0].role).toBeNull();

    // An administrator-assigned county inspector completes their own profile; scope/county untouched.
    asCounty();
    const before = await adminSql(`select scope, county from public.profiles where id = '${f.county}'`);
    await api.stats.completeProfile({ jobTitle: "Field Officer", organization: "Edge Org" });
    const p = await adminSql(`select job_title, organization, profile_complete, scope, county from public.profiles where id = '${f.county}'`);
    expect(p[0].job_title).toBe("Field Officer");
    expect(p[0].profile_complete).toBe(true);
    expect({ scope: p[0].scope, county: p[0].county }).toEqual(before[0]);
    await adminSql(`update public.profiles set job_title = null, organization = null where id = '${f.county}'`);

    asAnon();
    await expectError(
      () => api.stats.completeProfile({ jobTitle: "X", organization: "Y" }),
      "UNAUTHENTICATED",
    );
  });

  test("recentAuditLog: staff authorized; operator empty; audit rows exist for mutations", async () => {
    // Deterministic audit row: the just-observed observation write.
    asNational();
    const log = await first(api.stats.recentAuditLog());
    expect(log!.some((a) => a.action === "environmental_observations.insert")).toBe(true);
    asOpA();
    const opLog = await first(api.stats.recentAuditLog());
    expect(opLog).toEqual([]);
  });

  test("publicContent: anonymous visitors read only PUBLISHED rows (authBound: false); live stats are gone", async () => {
    await adminSql(`insert into public.public_content (kind, slug, title, body, category, status, published_at) values
      ('glossary_term', 'edge-a', 'Edge A', 'A definition that is long enough.', 'General', 'published', now()),
      ('glossary_term', 'edge-b', 'Edge B', 'A definition that is long enough.', 'General', 'draft', null)`);
    try {
      asAnon();
      const rows = await first(api.publicContent.list("glossary_term"));
      expect(rows.map((r) => r.slug)).toEqual(["edge-a"]);
      expect(rows[0]).toMatchObject({ title: "Edge A", kind: "glossary_term", version: 1 });
      expect((api.stats as Record<string, unknown>).publicStats).toBeUndefined();
    } finally {
      await adminSql(`delete from public.public_content where slug in ('edge-a', 'edge-b')`);
    }
  });
});

// ===========================================================================
// 6. Evidence — storage path contract, tenant gate, scope-list RPC.
// ===========================================================================

describe("evidence", () => {
  test("authorized: operator uploads to own tenant; metadata row + audit written; path contract holds", async () => {
    asOpA();
    const rowId = await api.evidence.upload({
      file: new Blob([new Uint8Array(16)]),
      fileName: "edge-evidence.jpg",
      mimeType: "image/jpeg",
      parentType: "incident",
      parentId: f.incidentA,
      siteId: f.siteA,
      caption: "edge",
    });
    expect(rowId).toBeTruthy();
    const row = await adminSql(
      `select storage_path, uploaded_by_id, kind from public.evidence where id = '${rowId}'`,
    );
    expect(row[0].uploaded_by_id).toBe(f.opA);
    expect(row[0].kind).toBe("photo");
    expect(String(row[0].storage_path)).toMatch(new RegExp(`^${f.opA}/.+__edge-evidence\\.jpg$`));
  });

  test("denied: operator cannot upload against another tenant's site; missing siteId; oversized file", async () => {
    asOpA();
    await expectError(
      () =>
        api.evidence.upload({
          file: new Blob([new Uint8Array(4)]),
          fileName: "x.jpg",
          mimeType: "image/jpeg",
          parentType: "incident",
          parentId: f.incidentA,
          siteId: f.siteB,
        }),
      "FORBIDDEN", // evidence.upload's client-side site check does NOT mask existence
    );
    await expectError(
      () =>
        api.evidence.upload({
          file: new Blob([new Uint8Array(4)]),
          fileName: "x.jpg",
          mimeType: "image/jpeg",
          parentType: "incident",
          parentId: f.incidentA,
          siteId: "" as unknown as string,
        }),
      "EVIDENCE_REQUIRES_SITE",
    );
    await expectError(
      () =>
        api.evidence.upload({
          file: new Blob([new Uint8Array(26 * 1024 * 1024)]),
          fileName: "big.jpg",
          mimeType: "image/jpeg",
          parentType: "incident",
          parentId: f.incidentA,
          siteId: f.siteA,
        }),
      "FILE_TOO_LARGE",
    );
  });

  test("listForParent: operator lists own-parent evidence; other tenant gets empty list", async () => {
    asOpA();
    const own = await first(api.evidence.listForParent({ parentType: "incident", parentId: f.incidentA }));
    expect(own!.length).toBeGreaterThanOrEqual(1);
    asOpB();
    const other = await first(api.evidence.listForParent({ parentType: "incident", parentId: f.incidentA }));
    expect(other).toEqual([]);
  });

  test("getUrl: authorized caller gets a signed URL; cross-tenant caller NOT_FOUND", async () => {
    asOpA();
    const url = await api.evidence.getUrl(f.evidenceA);
    expect(url).toContain("bridge.local/sign/evidence/");
    asOpB();
    await expectError(() => api.evidence.getUrl(f.evidenceA), "NOT_FOUND");
  });

  test("storageFootprint: admin-only; operator FORBIDDEN (swallowed + logged by live())", async () => {
    asOpA();
    const denied = await withCapturedErrors(() => first(api.evidence.storageFootprint()));
    expect(denied).toBeUndefined();
    expect(lastCapturedErrors.some((m) => m.includes("FORBIDDEN"))).toBe(true);
    asAdmin();
    const fp = await first(api.evidence.storageFootprint());
    expect(fp!.count).toBeGreaterThanOrEqual(2);
  });
});

// ===========================================================================
// 7. Seed — admin-only, refuses on non-empty database.
// ===========================================================================

describe("seed", () => {
  test("seedIfEmpty: admin-only (operator FORBIDDEN) and refuses a non-empty database", async () => {
    asOpA();
    await expectError(() => api.seed.seedIfEmpty(), "FORBIDDEN");
    asAdmin();
    const out = await api.seed.seedIfEmpty();
    expect(out).toEqual({ seeded: false, reason: "not_empty" });
  });
});

// ===========================================================================
// 8. ensureProfileDoc — idempotent profile ensure.
// ===========================================================================

describe("ensureProfileDoc", () => {
  test("idempotent: safe to call twice", async () => {
    asOpA();
    await ensureProfileDoc();
    await ensureProfileDoc();
    const rows = await adminSql(`select count(*) as n from public.profiles where id = '${f.opA}'`);
    expect(Number(rows[0].n)).toBe(1);
  });
});

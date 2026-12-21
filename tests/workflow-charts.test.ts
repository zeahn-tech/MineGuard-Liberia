import { describe, expect, test } from "bun:test";
import {
  alertSeverityCounts, alertStatusCounts, alertsByWeek, assignmentStateCounts, assignmentTurnaround,
  inspectionOutcomeCounts, sitePositionCheckCounts, siteRequestStatusCounts, turnaroundBuckets,
} from "../src/lib/workflow-charts";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 12);
const val = (rows: { key: string; value: number }[], k: string) => rows.find((r) => r.key === k)?.value;

describe("assignmentStateCounts", () => {
  test("an open assignment past its due date is overdue, not open", () => {
    const rows = assignmentStateCounts(
      [
        { status: "open", dueAt: NOW + DAY },
        { status: "open", dueAt: NOW - DAY },
        { status: "completed", dueAt: NOW - 5 * DAY },
        { status: "cancelled", dueAt: NOW - 5 * DAY },
      ],
      NOW,
    );
    expect(val(rows, "open")).toBe(1);
    expect(val(rows, "overdue")).toBe(1);
    expect(val(rows, "completed")).toBe(1);
    expect(val(rows, "cancelled")).toBe(1);
  });
  test("zero-count states are kept so the scale is honest", () => {
    expect(assignmentStateCounts([], NOW).map((r) => r.value)).toEqual([0, 0, 0, 0]);
  });
});

describe("inspectionOutcomeCounts", () => {
  test("counts each status and the revisions separately", () => {
    const rows = inspectionOutcomeCounts([
      { status: "approved" }, { status: "rejected" }, { status: "approved", revisionNumber: 2 }, { status: "draft", revisionNumber: 1 },
    ]);
    expect(val(rows, "approved")).toBe(2);
    expect(val(rows, "rejected")).toBe(1);
    expect(val(rows, "draft")).toBe(1);
    expect(val(rows, "revisions")).toBe(1);
  });
});

describe("assignment turnaround", () => {
  const a = (days: number) => ({ status: "completed" as const, createdAt: NOW - days * DAY, completedAt: NOW });
  test("average and median over completed assignments only", () => {
    const t = assignmentTurnaround([a(1), a(3), a(8), { status: "open", createdAt: NOW - 50 * DAY }]);
    expect(t.count).toBe(3);
    expect(t.medianDays).toBe(3);
    expect(t.averageDays).toBe(4);
  });
  test("no completed assignments gives nulls, and ignores completion before creation", () => {
    expect(assignmentTurnaround([{ status: "completed", createdAt: NOW, completedAt: NOW - DAY }])).toEqual({ count: 0, averageDays: null, medianDays: null });
  });
  test("buckets", () => {
    const b = turnaroundBuckets([a(0.2), a(2), a(5), a(10), a(30)]);
    expect(b.map((r) => r.value)).toEqual([1, 1, 1, 1, 1]);
  });
});

describe("alerts", () => {
  const al = (severity: "advisory" | "warning" | "critical", status: "draft" | "active" | "resolved" | "cancelled", ageDays: number) =>
    ({ severity, status, created_at: new Date(NOW - ageDays * DAY).toISOString() });
  const alerts = [al("critical", "active", 1), al("warning", "resolved", 10), al("advisory", "draft", 100)];
  test("severity and status counts", () => {
    expect(val(alertSeverityCounts(alerts), "critical")).toBe(1);
    expect(val(alertStatusCounts(alerts), "resolved")).toBe(1);
    expect(val(alertStatusCounts(alerts), "cancelled")).toBe(0);
  });
  test("weekly series covers 8 weeks, drops older and future alerts", () => {
    const w = alertsByWeek([...alerts, al("critical", "active", -3)], NOW);
    expect(w).toHaveLength(8);
    expect(w.reduce((n, x) => n + x.critical + x.warning + x.advisory, 0)).toBe(2);
    expect(w[7].critical).toBe(1);
  });
});

describe("site requests", () => {
  test("status counts and position check, missing check = unknown", () => {
    const reqs = [
      { status: "pending" as const, positionCheck: "match" as const },
      { status: "approved" as const, positionCheck: "mismatch" as const },
      { status: "rejected" as const },
    ];
    const s = siteRequestStatusCounts(reqs);
    expect(val(s, "pending")).toBe(1);
    expect(val(s, "cancelled")).toBe(0);
    const p = sitePositionCheckCounts(reqs);
    expect(val(p, "match")).toBe(1);
    expect(val(p, "mismatch")).toBe(1);
    expect(val(p, "unknown")).toBe(1);
  });
});

import { jsaApprovalRoute, jsaStatusCounts } from "../src/lib/workflow-charts";
describe("jsa", () => {
  const j = [
    { status: "approved" as const, auto_approved: true },
    { status: "approved" as const },
    { status: "submitted" as const },
    { status: "rejected" as const },
  ];
  test("status counts keep every state", () => {
    expect(jsaStatusCounts(j).map((r) => r.value)).toEqual([0, 1, 2, 1]);
  });
  test("approval route splits automatic from reviewed", () => {
    const r = jsaApprovalRoute(j);
    expect(val(r, "auto")).toBe(1);
    expect(val(r, "reviewed")).toBe(1);
  });
});

import { parsePushAdoption, pushReachSlices } from "../src/lib/workflow-charts";
describe("push adoption", () => {
  test("parser rejects anything unexpected", () => {
    expect(parsePushAdoption(null)).toBeNull();
    expect(parsePushAdoption({ users: "x" })).toBeNull();
    expect(parsePushAdoption({ users: 10, reachable_users: 4, signed_in_users: 3, signed_out_only_users: 1, personal_devices: 2, shared_devices: 3 }))
      .toEqual({ users: 10, reachableUsers: 4, signedInUsers: 3, signedOutOnlyUsers: 1, personalDevices: 2, sharedDevices: 3 });
  });
  test("slices always add up to the number of accounts, never negative", () => {
    const s = pushReachSlices({ users: 10, reachableUsers: 4, signedInUsers: 3, signedOutOnlyUsers: 1, personalDevices: 0, sharedDevices: 0 });
    expect(s.map((r) => r.value)).toEqual([3, 1, 6]);
    const odd = pushReachSlices({ users: 2, reachableUsers: 9, signedInUsers: 9, signedOutOnlyUsers: 9, personalDevices: 0, sharedDevices: 0 });
    expect(odd.reduce((n, r) => n + r.value, 0)).toBe(2);
  });
});

import { parsePushByType, pushTotalsFromTypes, pushTypeRows, showDeviceTrustChart } from "../src/lib/workflow-charts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
describe("push reach by account type (0117)", () => {
  const raw = {
    ministry: { accounts: 4, signed_in: 3, signed_out_only: 1 },
    company: { accounts: 6, signed_in: 2, signed_out_only: 1 },
    public: { accounts: 4, signed_in: 0, signed_out_only: 0 },
  };
  test("the parser rejects anything unexpected, so the single chart is shown instead", () => {
    expect(parsePushByType(null)).toBeUndefined();
    expect(parsePushByType({})).toBeUndefined();
    expect(parsePushByType({ ...raw, public: { accounts: "x" } })).toBeUndefined();
    expect(parsePushByType({ ministry: raw.ministry, company: raw.company })).toBeUndefined();
  });
  test("rows add up to each type's accounts, never negative, even when the counts disagree", () => {
    const t = parsePushByType(raw)!;
    expect(pushTypeRows(t).map((r) => [r.key, r.accounts, r.signedIn, r.signedOutOnly, r.notReachable])).toEqual([
      ["ministry", 4, 3, 1, 0], ["company", 6, 2, 1, 3], ["public", 4, 0, 0, 4],
    ]);
    const odd = parsePushByType({ ...raw, ministry: { accounts: 2, signed_in: 9, signed_out_only: 9 } })!;
    const r = pushTypeRows(odd)[0];
    expect(r.signedIn + r.signedOutOnly + r.notReachable).toBe(2);
    expect(r.notReachable).toBeGreaterThanOrEqual(0);
  });
  test("a type with no accounts is left out of the bars, and the totals add the three types together", () => {
    const t = parsePushByType({ ...raw, public: { accounts: 0, signed_in: 0, signed_out_only: 0 } })!;
    expect(pushTypeRows(t).map((r) => r.key)).toEqual(["ministry", "company"]);
    expect(pushTotalsFromTypes(parsePushByType(raw)!)).toEqual({ users: 14, signedIn: 5, signedOutOnly: 2 });
  });
  test("the device-trust chart shows only when at least one device is shared", () => {
    expect(showDeviceTrustChart({ sharedDevices: 0 })).toBe(false);
    expect(showDeviceTrustChart({ sharedDevices: 1 })).toBe(true);
  });
  test("source contracts: the screen asks for the split separately and works without it; the database gates it to administrators", () => {
    const root = join(import.meta.dir, "..");
    const backend = readFileSync(join(root, "src/lib/backend.ts"), "utf8");
    expect(backend).toContain('supabase.rpc("mg_push_adoption_by_type")');
    expect(backend).toContain("if (summary && !split.error) summary.byType");
    const sql = readFileSync(join(root, "supabase/migrations/0117_push_adoption_by_account_type.sql"), "utf8");
    expect(sql).toContain("if not public.mg_is_admin() then raise exception 'FORBIDDEN");
    expect(sql).toContain("revoke all on function public.mg_push_adoption_by_type() from public, anon;");
    const chart = readFileSync(join(root, "src/components/WorkflowCharts.tsx"), "utf8");
    expect(chart).toContain("showDeviceTrustChart(summary) && (");
    expect(chart).toContain("Reach by account type");
  });
});

import { noticeReadRows } from "../src/lib/workflow-charts";
describe("notice read rate", () => {
  const n = (id: string, recipientCount: number, readCount: number, sentAt: number, title = "T") => ({ id, title, recipientCount, readCount, sentAt });
  test("newest first, percent rounded, clamped, notices without recipients skipped", () => {
    const rows = noticeReadRows([n("a", 3, 1, 1), n("b", 0, 0, 5), n("c", 4, 9, 3), n("d", 10, 8, 2)]);
    expect(rows.map((r) => r.key)).toEqual(["c", "d", "a"]);
    expect(rows.map((r) => r.value)).toEqual([100, 80, 33]);
  });
  test("long titles are shortened and the list is capped", () => {
    const many = Array.from({ length: 12 }, (_, i) => n(String(i), 2, 1, i, "x".repeat(40)));
    const rows = noticeReadRows(many);
    expect(rows).toHaveLength(8);
    expect(rows[0].label.length).toBeLessThanOrEqual(28);
  });
});

import { alertPushRows, alertResponseSlices, auditByDay, auditTopActions, companyStatusCounts } from "../src/lib/workflow-charts";
describe("alert delivery", () => {
  const c = { audience: 10, acknowledged_current: 4, acknowledged_earlier_revision: 2, push_service_accepted: 7, push_queued: 1, push_failed_or_expired: 1, no_push_subscription: 1 };
  test("response parts add up to the audience", () => {
    expect(alertResponseSlices(c).map((r) => r.value)).toEqual([4, 2, 4]);
  });
  test("inconsistent counts are clamped, never negative", () => {
    const r = alertResponseSlices({ ...c, acknowledged_current: 20, acknowledged_earlier_revision: 5 });
    expect(r.map((x) => x.value)).toEqual([10, 0, 0]);
  });
  test("push rows default signed-out to zero", () => {
    expect(val(alertPushRows(c), "signedOut")).toBe(0);
    expect(val(alertPushRows({ ...c, push_signed_out: 3 }), "signedOut")).toBe(3);
  });
});
describe("audit and companies", () => {
  test("per-day series is 14 long, counts today and drops older and future entries", () => {
    const d = auditByDay([{ createdAt: NOW }, { createdAt: NOW - DAY }, { createdAt: NOW - 30 * DAY }, { createdAt: NOW + DAY }], NOW + 1000);
    expect(d).toHaveLength(14);
    expect(d[13].entries).toBe(1);
    expect(d[12].entries).toBe(1);
    expect(d.reduce((n, x) => n + x.entries, 0)).toBe(2);
  });
  test("top actions ranked, ties by name, capped", () => {
    const r = auditTopActions([{ action: "b.x" }, { action: "a.y" }, { action: "b.x" }, { action: "c" }], 2);
    expect(r.map((x) => x.key)).toEqual(["b.x", "a.y"]);
    expect(r[0].label).toBe("B x");
  });
  test("company status counts keep every state", () => {
    expect(companyStatusCounts([{ status: "approved" }, { status: "suspended" }]).map((r) => r.value)).toEqual([0, 1, 1, 0]);
  });
});

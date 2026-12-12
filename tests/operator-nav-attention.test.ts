// Company (operator) menu badges: pure rules, the SQL contract (migration 0094) and the wiring.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  EMPTY_OPERATOR_ATTENTION,
  OPERATOR_ATTENTION_BY_ROUTE,
  OPERATOR_ATTENTION_KEYS,
  operatorCountForRoute,
  operatorTotalForRoutes,
  parseOperatorAttention,
} from "../src/lib/nav-attention";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");
const code = (p: string) => read(p).replace(/--.*$/gm, "");

describe("parseOperatorAttention", () => {
  test("malformed input becomes a complete set of zeros", () => {
    for (const bad of [null, undefined, "x", 4, [], {}]) expect(parseOperatorAttention(bad)).toEqual(EMPTY_OPERATOR_ATTENTION);
  });
  test("whole positive numbers only; unknown keys dropped", () => {
    const c = parseOperatorAttention({ team: "2", findings: 1.8, emergency: -4, voice_review: "x", extra: 9 });
    expect(c.team).toBe(2);
    expect(c.findings).toBe(1);
    expect(c.emergency).toBe(0);
    expect(c.voice_review).toBe(0);
    expect(Object.keys(c).sort()).toEqual([...OPERATOR_ATTENTION_KEYS].sort());
  });
});

describe("route mapping", () => {
  const counts = parseOperatorAttention({ team: 2, corrective_actions: 4, emergency: 1 });
  test("rows show their own count; others none", () => {
    expect(operatorCountForRoute(counts, "/operate/team")).toBe(2);
    expect(operatorCountForRoute(counts, "/operate/corrective-actions")).toBe(4);
    expect(operatorCountForRoute(counts, "/operate/sites")).toBe(0);
    expect(operatorCountForRoute(undefined, "/operate/team")).toBe(0);
  });
  test("total counts only rows present in the menu (role-hidden rows add nothing)", () => {
    expect(operatorTotalForRoutes(counts, ["/operate/team", "/operate/sites"])).toBe(2);
    expect(operatorTotalForRoutes(counts, ["/operate/sites"])).toBe(0);
  });
  test("every mapped route is a real row of the company menu", () => {
    const layout = read("src/pages/operate/OperatorLayout.tsx");
    for (const to of Object.keys(OPERATOR_ATTENTION_BY_ROUTE)) expect(layout).toContain(`to: "${to}"`);
  });
});

describe("migration 0094 contract", () => {
  const sql = code("supabase/migrations/0094_operator_nav_attention_counts.sql");
  test("runs as the caller, closed to anonymous, answers only for company accounts", () => {
    const main = sql.slice(sql.indexOf("create or replace function public.mg_operator_nav_attention_counts"));
    expect(main).toContain("security invoker");
    expect(main).not.toMatch(/security definer/i);
    expect(sql).toContain("revoke all on function public.mg_operator_nav_attention_counts() from public, anon");
    expect(sql).toContain("grant execute on function public.mg_operator_nav_attention_counts() to authenticated");
    expect(sql).toContain("auth.uid() is null");
    expect(sql).toContain("<> 'operator'");
  });
  test("returns every key the client reads", () => {
    for (const k of OPERATOR_ATTENTION_KEYS) expect(sql).toContain(`'${k}'`);
  });
  test("team count needs an active company-admin row of the caller, inline (no privileged helper)", () => {
    expect(sql).toContain("a.org_role = 'company_admin'");
    expect(sql).toContain("a.user_id = auth.uid()");
    expect(sql).toContain("m.user_id <> auth.uid()");
    expect(sql).not.toContain("mg_is_company_admin(");
  });
  test("worker-voice rows are counted through their own policy and not published to realtime", () => {
    expect(sql).not.toMatch(/publication/);
  });
  test("site-request decisions clear per person via nav_seen, and old decisions are not counted", () => {
    expect(sql).toContain("r.status in ('approved','rejected')");
    expect(sql).toContain("r.decided_at >");
    expect(sql).toContain("s.user_id = auth.uid() and s.key = 'operator_site_requests'");
    expect(sql).toContain("timestamptz '2026-12-12 00:00:00+00'");
  });
  test("nav_seen is row-level secured, own rows only, closed to anonymous, key allow-listed", () => {
    expect(sql).toContain("alter table public.nav_seen enable row level security");
    expect(sql).toContain("revoke all on table public.nav_seen from public, anon");
    expect((sql.match(/user_id = auth\.uid\(\)/g) ?? []).length).toBeGreaterThanOrEqual(4);
    expect(sql).toContain("check (key in ('operator_site_requests'))");
  });
  test("Ministry requests are counted by a one-number definer helper for the caller's own company only", () => {
    const helper = sql.slice(sql.indexOf("mg_operator_open_ministry_requests()\nreturns integer"), sql.indexOf("create or replace function public.mg_operator_nav_attention_counts"));
    expect(helper).toContain("security definer");
    expect(helper).toContain("a.org_role = 'company_admin'");
    expect(helper).toContain("a.user_id = auth.uid()");
    expect(helper).toContain("q.status = 'open'");
    expect(sql).toContain("revoke all on function public.mg_operator_open_ministry_requests() from public, anon");
  });
  test("the migration number is not shared with another migration", () => {
    const { readdirSync } = require("node:fs");
    const nums = (readdirSync(join(root, "supabase/migrations")) as string[]).map((f) => f.slice(0, 4));
    expect(nums.filter((n) => n === "0094").length).toBe(1);
  });
  test("has a rollback", () => {
    expect(read("supabase/maintenance/rollback_0094_operator_nav_attention_counts.sql")).toContain(
      "drop function if exists public.mg_operator_nav_attention_counts()",
    );
  });
});

describe("wiring", () => {
  const layout = read("src/pages/operate/OperatorLayout.tsx");
  test("sidebar and mobile drawer both receive the counts", () => {
    expect((layout.match(/counts=\{attentionQ\}/g) ?? []).length).toBe(2);
  });
  test("opening the Site requests page marks it seen once per visit", () => {
    const page = read("src/pages/operate/OperatorSiteRequests.tsx");
    expect(page).toContain("api.navAttention.markSeen");
    expect(page).toContain("markedRef");
  });
  test("badge is white on red, regular weight", () => {
    const i = layout.indexOf('data-testid="nav-badge"');
    const near = layout.slice(i, i + 400);
    expect(near).toContain("bg-red-600");
    expect(near).toContain("text-white");
    expect(near).not.toMatch(/font-(semi)?bold/);
  });
  test("the query watches the tables behind the badges", () => {
    const be = read("src/lib/backend.ts");
    const block = be.slice(be.indexOf("operatorCounts: () =>"), be.indexOf("    counts: () =>"));
    for (const t of ["organization_members", "findings", "corrective_actions", "emergency_alerts"]) expect(block).toContain(`"${t}"`);
  });
});

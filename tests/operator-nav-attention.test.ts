// Company (operator) menu badges: pure rules, the SQL contract (migration 0093) and the wiring.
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

describe("migration 0093 contract", () => {
  const sql = code("supabase/migrations/0093_operator_nav_attention_counts.sql");
  test("runs as the caller, closed to anonymous, answers only for company accounts", () => {
    expect(sql).toContain("security invoker");
    expect(sql).not.toMatch(/security definer/i);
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
  test("has a rollback", () => {
    expect(read("supabase/maintenance/rollback_0093_operator_nav_attention_counts.sql")).toContain(
      "drop function if exists public.mg_operator_nav_attention_counts()",
    );
  });
});

describe("wiring", () => {
  const layout = read("src/pages/operate/OperatorLayout.tsx");
  test("sidebar and mobile drawer both receive the counts", () => {
    expect((layout.match(/counts=\{attentionQ\}/g) ?? []).length).toBe(2);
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

// Menu "needs attention" badges: the pure rules, the SQL contract (migration 0092) and the wiring into both menus.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  BADGE_CAP,
  EMPTY_NAV_ATTENTION,
  NAV_ATTENTION_BY_ROUTE,
  NAV_ATTENTION_KEYS,
  badgeLabel,
  countForRoute,
  formatBadge,
  parseNavAttention,
  totalForRoutes,
} from "../src/lib/nav-attention";

const root = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("formatBadge", () => {
  test("hidden at zero, the number up to 99, then 99+", () => {
    for (const n of [0, -3, NaN, Infinity]) expect(formatBadge(n)).toBe("");
    expect(formatBadge(1)).toBe("1");
    expect(formatBadge(BADGE_CAP)).toBe("99");
    expect(formatBadge(BADGE_CAP + 1)).toBe("99+");
    expect(formatBadge(4000)).toBe("99+");
  });
  test("screen-reader label says how many are waiting", () => {
    expect(badgeLabel(0)).toBe("");
    expect(badgeLabel(3)).toBe("3 waiting");
    expect(badgeLabel(250)).toBe("more than 99 waiting");
  });
});

describe("parseNavAttention", () => {
  test("anything malformed becomes a complete set of zeros", () => {
    for (const bad of [null, undefined, "x", 7, [], {}]) expect(parseNavAttention(bad)).toEqual(EMPTY_NAV_ATTENTION);
  });
  test("keeps whole positive numbers, floors, clamps negatives, drops unknown keys", () => {
    const c = parseNavAttention({ site_requests: "3", incidents: 2.9, emergency: -1, companies: "abc", hacker: 9 });
    expect(c.site_requests).toBe(3);
    expect(c.incidents).toBe(2);
    expect(c.emergency).toBe(0);
    expect(c.companies).toBe(0);
    expect("hacker" in c).toBe(false);
    expect(Object.keys(c).sort()).toEqual([...NAV_ATTENTION_KEYS].sort());
  });
});

describe("route mapping", () => {
  const counts = parseNavAttention({ site_requests: 3, incidents: 5, emergency: 1 });
  test("a row shows its own count; unmapped rows show none", () => {
    expect(countForRoute(counts, "/portal/site-requests")).toBe(3);
    expect(countForRoute(counts, "/portal/incidents")).toBe(5);
    expect(countForRoute(counts, "/portal/map")).toBe(0);
    expect(countForRoute(undefined, "/portal/incidents")).toBe(0);
  });
  test("the menu-button total only counts rows that are in the menu", () => {
    expect(totalForRoutes(counts, ["/portal/site-requests", "/portal/map"])).toBe(3);
    expect(totalForRoutes(counts, Object.keys(NAV_ATTENTION_BY_ROUTE))).toBe(9);
  });
  test("every mapped route is a real menu row in the staff portal", () => {
    const layout = read("src/pages/PortalLayout.tsx");
    for (const to of Object.keys(NAV_ATTENTION_BY_ROUTE)) expect(layout).toContain(`to: "${to}"`);
  });
});

describe("migration 0092 contract", () => {
  const sql = read("supabase/migrations/0092_nav_attention_counts.sql");
  test("runs as the caller (their RLS scopes every count) and is closed to anonymous callers", () => {
    expect(sql).toContain("security invoker");
    expect(sql.replace(/--.*$/gm, "")).not.toMatch(/security definer/i);
    expect(sql).toContain("revoke all on function public.mg_nav_attention_counts() from public, anon");
    expect(sql).toContain("grant execute on function public.mg_nav_attention_counts() to authenticated");
    expect(sql).toContain("auth.uid() is null");
  });
  test("returns every key the client reads, and no record content", () => {
    for (const k of NAV_ATTENTION_KEYS) expect(sql).toContain(`'${k}'`);
    expect(sql.replace(/--.*$/gm, "")).not.toMatch(/select\s+(id|description|message|name)\b/i);
  });
  test("review-only counts are gated to reviewers; the company count to administrators", () => {
    const body = sql.replace(/--.*$/gm, "");
    expect((body.match(/mg_is_reviewer\(\)/g) ?? []).length).toBeGreaterThanOrEqual(4);
    expect(body).toContain("when public.mg_is_admin()");
  });
  test("confidential worker-voice rows are not added to realtime", () => {
    const body = sql.replace(/--.*$/gm, "");
    expect(body).toContain("'site_registration_requests', 'public_feedback'");
    expect(body).not.toMatch(/array\[[^\]]*ministry_voice/);
  });
  test("has a rollback", () => {
    expect(read("supabase/maintenance/rollback_0092_nav_attention_counts.sql")).toContain("drop function if exists public.mg_nav_attention_counts()");
  });
});

describe("wiring", () => {
  const layout = read("src/pages/PortalLayout.tsx");
  test("both the desktop sidebar and the mobile drawer receive the counts", () => {
    expect((layout.match(/counts=\{attentionQ\}/g) ?? []).length).toBe(2);
  });
  test("the badge is white on red, regular weight, and capped", () => {
    expect(layout).toContain("bg-red-600");
    expect(layout).toContain("text-white");
    expect(layout).not.toMatch(/data-testid="nav-badge"[\s\S]{0,400}font-(semi)?bold/);
  });
  test("the query watches the tables behind the badges", () => {
    const be = read("src/lib/backend.ts");
    const block = be.slice(be.indexOf("navAttention: {"), be.indexOf("siteRequests: {"));
    for (const t of ["site_registration_requests", "organizations", "emergency_alerts", "incidents", "corrective_actions"]) expect(block).toContain(`"${t}"`);
  });
});

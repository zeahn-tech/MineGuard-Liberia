// ---------------------------------------------------------------------------
// ROUTE INTEGRITY — structural and access-control checks on the real route tree.
//
// The tree is read with the TypeScript compiler API (tests/helpers/route-model.ts,
// proven by tests/route-model.test.ts), so these checks understand nesting,
// pathless layouts, index routes, inherited <RequireX> guards and layouts that
// guard their own <Outlet/>. They do not grep source text.
//
// What this protects against, in order of how often it happens when several
// people work in parallel:
//   • a bad merge silently dropping or duplicating a route;
//   • a new route added without a guard (private by default: see public-routes.json);
//   • a guard lost when a route is moved or re-nested;
//   • a staff page reachable from the operator portal, or the reverse;
//   • a page registered but never routed, or routed but missing.
//
// When this test fails on your PR it is describing a real change in what the
// app exposes. docs/collaboration.md says what to edit for each case.
// ---------------------------------------------------------------------------
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildRouteModel, isUnder, moduleProvides, routeKey, type ModelOptions, type ModelRoute } from "./helpers/route-model";

const ROOT = join(import.meta.dir, "..");
const SRC = join(ROOT, "src");
const opts: ModelOptions = {
  entry: join(SRC, "main.tsx"),
  srcRoot: SRC,
  registry: join(SRC, "routes", "pages.ts"),
  read: (p) => {
    try {
      return readFileSync(p, "utf8");
    } catch {
      return undefined;
    }
  },
};
const model = buildRouteModel(opts);
const routes = model.routes;
const addressable = routes.filter((r) => r.fullPath !== null);
const fixture = <T,>(name: string): T => JSON.parse(readFileSync(join(import.meta.dir, "fixtures", name), "utf8")) as T;
const label = (r: ModelRoute) => `${routeKey(r)}  (${r.file.replace(SRC + "/", "src/")}:${r.line})`;

/** Areas whose guards are fixed by policy, whatever any allow-list says. Outermost guard first. */
const ZONES: { prefix: string; guards: string[]; who: string }[] = [
  { prefix: "/portal", guards: ["RequireStaff"], who: "Ministry staff" },
  { prefix: "/portal/templates", guards: ["RequireStaff", "RequireAdmin"], who: "administrators" },
  { prefix: "/operate", guards: ["RequireOperator"], who: "company operators" },
  { prefix: "/registry", guards: ["RequireRegistrar"], who: "registrars" },
  { prefix: "/account", guards: ["RequirePublicAccount"], who: "verified public accounts" },
];

/** Pages that belong to one portal only. They may never be routed anywhere else. */
const STAFF_ONLY = [
  "PortalLayout", "CommandCenter", "NationalMap", "Audit", "Inspections", "InspectionsLocal", "InspectionDetail",
  "Environment", "Community", "Boundaries", "RiskConfig", "AdminUsers", "ContentAdmin", "Oversight", "FeedbackInbox",
  "TemplateList", "TemplateEditor",
];
/** Registered pages that are intentionally not routed from main/routes (none today). */
const ALLOW_UNROUTED: string[] = [];

describe("the model understands the real route tree", () => {
  test("every route, import and lazy page resolves (no unexplained constructs)", () => {
    expect(model.problems).toEqual([]);
  });
  test("it found the whole app, not a fragment of it", () => {
    expect(routes.length).toBeGreaterThan(60);
    expect(model.registry.size).toBeGreaterThan(60);
    for (const z of ZONES) expect(addressable.some((r) => isUnder(z.prefix, r.fullPath!)), `no routes under ${z.prefix}`).toBe(true);
  });
});

describe("duplicates and registration", () => {
  test("no URL pattern is registered twice", () => {
    const seen = new Map<string, ModelRoute>();
    const dup: string[] = [];
    for (const r of addressable) {
      const k = routeKey(r)!;
      const prev = seen.get(k);
      if (prev) dup.push(`${k}\n    first:  ${label(prev)}\n    again:  ${label(r)}`);
      else seen.set(k, r);
    }
    expect(dup, `Duplicate routes (the second one can never match):\n  ${dup.join("\n  ")}`).toEqual([]);
  });

  test("every routed component exists: imported, registered, and its page file exports it", () => {
    const bad: string[] = [];
    for (const r of routes) {
      if (r.hasElement && r.components.length === 0) bad.push(`${label(r)} renders no component`);
      for (const c of r.components) {
        if (c.external) continue;
        if (!c.file) bad.push(`${label(r)} → <${c.name}> does not resolve to a file`);
        else if (c.exportName && !moduleProvides(opts, c.file, c.exportName)) bad.push(`${label(r)} → <${c.name}>: ${c.file.replace(SRC + "/", "src/")} has no export "${c.exportName}"`);
      }
    }
    expect(bad).toEqual([]);
  });

  test("every page in the registry is routed (no orphaned lazy pages)", () => {
    const used = new Set(routes.flatMap((r) => r.components.map((c) => c.name)));
    const orphans = [...model.registry.keys()].filter((n) => !used.has(n) && !ALLOW_UNROUTED.includes(n));
    expect(orphans, `Registered in src/routes/pages.ts but not used by any route: ${orphans.join(", ")}`).toEqual([]);
  });

  test("src/routes/pages.ts stays alphabetical (this is what keeps parallel edits from colliding)", () => {
    const names = [...model.registry.keys()];
    const sorted = [...names].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    const firstOff = names.findIndex((n, i) => n !== sorted[i]);
    expect(firstOff === -1 ? "" : `"${names[firstOff]}" is out of order; it belongs next to "${sorted[firstOff]}"`).toBe("");
  });
});

describe("accidental removal", () => {
  test("every route in tests/fixtures/required-routes.json still exists", () => {
    const required = fixture<string[]>("required-routes.json");
    const have = new Set(addressable.map((r) => routeKey(r)!));
    const missing = required.filter((k) => !have.has(k));
    expect(
      missing,
      `These routes disappeared. If you removed them on purpose, delete the same lines from tests/fixtures/required-routes.json in this PR; otherwise a merge or refactor dropped them:\n  ${missing.join("\n  ")}`,
    ).toEqual([]);
  });
  test("the manifest is well formed (sorted, unique, absolute)", () => {
    const required = fixture<string[]>("required-routes.json");
    expect(new Set(required).size).toBe(required.length);
    expect(required.every((k) => k.startsWith("/"))).toBe(true);
    expect([...required].sort()).toEqual(required);
  });
});

describe("catch-all", () => {
  test("exactly one '*' route exists at the top level and it is last", () => {
    const stars = model.topLevel.filter((r) => r.rawPath === "*");
    expect(stars.length).toBe(1);
    expect(model.topLevel[model.topLevel.length - 1].rawPath).toBe("*");
    expect(addressable.filter((r) => r.rawPath === "*" && r.depth > 0).map(label)).toEqual([]);
  });
});

describe("guards", () => {
  const guardNames = [...new Set(routes.flatMap((r) => r.guards))];
  test("every guard used is a real export of RequireAuth", () => {
    for (const g of guardNames) expect(moduleProvides(opts, join(SRC, "components", "RequireAuth.tsx"), g), `${g} is not exported from RequireAuth.tsx`).toBe(true);
  });

  test("private by default: an unguarded route must be on the public allow-list", () => {
    const pub = fixture<{ exact: { path: string; reason: string }[]; prefixes: { prefix: string; reason: string }[] }>("public-routes.json");
    const exact = new Set(pub.exact.map((e) => e.path));
    const open = addressable.filter((r) => r.hasElement && r.guards.length === 0);
    const unlisted = open.filter((r) => {
      const p = r.fullPath!.replace(/:[A-Za-z0-9_]+/g, ":");
      return !exact.has(p) && !pub.prefixes.some((x) => isUnder(x.prefix, p));
    });
    expect(
      unlisted.map(label),
      "These routes have no <RequireX> guard and are not in tests/fixtures/public-routes.json. Wrap them in the right guard, or, if they really are public, add an entry with a reason.",
    ).toEqual([]);
  });

  test("the allow-list is honest: every entry has a reason, and none can open a protected area", () => {
    const pub = fixture<{ exact: { path: string; reason: string }[]; prefixes: { prefix: string; reason: string }[] }>("public-routes.json");
    for (const e of pub.exact) expect(e.reason?.trim().length, `public route ${e.path} needs a reason`).toBeGreaterThan(10);
    for (const e of pub.prefixes) expect(e.reason?.trim().length, `public prefix ${e.prefix} needs a reason`).toBeGreaterThan(10);
    for (const z of ZONES.filter((z) => z.prefix !== "/portal/templates")) {
      for (const e of pub.exact) expect(isUnder(z.prefix, e.path), `${e.path} is inside ${z.prefix}, which is never public`).toBe(false);
      for (const e of pub.prefixes) {
        expect(isUnder(z.prefix, e.prefix) || isUnder(e.prefix, z.prefix), `prefix ${e.prefix} overlaps ${z.prefix}, which is never public`).toBe(false);
      }
    }
  });

  for (const z of ZONES) {
    test(`everything under ${z.prefix} is guarded for ${z.who} (${z.guards.join(" → ")})`, () => {
      const inZone = addressable.filter((r) => isUnder(z.prefix, r.fullPath!));
      const bad = inZone.filter((r) => {
        // the zone's guards must all be present, outermost first (a subsequence, other guards may sit between)
        let i = 0;
        for (const g of r.guards) if (g === z.guards[i]) i++;
        return i < z.guards.length;
      });
      expect(bad.map((r) => `${label(r)}  guards: [${r.guards.join(", ") || "none"}]`)).toEqual([]);
    });
  }

  test("an admin-only guard is never the outermost one (staff sign-in is checked first)", () => {
    const bad = routes.filter((r) => r.guards.includes("RequireAdmin") && r.guards.indexOf("RequireAdmin") === 0);
    expect(bad.map(label)).toEqual([]);
  });
});

describe("portal boundaries", () => {
  const under = (prefix: string) => addressable.filter((r) => isUnder(prefix, r.fullPath!));
  const names = (rs: ModelRoute[]) => new Set(rs.flatMap((r) => r.components.map((c) => c.name)));

  test("staff-only pages are routed only under /portal", () => {
    const outside = addressable.filter((r) => !isUnder("/portal", r.fullPath!) && r.components.some((c) => STAFF_ONLY.includes(c.name)));
    expect(outside.map((r) => `${label(r)} → ${r.components.filter((c) => STAFF_ONLY.includes(c.name)).map((c) => c.name).join(", ")}`)).toEqual([]);
  });

  test("operator pages are routed only under /operate (OperatorSecurity is also shared with /registry on purpose)", () => {
    const strays = addressable.filter((r) => {
      if (isUnder("/operate", r.fullPath!)) return false;
      return r.components.some((c) => /^Operator/.test(c.name) && !(c.name === "OperatorSecurity" && isUnder("/registry", r.fullPath!)));
    });
    expect(strays.map(label)).toEqual([]);
  });

  test("the registry layout is used only under /registry, and the staff shell is not shared with other portals", () => {
    expect(addressable.filter((r) => !isUnder("/registry", r.fullPath!) && r.components.some((c) => c.name === "RegistryLayout")).map(label)).toEqual([]);
    expect([...names(under("/operate"))].filter((n) => n === "PortalLayout")).toEqual([]);
    expect([...names(under("/portal"))].filter((n) => n === "OperatorLayout")).toEqual([]);
  });

  test("the operator shell really guards its own outlet (OperatorLayout → RequireOperator)", () => {
    const shell = addressable.find((r) => r.fullPath === "/operate" && !r.index);
    expect(shell?.layoutGuards).toEqual(["RequireOperator"]);
  });
});

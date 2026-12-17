// ---------------------------------------------------------------------------
// ROUTE MODEL SELF-TESTS — the parser behind tests/routes-integrity.test.ts is
// proven here on small in-memory projects, so the integrity checks can be
// trusted to understand React Router the way React Router does.
// ---------------------------------------------------------------------------
import { describe, expect, test } from "bun:test";
import { buildRouteModel, isUnder, joinPath, routeKey, type ModelRoute } from "./helpers/route-model";

const SRC = "/p/src";

function project(files: Record<string, string>, registry = true) {
  const read = (p: string) => files[p];
  return buildRouteModel({ entry: `${SRC}/main.tsx`, srcRoot: SRC, read, registry: registry ? `${SRC}/routes/pages.ts` : undefined });
}
const by = (routes: ModelRoute[]) => Object.fromEntries(routes.map((r) => [routeKey(r) ?? `(layout:${r.components.map((c) => c.name).join(",")})`, r]));

const PAGES = `
import { lazy } from "react";
export const Home = lazy(() => import("@/pages/Home"));
export const Inbox = lazy(() => import("@/pages/Inbox.tsx").then((m) => ({ default: m.InboxPage })));
export const Shell = lazy(() => import("@/pages/Shell"));
export const Admin = lazy(() => import("@/pages/Admin"));
`;
const PAGE_FILES = {
  [`${SRC}/pages/Home.tsx`]: "export default function Home(){return null}",
  [`${SRC}/pages/Inbox.tsx`]: "export function InboxPage(){return null}",
  [`${SRC}/pages/Shell.tsx`]: `import { Outlet } from "react-router";
    import { RequireOperator } from "@/components/RequireAuth";
    export default function Shell(){ return <RequireOperator><div><Outlet /></div></RequireOperator>; }`,
  [`${SRC}/pages/Admin.tsx`]: "export default function Admin(){return null}",
  [`${SRC}/routes/pages.ts`]: PAGES,
};

describe("path handling", () => {
  test("joins relative and absolute child paths and tidies slashes", () => {
    expect(joinPath("/portal", "sites/:id")).toBe("/portal/sites/:id");
    expect(joinPath("/portal", "/elsewhere")).toBe("/elsewhere");
    expect(joinPath("", "x")).toBe("/x");
    expect(joinPath("/a/", "b/")).toBe("/a/b");
  });
  test("param names are cosmetic in the route key; index routes are distinct", () => {
    expect(routeKey({ fullPath: "/x/:siteId", index: false })).toBe("/x/:");
    expect(routeKey({ fullPath: "/x/:id", index: false })).toBe("/x/:");
    expect(routeKey({ fullPath: "/x", index: true })).toBe("/x (index)");
    expect(routeKey({ fullPath: null, index: false })).toBeNull();
  });
  test("prefix matching is segment-aware", () => {
    expect(isUnder("/report", "/report")).toBe(true);
    expect(isUnder("/report", "/report/track")).toBe(true);
    expect(isUnder("/report", "/reports")).toBe(false);
  });
});

describe("route tree", () => {
  test("understands nesting, index, absolute children, params and the catch-all", () => {
    const m = project({
      ...PAGE_FILES,
      [`${SRC}/main.tsx`]: `
        import { Routes, Route } from "react-router";
        import { Home, Inbox } from "@/routes/pages";
        export const App = () => (
          <Routes>
            <Route path="/" element={<Home />} />
            <Route path="/box">
              <Route index element={<Inbox />} />
              <Route path=":id" element={<Inbox />} />
              <Route path="/abs" element={<Home />} />
            </Route>
            <Route path="*" element={<Home />} />
          </Routes>
        );`,
    });
    expect(m.problems).toEqual([]);
    const r = by(m.routes);
    expect(Object.keys(r).sort()).toEqual(["/", "/abs", "/box", "/box (index)", "/box/:", "/*"].sort());
    expect(r["/box"].hasChildren).toBe(true);
    expect(m.topLevel.map((x) => x.fullPath)).toEqual(["/", "/box", "/*"]);
  });

  test("a pathless layout nests and passes guards down but adds no URL segment", () => {
    const m = project({
      ...PAGE_FILES,
      [`${SRC}/main.tsx`]: `
        import { Routes, Route } from "react-router";
        import { RequireStaff, RequireAdmin } from "@/components/RequireAuth";
        import { Home, Shell, Admin } from "@/routes/pages";
        export const App = () => (
          <Routes>
            <Route element={<RequireStaff><Home /></RequireStaff>}>
              <Route path="/inside" element={<Home />} />
              <Route path="/admin-only" element={<RequireAdmin><Admin /></RequireAdmin>} />
            </Route>
            <Route path="/open" element={<Home />} />
          </Routes>
        );`,
    });
    expect(m.problems).toEqual([]);
    const r = by(m.routes);
    expect(r["/inside"].guards).toEqual(["RequireStaff"]);
    expect(r["/admin-only"].guards).toEqual(["RequireStaff", "RequireAdmin"]);
    expect(r["/open"].guards).toEqual([]);
    expect(m.routes.find((x) => x.fullPath === null)?.hasChildren).toBe(true);
  });

  test("a layout that guards its own <Outlet/> counts as a guard for its children", () => {
    const m = project({
      ...PAGE_FILES,
      [`${SRC}/main.tsx`]: `
        import { Routes, Route } from "react-router";
        import { Shell, Home } from "@/routes/pages";
        export const App = () => (
          <Routes>
            <Route path="/op" element={<Shell />}>
              <Route index element={<Home />} />
              <Route path="deep" element={<Home />} />
            </Route>
          </Routes>
        );`,
    });
    expect(m.problems).toEqual([]);
    const r = by(m.routes);
    expect(r["/op"].layoutGuards).toEqual(["RequireOperator"]);
    expect(r["/op (index)"].guards).toEqual(["RequireOperator"]);
    expect(r["/op/deep"].guards).toEqual(["RequireOperator"]);
  });

  test("follows a route tree kept in another module", () => {
    const m = project({
      ...PAGE_FILES,
      [`${SRC}/routes/staffRoutes.tsx`]: `
        import { Route } from "react-router";
        import { RequireStaff } from "@/components/RequireAuth";
        import { Home } from "./pages";
        export const staffRoutes = (
          <Route path="/portal" element={<RequireStaff><Home /></RequireStaff>}>
            <Route index element={<Home />} />
            <Route path="x" element={<Home />} />
          </Route>
        );`,
      [`${SRC}/main.tsx`]: `
        import { Routes } from "react-router";
        import { staffRoutes } from "@/routes/staffRoutes";
        export const App = () => (<Routes>{/* the portal */}{staffRoutes}</Routes>);`,
    });
    expect(m.problems).toEqual([]);
    const r = by(m.routes);
    expect(r["/portal/x"].guards).toEqual(["RequireStaff"]);
    expect(r["/portal"].file.endsWith("staffRoutes.tsx")).toBe(true);
  });

  test("a guard nested deeper inside the element is reported, not silently trusted", () => {
    const m = project({
      ...PAGE_FILES,
      [`${SRC}/main.tsx`]: `
        import { Routes, Route } from "react-router";
        import { RequireStaff } from "@/components/RequireAuth";
        import { Home } from "@/routes/pages";
        export const App = () => (<Routes><Route path="/x" element={<div><RequireStaff><Home /></RequireStaff></div>} /></Routes>);`,
    });
    expect(m.problems.join("\n")).toContain("nested inside the element");
    expect(by(m.routes)["/x"].guards).toEqual([]); // fails closed: counted as unguarded
  });
});

describe("broken references are reported", () => {
  const main = (body: string, imports = 'import { Home } from "@/routes/pages";') => `
    import { Routes, Route } from "react-router";
    ${imports}
    export const App = () => (<Routes>${body}</Routes>);`;

  test("a component that is not in the registry", () => {
    const m = project({ ...PAGE_FILES, [`${SRC}/main.tsx`]: main('<Route path="/x" element={<Ghost />} />', 'import { Ghost } from "@/routes/pages";') });
    expect(m.problems.join("\n")).toContain('does not export "Ghost"');
  });
  test("a component that is neither imported nor declared", () => {
    const m = project({ ...PAGE_FILES, [`${SRC}/main.tsx`]: main('<Route path="/x" element={<Nowhere />} />') });
    expect(m.problems.join("\n")).toContain("<Nowhere> is used in a route but is not imported or declared");
  });
  test("a lazy page whose file is missing, or lacks the named export", () => {
    const files: Record<string, string> = {
      ...PAGE_FILES,
      [`${SRC}/routes/pages.ts`]: `import { lazy } from "react";
        export const Gone = lazy(() => import("@/pages/Gone"));
        export const Wrong = lazy(() => import("@/pages/Home").then((m) => ({ default: m.NotThere })));`,
      [`${SRC}/main.tsx`]: main('<Route path="/a" element={<Gone />} /><Route path="/b" element={<Wrong />} />', 'import { Gone, Wrong } from "@/routes/pages";'),
    };
    const p = project(files).problems.join("\n");
    expect(p).toContain("Gone: lazy() imports a file that does not exist");
    expect(p).toContain('does not export "NotThere"');
  });
  test("things the model cannot understand are surfaced instead of skipped", () => {
    const m = project({ ...PAGE_FILES, [`${SRC}/main.tsx`]: main('<Route path={dynamic()} element={<Home />} /><Redirect to="/" />') });
    const p = m.problems.join("\n");
    expect(p).toContain("route path is not a plain string");
    expect(p).toContain("<Redirect> inside a route list");
  });
});

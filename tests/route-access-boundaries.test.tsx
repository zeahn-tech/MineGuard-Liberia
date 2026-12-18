// ---------------------------------------------------------------------------
// ACCESS BOUNDARIES — who can actually reach each part of the app.
//
// tests/routes-integrity.test.ts proves the right <RequireX> guards are attached
// to the right routes. This file proves those guards DO what the routes need:
// it reads every route's real guard chain from the route tree (so a route that
// loses or changes a guard changes its result here), then renders the REAL guard
// components (src/components/RequireAuth.tsx) in React over happy-dom, once per
// kind of person, and records whether the page rendered or where they were sent.
//
// Only the auth hook and the access-class query are stubbed (as in
// tests/guest-sign-in-access.test.tsx); the stubs are removed afterwards so they
// cannot leak into other test files. The database remains the real boundary; this
// guards the routing layer in front of it.
// ---------------------------------------------------------------------------
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement, type ComponentType, type ReactNode } from "react";
import type { Root } from "react-dom/client";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildRouteModel, isUnder, routeKey, type ModelRoute } from "./helpers/route-model";

type Persona = {
  isAuthenticated: boolean;
  isGuest: boolean;
  role: string | null;
  /** What api.account.accessClass would answer for this person. */
  accessClass: string;
};
const PERSONAS: Record<string, Persona> = {
  anonymous: { isAuthenticated: false, isGuest: false, role: null, accessClass: "anonymous_guest" },
  guest: { isAuthenticated: true, isGuest: true, role: null, accessClass: "anonymous_guest" },
  publicAccount: { isAuthenticated: true, isGuest: false, role: null, accessClass: "public_user" },
  restrictedPublicAccount: { isAuthenticated: true, isGuest: false, role: null, accessClass: "restricted" },
  unverifiedPublicAccount: { isAuthenticated: true, isGuest: false, role: null, accessClass: "public_user_unverified" },
  noRoleYet: { isAuthenticated: true, isGuest: false, role: null, accessClass: "none" },
  inspector: { isAuthenticated: true, isGuest: false, role: "inspector", accessClass: "staff" },
  supervisor: { isAuthenticated: true, isGuest: false, role: "supervisor", accessClass: "staff" },
  administrator: { isAuthenticated: true, isGuest: false, role: "admin", accessClass: "staff" },
  operator: { isAuthenticated: true, isGuest: false, role: "operator", accessClass: "company_member" },
  registrar: { isAuthenticated: true, isGuest: false, role: "registrar", accessClass: "staff" },
};
const ALL = Object.keys(PERSONAS);

/** Who may open pages behind each area's guards. This is the access policy, written out. */
const ZONE_AUDIENCE: { prefix: string; may: string[] }[] = [
  { prefix: "/portal/templates", may: ["administrator"] },
  { prefix: "/portal", may: ["inspector", "supervisor", "administrator"] },
  { prefix: "/operate", may: ["operator"] },
  { prefix: "/registry", may: ["registrar"] },
  { prefix: "/account", may: ["publicAccount", "restrictedPublicAccount"] },
];
const audienceFor = (path: string) => ZONE_AUDIENCE.find((z) => isUnder(z.prefix, path))?.may;

/* ----------------------------- stubs and harness ---------------------------- */

let current: Persona = PERSONAS.anonymous;

// Snapshot the REAL exports into plain objects BEFORE stubbing. A module namespace is a live view:
// once mock.module() patches the module, a captured namespace would hand the stub back when we
// "restore" it, and the stub would leak into every test file that runs later.
const realAuth = { ...(await import("../src/hooks/use-auth")) };
const realBackendReact = { ...(await import("../src/lib/backend-react")) };
const { api } = await import("../src/lib/backend");

mock.module("../src/hooks/use-auth", () => ({
  ...realAuth,
  useAuth: () => ({
    isLoading: false,
    isAuthenticated: current.isAuthenticated,
    isGuest: current.isGuest,
    user: current.isAuthenticated ? { role: current.role } : null,
    signIn: async () => {},
    signInEmail: async () => {},
    signUpEmail: async () => {},
    signInGuest: async () => {},
    signOut: async () => true,
    signOutNow: async () => {},
  }),
}));
mock.module("../src/lib/backend-react", () => ({
  ...realBackendReact,
  // accessClass answers for the persona; any other query (e.g. pending invitations) answers "nothing".
  useQuery: (fn: unknown, args?: unknown) => (args === "skip" ? undefined : fn === api.account.accessClass ? current.accessClass : []),
}));

let guards: Record<string, ComponentType<{ children?: ReactNode }>>;
let MemoryRouter: typeof import("react-router").MemoryRouter;
let Routes: typeof import("react-router").Routes;
let Route: typeof import("react-router").Route;
let root: Root;
let host: HTMLElement;

beforeAll(async () => {
  GlobalRegistrator.register();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = await import("react-dom/client");
  guards = (await import("../src/components/RequireAuth")) as unknown as typeof guards;
  const router = await import("react-router");
  MemoryRouter = router.MemoryRouter;
  Routes = router.Routes;
  Route = router.Route;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterAll(async () => {
  await act(async () => root.unmount());
  await GlobalRegistrator.unregister();
  // remove the stubs so nothing leaks into other test files
  mock.module("../src/hooks/use-auth", () => ({ ...realAuth }));
  mock.module("../src/lib/backend-react", () => ({ ...realBackendReact }));
  // Prove the cleanup worked: later test files must see the REAL hooks again, whatever order files run in.
  expect((await import("../src/hooks/use-auth")).useAuth).toBe(realAuth.useAuth);
  expect((await import("../src/lib/backend-react")).useQuery).toBe(realBackendReact.useQuery);
});

const DESTINATIONS = ["/auth", "/portal", "/operate", "/registry", "/account", "/public", "/invitation"];
let seq = 0;

/** Render `<Guard1><Guard2>…<page/></Guard2></Guard1>` for this person: "OPEN", "→/where", or "blocked" (notice screen). */
async function outcome(chain: string[], who: string): Promise<string> {
  current = PERSONAS[who];
  let el: ReactNode = createElement("p", null, "PAGE-OPEN");
  for (const g of [...chain].reverse()) el = createElement(guards[g], null, el);
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { key: ++seq, initialEntries: ["/start"] },
        createElement(
          Routes,
          null,
          createElement(Route, { path: "/start", element: el }),
          ...DESTINATIONS.map((d) => createElement(Route, { key: d, path: d, element: createElement("p", null, `AT:${d}`) })),
        ),
      ),
    );
  });
  const text = host.textContent ?? "";
  if (text.includes("PAGE-OPEN")) return "OPEN";
  const at = /AT:(\/[a-z]*)/.exec(text);
  return at ? `→${at[1]}` : "blocked";
}

/* --------------------------------- the model -------------------------------- */

const SRC = join(import.meta.dir, "..", "src");
const model = buildRouteModel({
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
});
const routed = model.routes.filter((r) => r.fullPath !== null && r.hasElement);
const chainOf = (r: ModelRoute) => r.guards.join(" > ");
const distinctChains = [...new Set(routed.map(chainOf))];

const memo = new Map<string, Promise<Record<string, string>>>();
function matrix(chain: string): Promise<Record<string, string>> {
  if (!memo.has(chain)) {
    memo.set(
      chain,
      (async () => {
        const out: Record<string, string> = {};
        for (const who of ALL) out[who] = await outcome(chain ? chain.split(" > ") : [], who);
        return out;
      })(),
    );
  }
  return memo.get(chain)!;
}

/* ---------------------------------- tests ---------------------------------- */

describe("every route's real guard chain admits exactly the right people", () => {
  test("the app's routes use a small, known set of guard chains", () => {
    expect(model.problems).toEqual([]);
    expect(distinctChains.length).toBeGreaterThan(3);
    for (const c of distinctChains) for (const g of c ? c.split(" > ") : []) expect(typeof guards[g], `${g} must be an exported guard component`).toBe("function");
  });

  test("each route in a guarded area is reachable by that area's audience and nobody else", async () => {
    const wrong: string[] = [];
    for (const r of routed) {
      const may = audienceFor(r.fullPath!);
      if (!may) continue; // public routes are checked by the integrity test's allow-list
      const m = await matrix(chainOf(r));
      const reach = ALL.filter((w) => m[w] === "OPEN");
      const extra = reach.filter((w) => !may.includes(w));
      const missing = may.filter((w) => !reach.includes(w));
      if (extra.length || missing.length) {
        wrong.push(`${routeKey(r)}  guards [${chainOf(r) || "none"}]${extra.length ? `  OPENS TO: ${extra.join(", ")}` : ""}${missing.length ? `  LOCKS OUT: ${missing.join(", ")}` : ""}`);
      }
    }
    expect(wrong).toEqual([]);
  });

  test("a signed-out visitor never reaches any guarded route; they are sent to sign in", async () => {
    for (const chain of distinctChains.filter(Boolean)) {
      expect((await matrix(chain)).anonymous, `chain [${chain}]`).toBe("→/auth");
    }
  });

  test("a guest (anonymous session) is never treated as a staff, operator, registrar or admin account", async () => {
    for (const chain of distinctChains.filter((c) => /RequireStaff|RequireOperator|RequireRegistrar|RequireAdmin/.test(c))) {
      expect((await matrix(chain)).guest, `chain [${chain}]`).not.toBe("OPEN");
    }
  });

  test("a signed-in person with no role yet is never let into any role area", async () => {
    for (const chain of distinctChains.filter(Boolean)) {
      expect((await matrix(chain)).noRoleYet, `chain [${chain}]`).not.toBe("OPEN");
    }
  });
});

describe("wrong-door redirects send people to their own home", () => {
  test("staff chain: operators go to /operate, registrars to /registry", async () => {
    const m = await matrix("RequireStaff");
    expect(m.operator).toBe("→/operate");
    expect(m.registrar).toBe("→/registry");
  });
  test("operator chain: staff go to /portal, registrars to /registry", async () => {
    const m = await matrix("RequireOperator");
    expect(m.inspector).toBe("→/portal");
    expect(m.administrator).toBe("→/portal");
    expect(m.registrar).toBe("→/registry");
  });
  test("registrar chain: operators go to /operate, staff to /portal", async () => {
    const m = await matrix("RequireRegistrar");
    expect(m.operator).toBe("→/operate");
    expect(m.inspector).toBe("→/portal");
  });
  test("admin-only pages: other staff are sent back to /portal (not shown the page)", async () => {
    const m = await matrix("RequireStaff > RequireAdmin");
    expect(m.inspector).toBe("→/portal");
    expect(m.supervisor).toBe("→/portal");
    expect(m.administrator).toBe("OPEN");
  });
  test("public-account chain: staff go to /portal, company members to /operate; unverified accounts and guests see a notice", async () => {
    const m = await matrix("RequirePublicAccount");
    expect(m.inspector).toBe("→/portal");
    expect(m.operator).toBe("→/operate");
    expect(m.unverifiedPublicAccount).toBe("blocked");
    expect(m.guest).toBe("blocked");
  });
});

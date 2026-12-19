// ---------------------------------------------------------------------------
// A guest ("Continue as guest") is an ANONYMOUS Supabase session. It counts as signed in for data
// access, but it is not a person with an account. The sign-in screen used to bounce every
// authenticated session to the portal, so a guest could never reach "Sign in" / "Create account"
// (and every route behind them sent the guest straight back to /public). Rendered through real
// React over happy-dom with the auth hook stubbed.
// ---------------------------------------------------------------------------
import { afterAll, beforeAll, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";

type AuthState = { isLoading: boolean; isAuthenticated: boolean; isGuest: boolean; user: { role: string | null } | null };
let authState: AuthState = { isLoading: false, isAuthenticated: false, isGuest: false, user: null };

mock.module("../src/hooks/use-auth", () => ({
  useAuth: () => ({
    ...authState,
    signIn: async () => {},
    signInEmail: async () => {},
    signUpEmail: async () => {},
    signInGuest: async () => {},
    signOut: async () => true,
    signOutNow: async () => {},
  }),
}));

// The sign-in screen reads the session's assurance level from the shared Supabase client, and other test files swap
// that client and leave an enrolled, password-only session behind. This file owns its client: a plain account with
// no second factor, restored afterwards so nothing leaks either way.
const PLAIN_ACCOUNT_CLIENT = {
  auth: { mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: "aal1", nextLevel: "aal1" }, error: null }) } },
};
let previousClient: unknown;
let supabaseModule: typeof import("../src/lib/supabase");

let AuthPage: typeof import("../src/pages/Auth").default;
let PublicShell: typeof import("../src/components/PublicShell").PublicShell;
let RequireStaff: typeof import("../src/components/RequireAuth").RequireStaff;
let MemoryRouter: typeof import("react-router").MemoryRouter;
let Routes: typeof import("react-router").Routes;
let Route: typeof import("react-router").Route;
let root: Root;
let host: HTMLElement;

beforeAll(async () => {
  supabaseModule = await import("../src/lib/supabase");
  previousClient = supabaseModule.supabase;
  supabaseModule.__testSetSupabaseClient(PLAIN_ACCOUNT_CLIENT as never);
  GlobalRegistrator.register();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const { createRoot } = await import("react-dom/client");
  AuthPage = (await import("../src/pages/Auth")).default;
  PublicShell = (await import("../src/components/PublicShell")).PublicShell;
  RequireStaff = (await import("../src/components/RequireAuth")).RequireStaff;
  const router = await import("react-router");
  MemoryRouter = router.MemoryRouter;
  Routes = router.Routes;
  Route = router.Route;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterAll(async () => {
  supabaseModule.__testSetSupabaseClient(previousClient as never);
  await act(async () => root.unmount());
  await GlobalRegistrator.unregister();
});

let seq = 0;
async function renderAt(path: string, state: AuthState) {
  authState = state;
  await act(async () => {
    root.render(
      createElement(
        MemoryRouter,
        { key: ++seq, initialEntries: [path] },
        createElement(
          Routes,
          null,
          createElement(Route, { path: "/auth", element: createElement(AuthPage, { redirectAfterAuth: "/portal" }) }),
          createElement(Route, { path: "/portal", element: createElement("p", null, "PORTAL-SCREEN") }),
          createElement(Route, {
            path: "/staff-area",
            element: createElement(RequireStaff, null, createElement("p", null, "STAFF-SCREEN")),
          }),
          createElement(Route, {
            path: "/public",
            element: createElement(PublicShell, { title: "Public information" }, createElement("p", null, "x")),
          }),
        ),
      ),
    );
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  return host.textContent ?? "";
}
const links = (label: string) => [...host.querySelectorAll("a")].filter((a) => a.textContent?.trim() === label);

describe("guest access to sign-in", () => {
  test("a guest stays on the sign-in screen and can sign in or create an account", async () => {
    const text = await renderAt("/auth", { isLoading: false, isAuthenticated: true, isGuest: true, user: { role: null } });
    expect(text).not.toContain("PORTAL-SCREEN");
    expect(host.querySelector('input[type="password"]')).not.toBeNull();
    expect(text).toContain("Create account");
    expect(text).toContain("Keep browsing as a guest");
    expect(text).not.toContain("Continue as guest");
  });

  test("a real signed-in account is still sent straight on to its workspace", async () => {
    const text = await renderAt("/auth", { isLoading: false, isAuthenticated: true, isGuest: false, user: { role: "admin" } });
    expect(text).toContain("PORTAL-SCREEN");
  });

  test("a signed-out visitor sees the sign-in screen with the guest option", async () => {
    const text = await renderAt("/auth", { isLoading: false, isAuthenticated: false, isGuest: false, user: null });
    expect(text).toContain("Continue as guest");
  });

  test("a guest opening a staff route is sent to sign in, not back to the public area", async () => {
    const text = await renderAt("/staff-area", { isLoading: false, isAuthenticated: true, isGuest: true, user: { role: null } });
    expect(text).not.toContain("STAFF-SCREEN");
    expect(host.querySelector('input[type="password"]')).not.toBeNull();
  });

  test("the public pages offer a guest 'Sign in', not 'My account'", async () => {
    await renderAt("/public", { isLoading: false, isAuthenticated: true, isGuest: true, user: { role: null } });
    expect(links("Sign in").length).toBe(1);
    expect(links("My account").length).toBe(0);
    await renderAt("/public", { isLoading: false, isAuthenticated: true, isGuest: false, user: { role: null } });
    expect(links("My account").length).toBe(1);
  });
});

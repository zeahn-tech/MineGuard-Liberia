// A profile, photo or role save must not send the whole app back to "loading".
//
// Saving bumps the profile version, which re-derives every auth-bound query. That used to clear the cached
// values first, so the signed-in user read as "not loaded", and the route gates replaced the entire shell
// with a full-screen spinner. Now the same person's data stays on screen while it refreshes; a DIFFERENT
// person (or a sign-out) still starts from a clean, loading state.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";

let createRoot: typeof import("react-dom/client").createRoot;
let useQuery: typeof import("../src/lib/backend-react").useQuery;
let supa: typeof import("../src/lib/supabase");

beforeAll(async () => {
  GlobalRegistrator.register();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  createRoot = (await import("react-dom/client")).createRoot;
  supa = await import("../src/lib/supabase");
  useQuery = (await import("../src/lib/backend-react")).useQuery;
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
  delete (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT;
});

describe("auth-bound queries across a profile refresh", () => {
  test("same person: value stays visible and is replaced by the fresh one; other person: cleared", async () => {
    let generation = 0;
    // An auth-bound live query: each (re)subscription delivers the next value after a tick.
    const query = () => ({
      authBound: true,
      subscribe(cb: (v: unknown) => void) {
        const mine = ++generation;
        const t = setTimeout(() => cb(`value-${mine}`), 0);
        return () => clearTimeout(t);
      },
    });

    supa.__testSetAuthUserId("person-1");
    const seen: unknown[] = [];
    const Probe = () => {
      seen.push(useQuery(query as never));
      return null;
    };
    const root: Root = createRoot(document.createElement("div"));
    await act(async () => { root.render(createElement(Probe)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    expect(seen.at(-1)).toBe("value-1");

    // A profile save: the same person, re-derive.
    const before = seen.length;
    await act(async () => { supa.bumpProfileVersion(); });
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    const during = seen.slice(before);
    expect(during.length).toBeGreaterThan(0);
    expect(during.includes(undefined)).toBe(false); // never fell back to "loading"
    expect(seen.at(-1)).toBe("value-2"); // and the fresh value arrived

    // A different person signs in: nothing of the previous person may linger.
    const beforeSwitch = seen.length;
    await act(async () => { supa.__testSetAuthUserId("person-2"); });
    expect(seen.slice(beforeSwitch).includes("value-2")).toBe(false);
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    expect(seen.at(-1)).toBe("value-3");

    await act(async () => root.unmount());
  });

  test("a public (not auth-bound) query keeps its value when a different person signs in", async () => {
    const publicQuery = () => ({
      subscribe(cb: (v: unknown) => void) {
        const t = setTimeout(() => cb("public-stats"), 0);
        return () => clearTimeout(t);
      },
    });
    supa.__testSetAuthUserId("person-3");
    const seen: unknown[] = [];
    const Probe = () => {
      seen.push(useQuery(publicQuery as never));
      return null;
    };
    const root: Root = createRoot(document.createElement("div"));
    await act(async () => { root.render(createElement(Probe)); });
    await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
    expect(seen.at(-1)).toBe("public-stats");
    const before = seen.length;
    await act(async () => { supa.__testSetAuthUserId("person-4"); });
    expect(seen.slice(before).includes(undefined)).toBe(false);
    expect(seen.at(-1)).toBe("public-stats");
    await act(async () => root.unmount());
  });
});

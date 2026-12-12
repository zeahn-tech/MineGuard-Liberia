/* eslint-disable @typescript-eslint/no-explicit-any -- sandboxed service worker */
// App-icon badge: the page sets it from the unread count, the service worker adds one per push while the app is closed.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";
import { BADGE_MAX, clearAppBadge, shouldClearOnAuthChange, normalizeBadgeCount, setAppBadgeCount, badgeSupported, type BadgeDeps } from "../src/lib/app-badge";

describe("count rules", () => {
  test("only whole numbers from 1 to 99 are shown; everything else is 'none'", () => {
    expect(normalizeBadgeCount(3)).toBe(3);
    expect(normalizeBadgeCount(3.9)).toBe(3);
    expect(normalizeBadgeCount(250)).toBe(BADGE_MAX);
    for (const bad of [0, -4, NaN, Infinity, undefined, null, "x", {}]) expect(normalizeBadgeCount(bad)).toBe(0);
    expect(normalizeBadgeCount("7")).toBe(7);
  });
});

function fakeDeps(o: { badge?: "ok" | "throw" | "none"; store?: "ok" | "throw" | "none" } = {}) {
  const log = { set: [] as number[], cleared: 0, stored: [] as number[] };
  const deps: BadgeDeps = {
    nav: o.badge === "none" ? null : {
      setAppBadge: async (n?: number) => { if (o.badge === "throw") throw new Error("not allowed"); log.set.push(n as number); },
      clearAppBadge: async () => { if (o.badge === "throw") throw new Error("not allowed"); log.cleared++; },
    },
    store: o.store === "none" ? null : { set: async (n) => { if (o.store === "throw") throw new Error("quota"); log.stored.push(n); } },
  };
  return { deps, log };
}

describe("page side", () => {
  test("shows the unread count and records it for the service worker", async () => {
    const t = fakeDeps();
    expect(await setAppBadgeCount(5, t.deps)).toBe(5);
    expect(t.log).toEqual({ set: [5], cleared: 0, stored: [5] });
  });
  test("zero clears the badge (and records zero) instead of showing 0", async () => {
    const t = fakeDeps();
    expect(await setAppBadgeCount(0, t.deps)).toBe(0);
    expect(await clearAppBadge(t.deps)).toBe(0);
    expect(t.log).toEqual({ set: [], cleared: 2, stored: [0, 0] });
  });
  test("a huge count is capped", async () => {
    const t = fakeDeps();
    await setAppBadgeCount(1234, t.deps);
    expect(t.log.set).toEqual([99]);
  });
  test("never throws: unsupported browser, notifications not allowed, storage error", async () => {
    for (const o of [{ badge: "none" }, { badge: "throw" }, { store: "throw" }, { store: "none" }] as const) {
      const t = fakeDeps(o);
      expect(await setAppBadgeCount(4, t.deps)).toBe(4);
      expect(await clearAppBadge(t.deps)).toBe(0);
    }
  });
  test("support detection", () => {
    expect(badgeSupported(null)).toBe(false);
    expect(badgeSupported({})).toBe(false);
    expect(badgeSupported({ setAppBadge: async () => {} })).toBe(true);
  });
});

const SRC = readFileSync(join(import.meta.dir, "..", "public", "sw.js"), "utf8");
const SCOPE = "https://app.mineguard.test/";

function loadWorker(opts: { windows?: any[]; badge?: boolean; failBadge?: boolean; failCache?: boolean } = {}) {
  const listeners: Record<string, (e: any) => void> = {};
  const shown: any[] = [];
  const badges: number[] = [];
  const mem = new Map<string, string>();
  const cache = {
    put: async (k: any, r: Response) => { if (opts.failCache) throw new Error("quota"); mem.set(typeof k === "string" ? k : k.url, await r.text()); },
    match: async (k: any) => { const v = mem.get(typeof k === "string" ? k : k.url); return v === undefined ? undefined : new Response(v); },
    addAll: async () => {}, keys: async () => [],
  };
  const self: any = {
    addEventListener: (t: string, fn: any) => { listeners[t] = fn; },
    registration: { scope: SCOPE, showNotification: async (title: string, o: any) => { shown.push({ title, o }); } },
    location: new URL(SCOPE + "sw.js"),
    clients: { matchAll: async () => opts.windows ?? [], openWindow: async () => {}, claim: async () => {} },
    skipWaiting: async () => {},
    navigator: opts.badge === false ? {} : { setAppBadge: async (n: number) => { if (opts.failBadge) throw new Error("denied"); badges.push(n); } },
  };
  const ctx: any = { self, URL, Promise, caches: { keys: async () => [], open: async () => cache, match: async () => undefined, delete: async () => true }, fetch: async () => new Response(""), console, Response, Request, setTimeout, clearTimeout, Math, JSON, Object, Array, String, Number, RegExp, Set, Map, Error, parseInt, location: self.location, indexedDB: undefined };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  const push = async (data: unknown) => {
    const waits: Promise<unknown>[] = [];
    listeners.push({ data: { json: () => data }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  };
  return { push, shown, badges, mem };
}
const KEY = SCOPE + "__mg_badge__";
const gn = { v: 1, t: "gn", c: "company_invitation" };

describe("sign-out clears the badge", () => {
  test("only on the signed-in -> signed-out transition", () => {
    expect(shouldClearOnAuthChange(true, false, false)).toBe(true);
    expect(shouldClearOnAuthChange(null, false, false)).toBe(false); // opened already signed out: pushes are still waiting
    expect(shouldClearOnAuthChange(false, false, false)).toBe(false);
    expect(shouldClearOnAuthChange(true, false, true)).toBe(false);
    expect(shouldClearOnAuthChange(true, true, false)).toBe(false); // still loading
  });
});

describe("service worker side", () => {
  test("each push adds one while the app is closed, and the running count is persisted", async () => {
    const w = loadWorker();
    await w.push(gn); await w.push(gn); await w.push({ v: 1, id: "11111111-1111-4111-8111-111111111111", event: "activated", severity: "critical", title: "" });
    expect(w.badges).toEqual([1, 2, 3]);
    expect(w.mem.get(KEY)).toBe("3");
    expect(w.shown.length).toBe(3); // the notification itself is unaffected
  });
  test("continues from the number the page last set", async () => {
    const w = loadWorker();
    w.mem.set(KEY, "7");
    await w.push(gn);
    expect(w.badges).toEqual([8]);
  });
  test("pushes arriving at the same moment are all counted", async () => {
    const w = loadWorker();
    await Promise.all([w.push(gn), w.push(gn), w.push(gn), w.push(gn)]);
    expect(w.mem.get(KEY)).toBe("4");
    expect(w.badges[w.badges.length - 1]).toBe(4);
  });
  test("the count stops at 99", async () => {
    const w = loadWorker();
    w.mem.set(KEY, "99");
    await w.push(gn);
    expect(w.badges).toEqual([99]);
  });
  test("nothing is counted while the app is visible (the page keeps the badge in step with the bell)", async () => {
    const w = loadWorker({ windows: [{ visibilityState: "visible" }] });
    await w.push(gn);
    expect(w.badges).toEqual([]);
    expect(w.shown.length).toBe(1);
  });
  test("a hidden window does not stop the count", async () => {
    const w = loadWorker({ windows: [{ visibilityState: "hidden" }] });
    await w.push(gn);
    expect(w.badges).toEqual([1]);
  });
  test("a garbled stored value restarts from zero instead of failing", async () => {
    const w = loadWorker();
    w.mem.set(KEY, "banana");
    await w.push(gn);
    expect(w.badges).toEqual([1]);
  });
  test("unsupported browser, denied permission or a full cache never costs the notification", async () => {
    for (const o of [{ badge: false }, { failBadge: true }, { failCache: true }]) {
      const w = loadWorker(o);
      await w.push(gn);
      expect(w.shown.length).toBe(1);
    }
  });
  test("the badge cache is not one the shell upgrade deletes", () => {
    expect(SRC).toContain('const BADGE_CACHE = "mgbadge-v1"');
    expect("mgbadge-v1".startsWith("mineguard-")).toBe(false);
  });
});

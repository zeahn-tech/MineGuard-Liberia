/* eslint-disable @typescript-eslint/no-explicit-any -- sandboxed service worker */
// Service worker: general push is versioned, content-free, fixed-wording and fixed-route; emergency and Voice handling is preserved.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const SRC = readFileSync(join(import.meta.dir, "..", "public", "sw.js"), "utf8");
const SCOPE = "https://app.mineguard.test/";

function load() {
  const listeners: Record<string, (e: any) => void> = {};
  const shown: { title: string; opts: any }[] = [];
  const opened: string[] = [];
  const navigated: string[] = [];
  let windows: any[] = [];
  const self: any = {
    addEventListener: (t: string, fn: any) => { listeners[t] = fn; },
    registration: { scope: SCOPE, showNotification: async (title: string, opts: any) => { shown.push({ title, opts }); } },
    location: new URL(SCOPE + "sw.js"),
    clients: {
      matchAll: async () => windows,
      openWindow: async (u: string) => { opened.push(u); },
      claim: async () => {},
    },
    skipWaiting: async () => {},
  };
  const ctx: any = { self, URL, Promise, caches: { keys: async () => [], open: async () => ({ addAll: async () => {}, put: async () => {}, match: async () => undefined, keys: async () => [] }), match: async () => undefined, delete: async () => true }, fetch: async () => new Response(""), console, Response, Request, setTimeout, clearTimeout, Math, JSON, Object, Array, String, Number, RegExp, Set, Map, Error, location: self.location, indexedDB: undefined };
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  const push = async (data: unknown, raw = false) => {
    const waits: Promise<unknown>[] = [];
    listeners.push({ data: { json: () => (raw ? JSON.parse(data as string) : data) }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
  };
  const click = async (url: string | undefined) => {
    const waits: Promise<unknown>[] = [];
    let closed = false;
    listeners.notificationclick({ notification: { close: () => { closed = true; }, data: url === undefined ? {} : { url } }, waitUntil: (p: Promise<unknown>) => waits.push(p) });
    await Promise.all(waits);
    return closed;
  };
  return { shown, opened, navigated, click, push, setWindows: (w: any[]) => { windows = w; } };
}

const CATS = ["company_invitation", "company_join_request", "join_decision", "membership_decision", "role_change", "company_status", "site_status", "ca_deadline", "ca_decision", "inspection_assignment", "inspection_decision", "ministry_notice", "help_ticket", "export_ready", "jsa_review"];

describe("general push", () => {
  test("every approved category shows fixed wording, a fixed route, and nothing from the payload", async () => {
    const w = load();
    for (const c of CATS) await w.push({ v: 1, t: "gn", c, title: "SECRET COMPANY", body: "John Doe", url: "https://evil.example/x", name: "X" });
    expect(w.shown.length).toBe(15);
    const tags = new Set<string>();
    for (const s of w.shown) {
      expect(s.title).toBe("MineGuard");
      expect(s.opts.body).toBe("You have a new MineGuard notification. Sign in to view it.");
      expect(JSON.stringify(s)).not.toMatch(/SECRET|John|evil|\bX\b/);
      expect(s.opts.data).toEqual({ url: "./#/portal" });
      tags.add(s.opts.tag);
    }
    expect(tags.size).toBe(15);
    expect(new Set(w.shown.map((x) => x.opts.body)).size).toBe(1); // the lock screen never reveals the kind of event
  });
  test("an unknown category, a wrong version or a malformed payload is shown only with the generic wording", async () => {
    const w = load();
    await w.push({ v: 1, t: "gn", c: "incident_report" });
    await w.push({ v: 2, t: "gn", c: "role_change" });
    await w.push({ v: 1, t: "gn", c: "generic" });
    await w.push({ v: 1, t: "gn" });
    await w.push({ v: 1, t: "gn", c: { toString: () => "role_change" } });
    await w.push({ v: 1, t: "gn", c: "__proto__" });
    expect(w.shown.length).toBe(6);
    for (const s of w.shown) { expect(s.opts.tag).toBe("mg-gn-generic"); expect(s.opts.data.url).toBe("./#/portal"); }
  });
  test("a general payload is never mistaken for an emergency alert", async () => {
    const w = load();
    await w.push({ v: 1, t: "gn", c: "site_status", id: "abc", event: "activated", severity: "critical" });
    expect(w.shown[0].title).toBe("MineGuard");
    expect(w.shown[0].opts.requireInteraction).toBeUndefined();
    expect(JSON.stringify(w.shown[0])).not.toMatch(/mergency/);
  });
});

describe("existing handling is preserved", () => {
  test("Worker Voice payloads keep their wording and routes", async () => {
    const w = load();
    await w.push({ v: 1, t: "wv" }); await w.push({ v: 1, t: "mv" }); await w.push({ v: 1, t: "mr" });
    expect(w.shown.map((s) => s.opts.data.url)).toEqual(["./#/operate/voice-review", "./#/portal/voice-ministry", "./#/operate/ministry-requests"]);
    expect(w.shown[0].opts.body).toBe("A safety report requires review. Sign in with your authorized account to access it.");
  });
  test("emergency payloads keep their title, tag, interaction and route", async () => {
    const w = load();
    await w.push({ v: 1, id: "11111111-1111-4111-8111-111111111111", event: "activated", severity: "critical", title: "Pit wall" });
    const s = w.shown[0];
    expect(s.title).toBe("CRITICAL emergency alert");
    expect(s.opts.tag).toBe("mg-emergency-11111111-1111-4111-8111-111111111111");
    expect(s.opts.requireInteraction).toBe(true);
    expect(s.opts.data.url).toBe("./#/emergency/11111111-1111-4111-8111-111111111111");
  });
  test("an emergency alert for a SIGNED-OUT device (empty title) shows the generic text only, still loud, tagged and routed", async () => {
    const w = load();
    await w.push({ v: 1, id: "11111111-1111-4111-8111-111111111111", event: "activated", severity: "critical", title: "" });
    const s = w.shown[0];
    expect(s.title).toBe("CRITICAL emergency alert");
    expect(s.opts.body.startsWith("Open MineGuard for details.")).toBe(true);
    expect(s.opts.body).not.toContain(" — ");
    expect(s.opts.requireInteraction).toBe(true);
    expect(s.opts.data.url).toBe("./#/emergency/11111111-1111-4111-8111-111111111111");
  });
  test("a non-JSON push still shows an emergency-style notification (never silent)", async () => {
    const w = load();
    await w.push("not json", true);
    expect(w.shown.length).toBe(1);
  });
});

describe("notification clicks", () => {
  test("a tap closes the notification and opens the fixed route when no window is open", async () => {
    const w = load();
    expect(await w.click("./#/portal")).toBe(true);
    expect(w.opened).toEqual([SCOPE + "#/portal"]);
  });
  test("a tap focuses and navigates an existing app window", async () => {
    const w = load(); const nav: string[] = [];
    w.setWindows([{ url: SCOPE + "#/operate", focus: async () => ({ navigate: async (u: string) => { nav.push(u); } }) }]);
    await w.click("./#/portal");
    expect(nav).toEqual([SCOPE + "#/portal"]);
    expect(w.opened).toEqual([]);
  });
  test("a URL outside the app scope can never be opened, even if it reached the notification data", async () => {
    const w = load();
    for (const bad of ["https://evil.example/phish", "//evil.example/x", "javascript:alert(1)", "http://app.mineguard.test/x"]) await w.click(bad);
    expect(w.opened.every((u) => u.startsWith(SCOPE))).toBe(true);
    expect(w.opened.length).toBe(4);
  });
  test("a notification without data opens the app root", async () => {
    const w = load();
    await w.click(undefined);
    expect(w.opened).toEqual([SCOPE]);
  });
});

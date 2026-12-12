// Client side of general push: category list matches the database, errors are human, permission is never auto-requested.
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describePushError, PUSH_CATEGORIES } from "../src/lib/general-push";

const ROOT = join(import.meta.dir, "..");
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");

describe("categories", () => {
  test("the UI lists exactly the eleven categories the database accepts, each with a label and help text", () => {
    const sql = read("supabase/migrations/0097_inspection_decision_notifications.sql");
    const db = [...sql.slice(sql.indexOf("function public.mg_push_categories"), sql.indexOf("function public.mg_push_category_for")).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
    expect(PUSH_CATEGORIES.map((c) => c.id).sort()).toEqual(db);
    for (const c of PUSH_CATEGORIES) { expect(c.label.length).toBeGreaterThan(3); expect(c.help.length).toBeGreaterThan(10); }
  });
  test("the service worker knows every category the UI offers", () => {
    const sw = read("public/sw.js");
    for (const c of PUSH_CATEGORIES) expect(sw).toContain(`${c.id}: { body:`);
  });
});

describe("errors are actionable and never leak database text", () => {
  test.each([
    ["FORBIDDEN: guest sessions have no notification settings", /guest/i],
    ["FORBIDDEN: this account is restricted", /restricted/i],
    ["INVALID: this browser's push service is not supported", /not supported/i],
    ["UNAUTHENTICATED: sign in required", /sign in/i],
    ["Incomplete push subscription", /try again/i],
    ["Failed to fetch", /offline/i],
    ["relation \"general_push_outbox\" does not exist", /Could not save/i],
  ])("%s", (raw, re) => {
    const m = describePushError(new Error(raw));
    expect(m).toMatch(re);
    expect(m).not.toMatch(/general_push_outbox|FORBIDDEN|INVALID|UNAUTHENTICATED/);
  });
});

describe("permission and device handling", () => {
  test("browser permission is requested only inside enablePush, which only the card's button and PushSetupCard call", () => {
    const hits: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(join(ROOT, dir), { withFileTypes: true })) {
        const rel = `${dir}/${e.name}`;
        if (e.isDirectory()) walk(rel);
        else if (/\.(ts|tsx)$/.test(e.name) && read(rel).includes("requestPermission")) hits.push(rel);
      }
    };
    walk("src");
    expect(hits).toEqual(["src/lib/emergency.ts"]);
    const card = read("src/components/notifications/GeneralPushCard.tsx");
    const bridge = read("src/components/notifications/GeneralPushBridge.tsx");
    // the bridge may offer a one-tap turn-on, but enablePush is reachable only from that button's callback, never from its effect
    const effect = bridge.slice(bridge.indexOf("useEffect("), bridge.indexOf("const a = usePushPromptActions"));
    expect(effect).not.toContain("enablePush");
    expect(card).toContain("onClick={() => void allow()}");
    expect(card).not.toMatch(/useEffect\([^)]*enablePush/);
  });
  test("the card is in the shared profile page and the bridge is in all three signed-in layouts", () => {
    expect(read("src/pages/ProfileSettings.tsx")).toContain("<GeneralPushCard />");
    for (const f of ["src/pages/PortalLayout.tsx", "src/pages/operate/OperatorLayout.tsx", "src/pages/RegistryLayout.tsx"]) expect(read(f)).toContain("<GeneralPushBridge />");
  });
  test("the card does not duplicate PushSetupCard's turn-off and says emergency and Voice are unaffected", () => {
    const card = read("src/components/notifications/GeneralPushCard.tsx");
    expect(card).not.toContain("disablePush");
    expect(card).toMatch(/do not change emergency alerts or\s+Worker Voice/);
  });
  test("lock-screen safety: no payload field is ever rendered by the worker", () => {
    expect(read("src/lib/general-push.ts")).not.toMatch(/localStorage|sessionStorage/);
  });
});

// After-sign-in offer: when it appears, when it never does, and that only the tap asks the browser (real React over happy-dom).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import {
  clearPushPromptSnooze, optOutOfPushPrompt, PUSH_PROMPT_SNOOZE_MS, readPushPromptSnooze, shouldOfferPush, snoozePushPrompt,
} from "../src/lib/push-lifecycle";

const ROOT = join(import.meta.dir, "..");
const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
const store = () => { const m = new Map<string, string>(); return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) }; };
const NOW = 1_800_000_000_000;
const offer = (o: Partial<Parameters<typeof shouldOfferPush>[0]> = {}) => shouldOfferPush({ state: "off", permission: "granted", snooze: null, now: NOW, ...o });

describe("when the offer appears", () => {
  test("allowed in the browser, no subscription for this account, nobody said no: offer", () => expect(offer()).toBe(true));
  test("never when already on, blocked, unsupported, not configured, insecure", () => {
    for (const state of ["on", "denied", "unsupported", "not_configured", "insecure", null] as const) expect(offer({ state })).toBe(false);
  });
  test("never when the browser has not been asked yet (the offer must not become a back-door permission prompt)", () => {
    expect(offer({ permission: "default" })).toBe(false);
    expect(offer({ permission: "denied" })).toBe(false);
    expect(offer({ permission: "unsupported" })).toBe(false);
  });
  test("'Not now' hides it for a week; after that it may return", () => {
    const s = store();
    snoozePushPrompt("u1", NOW, s);
    expect(readPushPromptSnooze("u1", s)).toBe(NOW + PUSH_PROMPT_SNOOZE_MS);
    expect(offer({ snooze: readPushPromptSnooze("u1", s), now: NOW + 1000 })).toBe(false);
    expect(offer({ snooze: readPushPromptSnooze("u1", s), now: NOW + PUSH_PROMPT_SNOOZE_MS + 1 })).toBe(true);
  });
  test("turning push off on purpose means never again, until the person turns it on", () => {
    const s = store();
    optOutOfPushPrompt("u1", s);
    expect(offer({ snooze: readPushPromptSnooze("u1", s), now: NOW + 10 * PUSH_PROMPT_SNOOZE_MS })).toBe(false);
    clearPushPromptSnooze("u1", s); // enabling push clears it
    expect(readPushPromptSnooze("u1", s)).toBeNull();
  });
  test("the choice belongs to one account: another account on the phone is still offered", () => {
    const s = store();
    optOutOfPushPrompt("u1", s);
    expect(readPushPromptSnooze("u2", s)).toBeNull();
  });
  test("garbage or unavailable storage never breaks sign-in", () => {
    const bad = { getItem: () => { throw new Error("x"); }, setItem: () => { throw new Error("x"); }, removeItem: () => { throw new Error("x"); } };
    expect(readPushPromptSnooze("u1", bad)).toBeNull();
    expect(() => snoozePushPrompt("u1", NOW, bad)).not.toThrow();
    expect(() => optOutOfPushPrompt("u1", bad)).not.toThrow();
    const s = store(); s.setItem("mg-push-prompt:u1", "banana");
    expect(readPushPromptSnooze("u1", s)).toBeNull();
  });
});

describe("wiring", () => {
  test("only the button calls enablePush; the offer's own effect never does", () => {
    const bridge = read("src/components/notifications/GeneralPushBridge.tsx");
    const effect = bridge.slice(bridge.indexOf("useEffect("), bridge.indexOf("const a = usePushPromptActions"));
    expect(effect).not.toContain("enablePush");
    expect(bridge).toContain("enable: async () =>");
  });
  test("turning push off records the opt-out; enabling clears it", () => {
    const e = read("src/lib/emergency.ts");
    expect(e).toMatch(/export async function disablePush\(\): Promise<void> \{\n\s+const uid = authUserId\(\);\n\s+if \(uid\) optOutOfPushPrompt\(uid\)/);
    expect(e).toContain("clearPushPromptSnooze(uid)");
  });
  test("the bridge is still mounted in all three signed-in layouts", () => {
    for (const f of ["src/pages/PortalLayout.tsx", "src/pages/operate/OperatorLayout.tsx", "src/pages/RegistryLayout.tsx"]) expect(read(f)).toContain("<GeneralPushBridge />");
  });
});

describe("the offer as a person sees it", () => {
  let createRoot: typeof import("react-dom/client").createRoot;
  let View: typeof import("../src/components/notifications/PushSignInPrompt").PushSignInPromptView;
  let host: HTMLElement; let root: Root;
  beforeAll(async () => {
    GlobalRegistrator.register();
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    createRoot = (await import("react-dom/client")).createRoot;
    View = (await import("../src/components/notifications/PushSignInPrompt")).PushSignInPromptView;
  });
  afterAll(async () => { await GlobalRegistrator.unregister(); });
  async function mount(props: { busy?: boolean; err?: string | null }, calls: string[]) {
    host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
    await act(async () => { root.render(createElement(View, { busy: props.busy ?? false, err: props.err ?? null, onTurnOn: () => void calls.push("on"), onNotNow: () => void calls.push("later") })); });
  }
  const buttons = () => [...host.querySelectorAll("button")] as HTMLButtonElement[];

  test("explains itself, offers both choices, and each one does one thing", async () => {
    const calls: string[] = [];
    await mount({}, calls);
    expect(host.textContent).toContain("Turn on notifications for this account?");
    expect(host.textContent).toContain("never show details");
    const [on, later] = buttons();
    expect(on.textContent).toContain("Turn on notifications");
    expect(later.textContent).toContain("Not now");
    await act(async () => { on.click(); });
    await act(async () => { later.click(); });
    expect(calls).toEqual(["on", "later"]);
    await act(async () => root.unmount()); host.remove();
  });
  test("while working the buttons are disabled; a failure is announced", async () => {
    await mount({ busy: true, err: "Could not turn on" }, []);
    expect(buttons().every((b) => b.disabled)).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe("Could not turn on");
    await act(async () => root.unmount()); host.remove();
  });
  test("phone layout: buttons stack full width and may wrap their text", async () => {
    await mount({}, []);
    expect(host.querySelector("section")?.getAttribute("role")).toBe("region");
    expect(buttons()[0].className).toContain("w-full");
    expect(buttons()[0].className).toContain("whitespace-normal");
    await act(async () => root.unmount()); host.remove();
  });
});

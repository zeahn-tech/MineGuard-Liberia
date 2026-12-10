// Signing out while push is on (migration 0090): when the person is asked, what each answer does, and that sign-out is never
// blocked by the lookup. Logic first, then the real dialog and the "my own phone" switch over happy-dom.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import { needsSignOutChoice, runSignOutFlow, type SignOutChoice, type SignOutFlowDeps } from "../src/lib/sign-out-flow";

function deps(o: { state?: string; registered?: boolean; trust?: "shared" | "personal"; choice?: SignOutChoice | "none"; lookup?: "ok" | "throw" | "hang" } = {}) {
  const log = { asked: 0, trust: [] as string[], signedOut: 0 };
  const d: SignOutFlowDeps = {
    pushState: async () => (o.state ?? "on") as never,
    deviceStatus: async () => {
      if (o.lookup === "throw") throw new Error("offline");
      if (o.lookup === "hang") return new Promise(() => {});
      return { registered: o.registered ?? true, trust: o.trust ?? "shared" };
    },
    setTrust: async (t) => { log.trust.push(t); },
    ask: o.choice === "none" ? null : async () => { log.asked++; return o.choice ?? "stop"; },
  };
  const signOut = async () => { log.signedOut++; };
  return { d, log, signOut };
}

describe("when the person is asked", () => {
  test("only when push is on here, registered for this account, and the device is not marked personal", async () => {
    expect(await needsSignOutChoice(deps().d)).toBe(true);
    expect(await needsSignOutChoice(deps({ state: "off" }).d)).toBe(false);
    expect(await needsSignOutChoice(deps({ state: "denied" }).d)).toBe(false);
    expect(await needsSignOutChoice(deps({ registered: false }).d)).toBe(false);
    expect(await needsSignOutChoice(deps({ trust: "personal" }).d)).toBe(false);
  });
  test("no prompt means a plain sign-out, with nothing asked or changed", async () => {
    const t = deps({ trust: "personal" });
    expect(await runSignOutFlow(t.signOut, t.d)).toBe(true);
    expect(t.log).toEqual({ asked: 0, trust: [], signedOut: 1 });
  });
});

describe("what each answer does", () => {
  test("'Sign out and stop alerts': signs out, changes nothing about trust", async () => {
    const t = deps({ choice: "stop" });
    expect(await runSignOutFlow(t.signOut, t.d)).toBe(true);
    expect(t.log).toEqual({ asked: 1, trust: [], signedOut: 1 });
  });
  test("'It's my phone': the device is marked personal BEFORE the sign-out runs, then signs out", async () => {
    const order: string[] = [];
    const t = deps({ choice: "keep" });
    t.d.setTrust = async (x) => { order.push(`trust:${x}`); };
    expect(await runSignOutFlow(async () => { order.push("signout"); }, t.d)).toBe(true);
    expect(order).toEqual(["trust:personal", "signout"]);
  });
  test("'Stay signed in': nothing happens and the caller is told it was cancelled", async () => {
    const t = deps({ choice: "cancel" });
    expect(await runSignOutFlow(t.signOut, t.d)).toBe(false);
    expect(t.log).toEqual({ asked: 1, trust: [], signedOut: 0 });
  });
  test("if the choice cannot be saved the person is still signed out, on the safe default (stop)", async () => {
    const t = deps({ choice: "keep" });
    t.d.setTrust = async () => { throw new Error("offline"); };
    expect(await runSignOutFlow(t.signOut, t.d)).toBe(true);
    expect(t.log.signedOut).toBe(1);
  });
});

describe("sign-out is never blocked", () => {
  test("a failing or hanging lookup signs out without a prompt", async () => {
    for (const lookup of ["throw", "hang"] as const) {
      const t = deps({ lookup });
      expect(await runSignOutFlow(t.signOut, t.d, 30)).toBe(true);
      expect(t.log).toEqual({ asked: 0, trust: [], signedOut: 1 });
    }
  });
  test("the prompt not being mounted yet signs out normally", async () => {
    const t = deps({ choice: "none" });
    expect(await runSignOutFlow(t.signOut, t.d)).toBe(true);
    expect(t.log.signedOut).toBe(1);
  });
  test("an error from the prompt itself signs out normally", async () => {
    const t = deps();
    t.d.ask = async () => { throw new Error("render failed"); };
    expect(await runSignOutFlow(t.signOut, t.d)).toBe(true);
    expect(t.log.signedOut).toBe(1);
  });
  test("an error from the sign-out itself still reaches the caller", async () => {
    const t = deps({ choice: "none" });
    await expect(runSignOutFlow(async () => { throw new Error("network"); }, t.d)).rejects.toThrow("network");
  });
});

let createRoot: typeof import("react-dom/client").createRoot;
let Prompt: typeof import("../src/components/notifications/SignOutPushPrompt").SignOutPushPromptView;
let TrustView: typeof import("../src/components/notifications/PushDeviceTrust").PushDeviceTrustView;
let CardView: typeof import("../src/components/emergency/PushSetupCard").PushSetupCardView;
let host: HTMLElement;
let root: Root;
beforeAll(async () => {
  GlobalRegistrator.register();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  createRoot = (await import("react-dom/client")).createRoot;
  Prompt = (await import("../src/components/notifications/SignOutPushPrompt")).SignOutPushPromptView;
  TrustView = (await import("../src/components/notifications/PushDeviceTrust")).PushDeviceTrustView;
  CardView = (await import("../src/components/emergency/PushSetupCard")).PushSetupCardView;
});
afterAll(async () => { await GlobalRegistrator.unregister(); });
async function mount(el: ReturnType<typeof createElement>) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(el); });
}
async function unmount() { await act(async () => root.unmount()); host.remove(); }
const btn = (text: string) => [...document.body.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim() === text) as HTMLButtonElement | undefined;
const click = (el: Element | undefined) => act(async () => void (el as HTMLElement).click());

describe("the sign-out dialog", () => {
  test("says plainly what stops, offers the three answers, and reports each one", async () => {
    const got: SignOutChoice[] = [];
    await mount(createElement(Prompt, { open: true, onChoose: (c: SignOutChoice) => void got.push(c) }));
    const text = document.body.querySelector('[role="alertdialog"]')!.textContent!;
    expect(text).toContain("emergency alerts");
    expect(text).toContain("your own phone");
    expect(text).toContain("never the details");
    await click(btn("Sign out and stop alerts"));
    await click(btn("It's my phone: keep alerts on"));
    await click(btn("Stay signed in"));
    expect(got).toEqual(["stop", "keep", "cancel"]);
    await unmount();
  });
  test("closed means nothing is shown", async () => {
    await mount(createElement(Prompt, { open: false, onChoose: () => {} }));
    expect(document.body.querySelector('[role="alertdialog"]')).toBeNull();
    await unmount();
  });
});

describe("the 'my own phone' switch", () => {
  test("describes each state honestly and reports the change", async () => {
    const got: string[] = [];
    await mount(createElement(TrustView, { trust: "shared", busy: false, err: null, onChange: (t: string) => void got.push(t) }));
    expect(host.textContent).toContain("Signing out stops every push notification on this device");
    expect(host.textContent).toContain("nobody else uses");
    await click(host.querySelector('[role="switch"]')!);
    expect(got).toEqual(["personal"]);
    await unmount();
    await mount(createElement(TrustView, { trust: "personal", busy: false, err: "Could not save", onChange: (t: string) => void got.push(t) }));
    expect(host.textContent).toContain("never the details");
    expect(host.querySelector('[role="alert"]')!.textContent).toBe("Could not save");
    await click(host.querySelector('[role="switch"]')!);
    expect(got).toEqual(["personal", "shared"]);
    await unmount();
  });
  test("appears on the push card only while push is on", async () => {
    const control = createElement("div", { id: "ctl" }, "control");
    for (const [state, shown] of [["on", true], ["off", false]] as const) {
      await mount(createElement(CardView, { state, busy: false, err: null, onTurnOn: () => {}, onTurnOff: () => {}, deviceControl: control }));
      expect(!!host.querySelector("#ctl")).toBe(shown);
      await unmount();
    }
  });
});

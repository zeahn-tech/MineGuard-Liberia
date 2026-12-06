// Turning device push OFF silences emergency alerts on that device, so it asks first (real React over happy-dom).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";

let createRoot: typeof import("react-dom/client").createRoot;
let View: typeof import("../src/components/emergency/PushSetupCard").PushSetupCardView;
let host: HTMLElement;
let root: Root;

beforeAll(async () => {
  GlobalRegistrator.register();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  createRoot = (await import("react-dom/client")).createRoot;
  View = (await import("../src/components/emergency/PushSetupCard")).PushSetupCardView;
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

type S = "on" | "off";
async function mount(state: S, calls: string[]) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(
      createElement(View, {
        state,
        busy: false,
        err: null,
        onTurnOn: () => void calls.push("on"),
        onTurnOff: () => void calls.push("off"),
      }),
    );
  });
}
async function unmount() {
  await act(async () => root.unmount());
  host.remove();
}
const btn = (text: string) => [...document.body.querySelectorAll("button")].find((b) => (b.textContent ?? "").trim() === text) as HTMLButtonElement | undefined;
const click = (el: Element | undefined) => act(async () => void (el as HTMLElement).click());
const dialog = () => document.body.querySelector('[role="alertdialog"]');

describe("turning device push off asks first", () => {
  test("pressing the button opens a confirmation and does NOT turn anything off yet", async () => {
    const calls: string[] = [];
    await mount("on", calls);
    expect(dialog()).toBeNull();
    await click(btn("Turn off all push notifications"));
    expect(dialog()).not.toBeNull();
    expect(dialog()!.textContent).toContain("emergency alerts");
    expect(dialog()!.textContent).toContain("Other devices are not affected");
    expect(calls).toEqual([]);
    await unmount();
  });

  test("'Keep notifications on' closes it and changes nothing", async () => {
    const calls: string[] = [];
    await mount("on", calls);
    await click(btn("Turn off all push notifications"));
    await click(btn("Keep notifications on"));
    expect(calls).toEqual([]);
    await unmount();
  });

  test("confirming turns it off exactly once and closes the dialog", async () => {
    const calls: string[] = [];
    await mount("on", calls);
    await click(btn("Turn off all push notifications"));
    await click(btn("Turn off"));
    expect(calls).toEqual(["off"]);
    expect(dialog()).toBeNull();
    await unmount();
  });

  test("turning push ON needs no confirmation", async () => {
    const calls: string[] = [];
    await mount("off", calls);
    await click(btn("Turn on push notifications"));
    expect(calls).toEqual(["on"]);
    expect(dialog()).toBeNull();
    await unmount();
  });
});

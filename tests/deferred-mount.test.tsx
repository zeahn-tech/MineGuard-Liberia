// DeferredMount: heavy below-the-fold content is built only when the reader nears it.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";

let DeferredMount: typeof import("../src/components/DeferredMount").DeferredMount;
let root: Root;
let host: HTMLElement;
let observed: { cb: (e: { isIntersecting: boolean }[]) => void } | null = null;

beforeAll(async () => {
  GlobalRegistrator.register();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
    constructor(cb: (e: { isIntersecting: boolean }[]) => void) { observed = { cb }; }
    observe() {} disconnect() {} unobserve() {}
  };
  const { createRoot } = await import("react-dom/client");
  DeferredMount = (await import("../src/components/DeferredMount")).DeferredMount;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterAll(async () => {
  await act(async () => root.unmount());
  await GlobalRegistrator.unregister();
});

describe("DeferredMount", () => {
  test("holds a placeholder, then mounts the children when they near the screen", async () => {
    await act(async () => {
      root.render(createElement(DeferredMount, { label: "t" }, createElement("p", { id: "heavy" }, "charts")));
    });
    expect(host.querySelector("#heavy")).toBeNull();
    expect(host.querySelector("[data-deferred='t']")).not.toBeNull();
    await act(async () => { observed!.cb([{ isIntersecting: false }]); });
    expect(host.querySelector("#heavy")).toBeNull();
    await act(async () => { observed!.cb([{ isIntersecting: true }]); });
    expect(host.querySelector("#heavy")?.textContent).toBe("charts");
  });

  test("printing mounts everything", async () => {
    await act(async () => {
      root.render(createElement(DeferredMount, { label: "p", key: "p" }, createElement("p", { id: "heavy2" }, "x")));
    });
    expect(host.querySelector("#heavy2")).toBeNull();
    await act(async () => { window.dispatchEvent(new Event("beforeprint")); });
    expect(host.querySelector("#heavy2")).not.toBeNull();
  });

  test("idle mode builds the content on its own after the page is up, without any scrolling", async () => {
    await act(async () => {
      root.render(createElement(DeferredMount, { label: "i", key: "i", when: "idle" }, createElement("p", { id: "heavy3" }, "x")));
    });
    await act(async () => { await new Promise((r) => setTimeout(r, 300)); });
    expect(host.querySelector("#heavy3")).not.toBeNull();
  });
});

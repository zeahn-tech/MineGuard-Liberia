// StarRating and RatingPrompt through real React (react-dom over happy-dom).
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";

let createRoot: typeof import("react-dom/client").createRoot;
let StarRating: typeof import("../src/components/StarRating").StarRating;
let RatingPrompt: typeof import("../src/components/RatingPrompt").RatingPrompt;
let host: HTMLElement;
let root: Root;

beforeAll(async () => {
  GlobalRegistrator.register();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  createRoot = (await import("react-dom/client")).createRoot;
  StarRating = (await import("../src/components/StarRating")).StarRating;
  RatingPrompt = (await import("../src/components/RatingPrompt")).RatingPrompt;
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

async function mount(el: React.ReactElement) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(el);
  });
}
async function unmount() {
  await act(async () => root.unmount());
  host.remove();
}
const stars = () => [...host.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
const click = (el: Element) => act(async () => void (el as HTMLElement).click());
const key = (el: Element, k: string) =>
  act(async () => {
    el.dispatchEvent(new KeyboardEvent("keydown", { key: k, bubbles: true }));
  });

describe("StarRating", () => {
  test("five labelled radios in one group; exactly the chosen one is checked and tabbable", async () => {
    let v = 3;
    await mount(createElement(StarRating, { value: v, onChange: (n: number) => (v = n), label: "Rate it" }));
    expect(host.querySelector('[role="radiogroup"]')?.getAttribute("aria-label")).toBe("Rate it");
    const s = stars();
    expect(s.length).toBe(5);
    expect(s[2].getAttribute("aria-label")).toBe("3 of 5, Good");
    expect(s.map((x) => x.getAttribute("aria-checked"))).toEqual(["false", "false", "true", "false", "false"]);
    expect(s.map((x) => x.tabIndex)).toEqual([-1, -1, 0, -1, -1]);
    await click(s[4]);
    expect(v).toBe(5);
    await unmount();
  });

  test("arrow keys change the rating and stay inside 1 to 5", async () => {
    let v = 4;
    await mount(createElement(StarRating, { value: v, onChange: (n: number) => (v = n), label: "Rate it" }));
    await key(stars()[3], "ArrowRight");
    expect(v).toBe(5);
    await key(stars()[3], "ArrowRight");
    expect(v).toBe(5);
    await key(stars()[3], "ArrowLeft");
    expect(v).toBe(3);
    await unmount();
  });

  test("with no value yet the first star is the tab stop; read-only stars cannot be pressed", async () => {
    await mount(createElement(StarRating, { value: 0, label: "Rate it", readOnly: true }));
    expect(stars().map((x) => x.tabIndex)).toEqual([0, -1, -1, -1, -1]);
    expect(stars().every((x) => x.disabled)).toBe(true);
    await unmount();
  });
});

describe("RatingPrompt", () => {
  test("ask, pick, comment, save: onSubmit gets the score and the trimmed comment, then the person's rating is shown", async () => {
    const calls: Array<[number, string]> = [];
    await mount(createElement(RatingPrompt, { title: "How was it?", onSubmit: async (s: number, c: string) => void calls.push([s, c]) }));
    expect(host.textContent).toContain("How was it?");
    await click([...host.querySelectorAll("button")].find((b) => b.textContent === "Rate")!);
    const save = () => [...host.querySelectorAll("button")].find((b) => /Save rating/.test(b.textContent ?? ""))! as HTMLButtonElement;
    expect(save().disabled).toBe(true); // nothing chosen yet
    await click(stars()[3]);
    expect(save().disabled).toBe(false);
    const ta = host.querySelector("textarea")!;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
      setter.call(ta, "  Quick and clear  ");
      ta.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await click(save());
    expect(calls).toEqual([[4, "Quick and clear"]]);
    expect(host.textContent).toContain("Your rating: 4 of 5 · Very good");
    await unmount();
  });

  test("an existing rating is shown first and can be changed", async () => {
    const calls: number[] = [];
    await mount(createElement(RatingPrompt, { title: "How was it?", existing: { score: 2, comment: "Slow" }, onSubmit: async (s: number) => void calls.push(s) }));
    expect(host.textContent).toContain("Your rating: 2 of 5 · Fair");
    await click([...host.querySelectorAll("button")].find((b) => b.textContent === "Change")!);
    expect(stars()[1].getAttribute("aria-checked")).toBe("true");
    expect((host.querySelector("textarea") as HTMLTextAreaElement).value).toBe("Slow");
    await unmount();
  });

  test("a failed save keeps the choice on screen", async () => {
    await mount(createElement(RatingPrompt, { title: "How was it?", onSubmit: async () => { throw new Error("RATE_LIMITED: try again later"); } }));
    await click([...host.querySelectorAll("button")].find((b) => b.textContent === "Rate")!);
    await click(stars()[0]);
    await click([...host.querySelectorAll("button")].find((b) => /Save rating/.test(b.textContent ?? ""))!);
    expect(stars()[0].getAttribute("aria-checked")).toBe("true"); // still editing, nothing lost
    expect(host.textContent).not.toContain("Your rating:");
    await unmount();
  });
});

// ---------------------------------------------------------------------------
// Ministry notices — the composer through real React (react-dom over happy-dom), with fake backend calls passed in as
// props (no module mocking), plus the pure helpers and the contract between the screen limits and the migration.
// ---------------------------------------------------------------------------
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import {
  NOTICE_LIMITS,
  NOTICE_SEVERITIES,
  audienceLabel,
  describeNoticeError,
  reachLabel,
  readLabel,
  severityLabel,
  severityLevel,
  validateNotice,
} from "../src/lib/notices";
import { COUNTIES } from "../src/lib/counties";
import { appSource } from "./helpers/app-source";

const ROOT = join(import.meta.dir, "..");

describe("pure helpers", () => {
  const ok = { title: "Safety returns", body: "Please send your returns this month.", severity: "info" as const, counties: [] };

  test("validation says what is wrong, in plain words, and accepts a good notice", () => {
    expect(validateNotice(ok)).toEqual({});
    expect(validateNotice({ ...ok, title: "  ab " }).title).toMatch(/at least 3/);
    expect(validateNotice({ ...ok, title: "x".repeat(151) }).title).toMatch(/at most 150/);
    expect(validateNotice({ ...ok, body: "short" }).body).toMatch(/at least 10/);
    expect(validateNotice({ ...ok, body: "y".repeat(1001) }).body).toMatch(/at most 1000/);
    expect(validateNotice({ ...ok, counties: ["Atlantis"] }).counties).toBeDefined();
    expect(validateNotice({ ...ok, counties: ["Bomi", "Nimba"] })).toEqual({});
    // spaces do not count towards the minimum
    expect(validateNotice({ ...ok, body: "          " }).body).toBeDefined();
  });

  test("the limits equal the database constraints", () => {
    const sql = readFileSync(join(ROOT, "supabase/migrations/0098_ministry_notices.sql"), "utf8");
    expect(sql).toContain(`char_length(title) between ${NOTICE_LIMITS.titleMin} and ${NOTICE_LIMITS.titleMax}`);
    expect(sql).toContain(`char_length(body) between ${NOTICE_LIMITS.bodyMin} and ${NOTICE_LIMITS.bodyMax}`);
    expect(sql).toContain(`c_hourly_limit constant integer := ${NOTICE_LIMITS.perHour}`);
    expect(sql).toContain(`severity in ('info', 'warning', 'urgent')`);
    expect(NOTICE_SEVERITIES.map((s) => s.id)).toEqual(["info", "warning", "urgent"]);
  });

  test("every county in the screen list is a county the database accepts", () => {
    const seed = readFileSync(join(ROOT, "supabase/migrations/0065_site_code_hardening.sql"), "utf8");
    for (const c of COUNTIES) expect(seed).toContain(`('${c}',`);
    expect(COUNTIES).toHaveLength(15);
  });

  test("labels", () => {
    expect(audienceLabel([])).toBe("All counties");
    expect(audienceLabel(undefined)).toBe("All counties");
    expect(audienceLabel([...COUNTIES])).toBe("All counties");
    expect(audienceLabel(["Bomi"])).toBe("Bomi");
    expect(audienceLabel(["Bomi", "Bong", "Lofa"])).toBe("Bomi, Bong, Lofa");
    expect(audienceLabel(["Bomi", "Bong", "Lofa", "Nimba", "Sinoe"])).toBe("Bomi, Bong and 3 more counties");
    expect(reachLabel(1, 1)).toBe("1 administrator in 1 company");
    expect(reachLabel(9, 12)).toBe("12 administrators in 9 companies");
    expect(readLabel(1, 1)).toBe("1 of 1 has read it");
    expect(readLabel(14, 15)).toBe("14 of 15 have read it");
    expect(readLabel(0, 0)).toBe("");
    expect(readLabel(99, 15)).toBe("15 of 15 have read it"); // never more than were sent
    expect(severityLabel("urgent")).toBe("Urgent");
    expect(severityLabel("warning")).toBe("Important");
    expect(severityLabel("anything else")).toBe("Information");
    expect([severityLevel("urgent"), severityLevel("warning"), severityLevel("info")]).toEqual(["critical", "medium", "low"]);
  });

  test("database refusals become plain sentences and never leak raw text", () => {
    expect(describeNoticeError(new Error("RATE_LIMITED"))).toMatch(/10 notices an hour/);
    expect(describeNoticeError(new Error("FORBIDDEN"))).toMatch(/Ministry administrator/);
    expect(describeNoticeError(new Error("UNAUTHENTICATED"))).toMatch(/Sign in/);
    expect(describeNoticeError({ message: "NO_RECIPIENTS: no company administrator matches this audience" })).toBeDefined();
    expect(describeNoticeError(new Error('{"message":"NO_RECIPIENTS: x"}'))).toMatch(/nothing was sent/);
    expect(describeNoticeError(new Error("DELIVERY_MISMATCH: expected 3"))).toMatch(/nothing was sent/);
    expect(describeNoticeError(new Error("INVALID_INPUT: unknown county"))).toMatch(/counties/);
    for (const raw of ["Failed to fetch", "boom", "", "relation \"x\" does not exist"]) {
      const t = describeNoticeError(new Error(raw));
      expect(t).toMatch(/nothing was delivered/);
      expect(t).not.toContain("relation");
    }
  });
});

describe("the screen is wired into the app", () => {
  const read = (f: string) => readFileSync(join(ROOT, f), "utf8");
  test("routes, menus, bell icon and service worker all know the notice", () => {
    expect(appSource()).toContain('path="notices" element={<MinistryNotices />}');
    expect(appSource()).toContain('path="notices" element={<OperatorNotices />}');
    expect(read("src/pages/PortalLayout.tsx")).toContain('"/portal/notices"');
    expect(read("src/pages/operate/OperatorLayout.tsx")).toContain('"/operate/notices"');
    expect(read("src/components/NotificationBellView.tsx")).toContain("ministry_notice: Landmark");
    expect(read("public/sw.js")).toContain("ministry_notice: { body:");
    // the link every notice carries must be a route that exists and be allowed by the database
    const sql = read("supabase/migrations/0098_ministry_notices.sql");
    expect(sql).toContain("'/operate/notices'");
  });
  test("both menu entries are limited to administrators", () => {
    expect(read("src/pages/PortalLayout.tsx")).toMatch(/\/portal\/notices[^\n]*adminOnly: true/);
    expect(read("src/pages/operate/OperatorLayout.tsx")).toMatch(/\/operate\/notices[^\n]*adminOnly: true/);
  });
});

// ------------------------------------------------------------------------------------------------ composer
let createRoot: typeof import("react-dom/client").createRoot;
let NoticeComposer: typeof import("../src/pages/MinistryNotices").NoticeComposer;
let host: HTMLElement;
let root: Root;

beforeAll(async () => {
  GlobalRegistrator.register();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  createRoot = (await import("react-dom/client")).createRoot;
  NoticeComposer = (await import("../src/pages/MinistryNotices")).NoticeComposer;
});
afterAll(async () => {
  await GlobalRegistrator.unregister();
});

type Send = Parameters<typeof NoticeComposer>[0]["sendNotice"];
type Preview = Parameters<typeof NoticeComposer>[0]["previewAudience"];

async function mount(previewAudience: Preview, sendNotice: Send) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root.render(createElement(NoticeComposer, { previewAudience, sendNotice }));
  });
}
async function unmount() {
  await act(async () => root.unmount());
  host.remove();
  document.body.querySelectorAll("[role='alertdialog']").forEach((e) => e.remove());
}
const wait = (ms: number) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));
const click = (el: Element | null) => act(async () => void (el as HTMLElement).click());
async function type(el: Element | null, value: string) {
  await act(async () => {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el!.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
const $ = (sel: string) => document.querySelector(sel);
const button = (text: RegExp) => [...document.querySelectorAll("button")].find((b) => text.test(b.textContent ?? "")) as HTMLButtonElement | undefined;
const text = () => document.body.textContent ?? "";

async function fill(title = "Licence renewals", body = "Renewals close on 31 January.") {
  await type($("#notice-title"), `  ${title} `);
  await type($("#notice-body"), `${body}  `);
  await wait(320); // the audience count is debounced
}

const two: Preview = async () => ({ companies: 2, recipients: 3 });

describe("composer", () => {
  test("nothing can be sent without a title and message; the problems are shown in words", async () => {
    let sent = 0;
    await mount(two, async () => { sent++; return { id: "n", companies: 2, recipients: 3, duplicate: false }; });
    await wait(320);
    await click(button(/review and send/i)!);
    expect(text()).toMatch(/Write a title of at least 3/);
    expect(text()).toMatch(/Write a message of at least 10/);
    expect($("[role='alertdialog']")).toBeNull();
    expect(sent).toBe(0);
    await unmount();
  });

  test("the audience size is shown before sending", async () => {
    await mount(two, async () => ({ id: "n", companies: 2, recipients: 3, duplicate: false }));
    await wait(320);
    expect(text()).toContain("Reaches 3 administrators in 2 companies.");
    await unmount();
  });

  test("review shows a summary; confirming sends exactly once with trimmed text, then clears the form", async () => {
    const calls: Parameters<Send>[0][] = [];
    await mount(two, async (a) => { calls.push(a); return { id: "n1", companies: 2, recipients: 3, duplicate: false }; });
    await fill();
    await click($("#sev-warning"));
    await click(button(/review and send/i)!);
    const dialog = $("[role='alertdialog']")!;
    expect(dialog).not.toBeNull();
    expect(dialog.textContent).toContain("Licence renewals");
    expect(dialog.textContent).toContain("Important");
    expect(dialog.textContent).toContain("All counties");
    expect(dialog.textContent).toContain("3 administrators in 2 companies");
    expect(dialog.textContent).toMatch(/cannot be recalled/);
    expect(calls).toHaveLength(0); // review alone sends nothing

    await click(button(/^send notice$/i)!);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ title: "Licence renewals", body: "Renewals close on 31 January.", severity: "warning", counties: [] });
    expect(calls[0].requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect($("[role='alertdialog']")).toBeNull();
    expect(text()).toContain("Sent to 3 administrators in 2 companies.");
    expect(($("#notice-title") as HTMLInputElement).value).toBe("");
    expect(($("#notice-body") as HTMLTextAreaElement).value).toBe("");
    await unmount();
  });

  test("a double click sends once", async () => {
    let release!: () => void;
    const calls: unknown[] = [];
    await mount(two, (a) => { calls.push(a); return new Promise((res) => { release = () => res({ id: "n", companies: 2, recipients: 3, duplicate: false }); }); });
    await fill();
    await click(button(/review and send/i)!);
    const send = button(/^send notice$/i)!;
    await click(send);
    await click(button(/sending/i)!);
    await click(button(/sending/i)!);
    expect(calls).toHaveLength(1);
    expect(button(/sending/i)!.disabled).toBe(true);
    await act(async () => release());
    expect(calls).toHaveLength(1);
    await unmount();
  });

  test("a failed send keeps the text and a retry of the same notice reuses the same request id", async () => {
    const ids: string[] = [];
    let fail = true;
    await mount(two, async (a) => {
      ids.push(a.requestId);
      if (fail) throw new Error("RATE_LIMITED");
      return { id: "n", companies: 2, recipients: 3, duplicate: false };
    });
    await fill();
    await click(button(/review and send/i)!);
    await click(button(/^send notice$/i)!);
    expect($("[role='alertdialog']")).toBeNull(); // closed
    expect(($("#notice-title") as HTMLInputElement).value).toContain("Licence renewals"); // text kept
    expect(text()).not.toContain("Sent to");

    fail = false;
    await click(button(/review and send/i)!);
    await click(button(/^send notice$/i)!);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
    expect(text()).toContain("Sent to 3 administrators in 2 companies.");
    await unmount();
  });

  test("changing the text after a failure uses a NEW request id", async () => {
    const ids: string[] = [];
    await mount(two, async (a) => { ids.push(a.requestId); throw new Error("boom"); });
    await fill();
    await click(button(/review and send/i)!);
    await click(button(/^send notice$/i)!);
    await type($("#notice-title"), "A different title");
    await click(button(/review and send/i)!);
    await click(button(/^send notice$/i)!);
    expect(ids).toHaveLength(2);
    expect(ids[1]).not.toBe(ids[0]);
    await unmount();
  });

  test("going back from the summary sends nothing and keeps the text", async () => {
    let sent = 0;
    await mount(two, async () => { sent++; return { id: "n", companies: 2, recipients: 3, duplicate: false }; });
    await fill();
    await click(button(/review and send/i)!);
    await click(button(/go back and edit/i)!);
    expect($("[role='alertdialog']")).toBeNull();
    expect(sent).toBe(0);
    expect(($("#notice-title") as HTMLInputElement).value).toContain("Licence renewals");
    await unmount();
  });

  test("selected counties: nothing to send until one is chosen, then the count follows the choice", async () => {
    const asked: (string[] | undefined)[] = [];
    const preview: Preview = async (c) => { asked.push(c); return c && c.length ? { companies: 1, recipients: 1 } : { companies: 2, recipients: 3 }; };
    await mount(preview, async () => ({ id: "n", companies: 1, recipients: 1, duplicate: false }));
    await fill();
    await click($("#scope-counties"));
    expect(text()).toContain("Choose the counties to see how many administrators it reaches.");
    await click(button(/review and send/i)!);
    expect(text()).toMatch(/Choose at least one county/);
    expect($("[role='alertdialog']")).toBeNull();

    await click($("#county-Bomi"));
    await wait(320);
    expect(asked.at(-1)).toEqual(["Bomi"]);
    expect(text()).toContain("Reaches 1 administrator in 1 company.");
    await click(button(/select all/i)!);
    await wait(320);
    expect(asked.at(-1)).toHaveLength(15);
    await click(button(/^clear$/i)!);
    expect(text()).toContain("0 of 15 selected");
    await unmount();
  });

  test("an audience with nobody in it cannot be sent to", async () => {
    await mount(async () => ({ companies: 0, recipients: 0 }), async () => ({ id: "n", companies: 0, recipients: 0, duplicate: false }));
    await fill();
    expect(text()).toContain("No company administrator matches this audience");
    await click(button(/review and send/i)!);
    expect($("[role='alertdialog']")).toBeNull();
    await unmount();
  });

  test("if the audience cannot be counted, sending is not offered", async () => {
    await mount(async () => { throw new Error("offline"); }, async () => ({ id: "n", companies: 1, recipients: 1, duplicate: false }));
    await fill();
    expect(text()).toContain("Could not count the audience");
    await click(button(/review and send/i)!);
    expect($("[role='alertdialog']")).toBeNull();
    await unmount();
  });

  test("the form is labelled for screen readers", async () => {
    await mount(two, async () => ({ id: "n", companies: 2, recipients: 3, duplicate: false }));
    expect(document.querySelector("label[for='notice-title']")?.textContent).toBe("Title");
    expect(document.querySelector("label[for='notice-body']")?.textContent).toBe("Message");
    expect(document.querySelector("[aria-label='Urgency']")).not.toBeNull();
    expect(document.querySelector("[aria-label='Who receives it']")).not.toBeNull();
    expect(($("#notice-title") as HTMLInputElement).maxLength).toBe(NOTICE_LIMITS.titleMax);
    expect(($("#notice-body") as HTMLTextAreaElement).maxLength).toBe(NOTICE_LIMITS.bodyMax);
    await unmount();
  });
});

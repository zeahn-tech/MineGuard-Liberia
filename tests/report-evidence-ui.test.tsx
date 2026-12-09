// Reporter evidence screens through real React (react-dom over happy-dom): the public form's file parts and the staff view.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, createElement } from "react";
import type { Root } from "react-dom/client";
import type { ReporterFile } from "../src/lib/types";

let createRoot: typeof import("react-dom/client").createRoot;
let Picker: typeof import("../src/components/ReportFilePicker").ReportFilePicker;
let Status: typeof import("../src/components/ReportFilePicker").ReportUploadStatus;
let View: typeof import("../src/components/ReporterEvidenceSection").ReporterEvidenceView;
let host: HTMLElement;
let root: Root;

beforeAll(async () => {
  GlobalRegistrator.register();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  createRoot = (await import("react-dom/client")).createRoot;
  const pk = await import("../src/components/ReportFilePicker");
  Picker = pk.ReportFilePicker;
  Status = pk.ReportUploadStatus;
  View = (await import("../src/components/ReporterEvidenceSection")).ReporterEvidenceView;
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
const chosen = (name: string, status: "waiting" | "sending" | "sent" | "failed" = "waiting", extra = {}) => ({
  key: name,
  file: new File([new Uint8Array(2048)], name, { type: "image/jpeg" }),
  status,
  ...extra,
});

describe("the public form's file picker", () => {
  test("is optional, says plainly what is and is not removed, and lists chosen files with a remove button", async () => {
    const removed: string[] = [];
    await mount(createElement(Picker, { files: [chosen("river.jpg")], problems: [], onAdd: () => {}, onRemove: (k: string) => removed.push(k) }));
    const text = host.textContent ?? "";
    expect(text).toContain("(optional)");
    expect(text).toContain("river.jpg");
    expect(text).toContain("2 KB");
    expect(text).toContain("exactly as they are and may still carry that information");
    expect(text).toContain("not saved on this device");
    const input = host.querySelector<HTMLInputElement>("#report-files")!;
    expect(input.multiple).toBe(true);
    expect(input.accept).toContain("image/jpeg");
    expect(input.accept).not.toContain("text/html");
    await act(async () => void host.querySelector<HTMLButtonElement>('button[aria-label="Remove river.jpg"]')!.click());
    expect(removed).toEqual(["river.jpg"]);
    await unmount();
  });
  test("the add button is disabled at 5 files, and refusal reasons are announced", async () => {
    const five = Array.from({ length: 5 }, (_, i) => chosen(`p${i}.jpg`));
    await mount(createElement(Picker, { files: five, problems: ["A file was not added because it is empty."], onAdd: () => {}, onRemove: () => {} }));
    const add = [...host.querySelectorAll("button")].find((b) => b.textContent?.includes("Add photos or files"))!;
    expect(add.disabled).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("empty");
    await unmount();
  });
  test("choosing files hands them to the form", async () => {
    let got: FileList | null = null;
    await mount(createElement(Picker, { files: [], problems: [], onAdd: (l: FileList | null) => (got = l), onRemove: () => {} }));
    const input = host.querySelector<HTMLInputElement>("#report-files")!;
    const list = [new File([new Uint8Array(10)], "a.jpg", { type: "image/jpeg" })];
    Object.defineProperty(input, "files", { value: list, configurable: true });
    await act(async () => void input.dispatchEvent(new Event("change", { bubbles: true })));
    expect(got).not.toBeNull();
    expect((got as unknown as File[])[0].name).toBe("a.jpg");
    await unmount();
  });
});

describe("after the report is received", () => {
  test("each file shows its own state, a failed one offers Try again only when retrying can help", async () => {
    const retried: string[] = [];
    await mount(
      createElement(Status, {
        files: [
          chosen("a.jpg", "sent"),
          chosen("b.jpg", "sending"),
          chosen("c.jpg", "failed", { message: "No connection. Your report was received.", retryable: true }),
          chosen("d.pdf", "failed", { message: "This file did not pass the safety check and was not sent.", retryable: false }),
        ],
        onRetry: (c: { key: string }) => retried.push(c.key),
      }),
    );
    const text = host.textContent ?? "";
    expect(text).toContain("Sent");
    expect(text).toContain("Sending…");
    expect(text).toContain("did not pass the safety check");
    const retry = [...host.querySelectorAll("button")].filter((b) => b.textContent === "Try again");
    expect(retry).toHaveLength(1); // only the retryable failure
    await act(async () => void retry[0].click());
    expect(retried).toEqual(["c.jpg"]);
    expect(text).toContain("Keep this page open");
    await unmount();
  });
  test("with no files chosen nothing is shown", async () => {
    await mount(createElement(Status, { files: [], onRetry: () => {} }));
    expect(host.textContent).toBe("");
    await unmount();
  });
});

const rf = (over: Partial<ReporterFile> = {}): ReporterFile => ({
  _id: "x1", kind: "photo", label: "photo-1.jpg", mimeType: "image/jpeg", sizeBytes: 150000,
  metadataRemoved: true, scanStatus: "clean", scanEngine: "builtin-v1", createdAt: Date.now(), ...over,
});

describe("staff view of reporter evidence", () => {
  test("loading, empty, and the unverified / download-only warning", async () => {
    await mount(createElement(View, { files: undefined, opening: null, onOpen: () => {} }));
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Loading");
    await unmount();
    await mount(createElement(View, { files: [], opening: null, onOpen: () => {} }));
    expect(host.textContent).toContain("did not send any files");
    expect(host.textContent).toContain("Unverified");
    expect(host.textContent).toContain("never opened inside the app");
    await unmount();
  });
  test("a file shows only a generic label, what was removed and what was (and was not) checked; Download is the only action", async () => {
    const opened: string[] = [];
    await mount(
      createElement(View, {
        files: [rf(), rf({ _id: "x2", kind: "document", label: "document-2.pdf", metadataRemoved: false, scanStatus: "unscanned" }), rf({ _id: "x3", scanStatus: "clean", scanEngine: "builtin-v1+external" })],
        opening: null,
        onOpen: (f: ReporterFile) => opened.push(f._id),
      }),
    );
    const text = host.textContent ?? "";
    expect(text).toContain("photo-1.jpg");
    expect(text).toContain("location and device data removed");
    expect(text).toContain("sent as received (may carry location or device data)");
    expect(text).toContain("Passed content checks (not an antivirus scan)");
    expect(text).toContain("Could not be fully checked");
    expect(text).toContain("Antivirus scan: no threat found");
    expect(host.querySelectorAll("img, video, audio, iframe, embed, object")).toHaveLength(0); // never rendered inline
    const buttons = [...host.querySelectorAll("button")];
    expect(buttons).toHaveLength(3);
    expect(buttons.every((b) => b.textContent?.includes("Download"))).toBe(true);
    await act(async () => void buttons[1].click());
    expect(opened).toEqual(["x2"]);
    await unmount();
  });
  test("a flagged file says not to open it; the file being opened shows a busy button", async () => {
    await mount(createElement(View, { files: [rf({ scanStatus: "quarantined" })], opening: "x1", onOpen: () => {} }));
    expect(host.textContent).toContain("do not open");
    expect(host.querySelector("button")!.disabled).toBe(true);
    await unmount();
  });
});

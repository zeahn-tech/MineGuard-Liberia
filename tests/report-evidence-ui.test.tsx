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
// anchors the app "clicks" to open or download a file (happy-dom would try to navigate)
const clicked: Array<{ href: string; target: string; download: string; rel: string }> = [];
let realClick: typeof HTMLAnchorElement.prototype.click;

beforeAll(async () => {
  GlobalRegistrator.register();
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  createRoot = (await import("react-dom/client")).createRoot;
  const pk = await import("../src/components/ReportFilePicker");
  Picker = pk.ReportFilePicker;
  Status = pk.ReportUploadStatus;
  View = (await import("../src/components/ReporterEvidenceSection")).ReporterEvidenceView;
  realClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function (this: HTMLAnchorElement) {
    clicked.push({ href: this.href, target: this.target, download: this.download, rel: this.rel });
  };
});
afterAll(async () => {
  HTMLAnchorElement.prototype.click = realClick;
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
const pdf = (over: Partial<ReporterFile> = {}) => rf({ _id: "p1", kind: "document", label: "document-3.pdf", mimeType: "application/pdf", metadataRemoved: false, ...over });
const flush = async (ms = 30) => act(async () => void (await new Promise((r) => setTimeout(r, ms))));

const links = () => {
  const calls: Array<[string, string]> = [];
  const getLink = async (f: ReporterFile, mode: "view" | "download") => {
    calls.push([f._id, mode]);
    return `https://files.example.org/${f._id}?mode=${mode}&token=t`;
  };
  return { calls, getLink };
};
const btn = (label: string) => [...host.querySelectorAll("button")].find((b) => b.textContent?.includes(label));

describe("staff view of reporter evidence (same design as inspection and incident evidence)", () => {
  test("loading, empty, and the unverified warning", async () => {
    await mount(createElement(View, { files: undefined, getLink: links().getLink }));
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Loading");
    await unmount();
    await mount(createElement(View, { files: [], getLink: links().getLink }));
    expect(host.textContent).toContain("did not send any files");
    expect(host.textContent).toContain("Unverified");
    await unmount();
  });

  test("a photo is shown inside the card (link fetched by itself), with the same loading then picture states", async () => {
    const calls: Array<[string, string]> = [];
    let release!: (u: string) => void;
    const getLink = (f: ReporterFile, mode: "view" | "download") => {
      calls.push([f._id, mode]);
      return new Promise<string>((r) => (release = r));
    };
    await mount(createElement(View, { files: [rf()], getLink }));
    expect(host.textContent).toContain("Loading preview");
    expect(host.querySelector("img")).toBeNull();
    await act(async () => release("https://files.example.org/x1?mode=view&token=t"));
    await flush();
    const img = host.querySelector("img")!;
    expect(img.getAttribute("src")).toBe("https://files.example.org/x1?mode=view&token=t");
    expect(img.getAttribute("alt")).toBe("photo-1.jpg");
    expect(img.getAttribute("loading")).toBe("lazy");
    expect(host.textContent).not.toContain("Loading preview");
    expect(calls).toEqual([["x1", "view"]]); // one link, for viewing: not a download
    await unmount();
  });

  test("a PDF is not drawn in the card: icon tile, with Open (new tab) and Download; no link is fetched until a tap", async () => {
    const { calls, getLink } = links();
    clicked.length = 0;
    await mount(createElement(View, { files: [pdf()], getLink }));
    await flush();
    expect(host.querySelectorAll("img, iframe, embed, object, video, audio")).toHaveLength(0);
    expect(calls).toEqual([]);
    await act(async () => void btn("Open")!.click());
    await flush();
    expect(calls).toEqual([["p1", "view"]]);
    expect(clicked.at(-1)).toMatchObject({ href: "https://files.example.org/p1?mode=view&token=t", target: "_blank", rel: "noopener noreferrer", download: "" });
    await act(async () => void btn("Download")!.click());
    await flush();
    expect(calls).toEqual([["p1", "view"], ["p1", "download"]]);
    expect(clicked.at(-1)).toMatchObject({ href: "https://files.example.org/p1?mode=download&token=t", download: "document-3.pdf" });
    await unmount();
  });

  test("a photo also has Open and Download; Open reuses the fresh link already fetched", async () => {
    const { calls, getLink } = links();
    clicked.length = 0;
    await mount(createElement(View, { files: [rf()], getLink }));
    await flush();
    await act(async () => void btn("Open")!.click());
    await flush();
    expect(calls).toEqual([["x1", "view"]]); // no second link for Open
    expect(clicked.at(-1)?.href).toContain("mode=view");
    await act(async () => void btn("Download")!.click());
    await flush();
    expect(calls).toEqual([["x1", "view"], ["x1", "download"]]);
    await unmount();
  });

  test("video and audio are opened or downloaded, never played inside the card, and fetch nothing on their own", async () => {
    const { calls, getLink } = links();
    await mount(createElement(View, { files: [rf({ _id: "v1", kind: "video", label: "video-2.mp4", mimeType: "video/mp4" }), rf({ _id: "a1", kind: "audio", label: "audio-3.m4a", mimeType: "audio/mp4" })], getLink }));
    await flush();
    expect(host.querySelectorAll("img, video, audio, iframe, embed, object")).toHaveLength(0);
    expect(calls).toEqual([]);
    expect(host.querySelectorAll("button")).toHaveLength(4); // Open + Download each
    await unmount();
  });

  test("when the link cannot be made, the card says why and offers Try again, like the other evidence cards", async () => {
    let n = 0;
    const getLink = async () => {
      n++;
      if (n === 1) throw new Error("TIMEOUT");
      return "https://files.example.org/x1?ok";
    };
    await mount(createElement(View, { files: [rf()], getLink }));
    await flush();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain("Couldn't load this file");
    expect(host.textContent).toContain("did not respond in time");
    await act(async () => void btn("Try again")!.click());
    await flush(900);
    expect(host.querySelector("img")?.getAttribute("src")).toBe("https://files.example.org/x1?ok");
    await unmount();
  });

  test("if the picture itself will not load, the card says so and offers Reload", async () => {
    await mount(createElement(View, { files: [rf()], getLink: links().getLink }));
    await flush();
    await act(async () => void host.querySelector("img")!.dispatchEvent(new Event("error")));
    expect(host.textContent).toContain("can't be previewed here");
    expect(btn("Reload")).toBeTruthy();
    await unmount();
  });

  test("a flagged file is never fetched, shown, opened or downloaded", async () => {
    const { calls, getLink } = links();
    await mount(createElement(View, { files: [rf({ scanStatus: "quarantined" })], getLink }));
    await flush();
    expect(calls).toEqual([]);
    expect(host.querySelector("img")).toBeNull();
    expect(host.textContent).toContain("do not open");
    expect(btn("Open")!.disabled).toBe(true);
    expect(btn("Download")!.disabled).toBe(true);
    await unmount();
  });

  test("each file says what was removed and what was (and was not) checked", async () => {
    await mount(createElement(View, { files: [rf(), pdf({ scanStatus: "unscanned" }), rf({ _id: "x3", scanEngine: "builtin-v1+external" })], getLink: links().getLink }));
    await flush();
    const text = host.textContent ?? "";
    expect(text).toContain("location and device data removed");
    expect(text).toContain("sent as received (may carry location or device data)");
    expect(text).toContain("Passed content checks (not an antivirus scan)");
    expect(text).toContain("Could not be fully checked");
    expect(text).toContain("Antivirus scan: no threat found");
    await unmount();
  });

  test("a refresh of the list does not fetch the photo's link again", async () => {
    const { calls, getLink } = links();
    await mount(createElement(View, { files: [rf()], getLink }));
    await flush();
    await act(async () => root.render(createElement(View, { files: [{ ...rf(), createdAt: Date.now() + 1 }], getLink })));
    await flush();
    expect(calls).toEqual([["x1", "view"]]);
    await unmount();
  });
});

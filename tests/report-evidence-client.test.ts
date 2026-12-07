// ---------------------------------------------------------------------------
// Reporter evidence, browser side (migration 0077): choosing files, and sending one.
// ---------------------------------------------------------------------------
import { afterEach, describe, expect, test } from "bun:test";
import { checkChosenFiles, fitWithin, formatBytes, uploadReportFile, MAX_REPORT_FILES } from "../src/lib/report-evidence";

const file = (name: string, type: string, size = 1000) => new File([new Uint8Array(size)], name, { type });

describe("choosing files", () => {
  test("photos, video, audio and PDF are accepted", () => {
    const r = checkChosenFiles([], [file("a.jpg", "image/jpeg"), file("b.mp4", "video/mp4"), file("c.m4a", "audio/mp4"), file("d.pdf", "application/pdf")]);
    expect(r.accepted).toHaveLength(4);
    expect(r.problems).toEqual([]);
  });
  test("a name-only match is used when the phone gives no type; pages, scripts and archives are not accepted", () => {
    expect(checkChosenFiles([], [file("voice.amr", "")]).accepted).toHaveLength(1);
    const r = checkChosenFiles([], [file("page.html", "text/html"), file("run.sh", "application/x-sh"), file("a.zip", "application/zip"), file("x.svg", "image/svg+xml")]);
    expect(r.accepted).toHaveLength(0);
    expect(r.problems).toHaveLength(1); // one plain message, not four
  });
  test("empty files, files over 10 MB, more than 5 files, and more than 30 MB in total are left out with a reason", () => {
    expect(checkChosenFiles([], [file("e.jpg", "image/jpeg", 0)]).problems[0]).toContain("empty");
    const big = checkChosenFiles([], [file("v.mp4", "video/mp4", 10 * 1024 * 1024 + 1)]);
    expect(big.accepted).toHaveLength(0);
    expect(big.problems[0]).toContain("10 MB");
    const six = Array.from({ length: 6 }, (_, i) => file(`p${i}.jpg`, "image/jpeg"));
    const r = checkChosenFiles([], six);
    expect(r.accepted).toHaveLength(MAX_REPORT_FILES);
    expect(r.problems[0]).toContain("5 files");
    const heavy = Array.from({ length: 4 }, (_, i) => file(`v${i}.mp4`, "video/mp4", 9 * 1024 * 1024));
    const t = checkChosenFiles([], heavy);
    expect(t.accepted).toHaveLength(3); // 27 MB; the 4th would pass 30 MB
    expect(t.problems.join()).toContain("30 MB");
  });
  test("files already chosen count toward the limits", () => {
    const existing = Array.from({ length: 5 }, (_, i) => file(`p${i}.jpg`, "image/jpeg"));
    expect(checkChosenFiles(existing, [file("more.jpg", "image/jpeg")]).accepted).toHaveLength(0);
  });
  test("helpers", () => {
    expect(fitWithin(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(fitWithin(800, 600)).toEqual({ width: 800, height: 600 });
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
  });
});

describe("sending one file", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  const reply = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  test("success reports the label and whether metadata was removed; the code and file go as form data", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      seen = { url, init };
      return new Response(JSON.stringify({ ok: true, label: "photo-1.jpg", metadataRemoved: true }), { status: 200 });
    }) as unknown as typeof fetch;
    const out = await uploadReportFile("CR-AAAA-BBBB", file("x.jpg", "image/jpeg"));
    expect(out).toEqual({ ok: true, label: "photo-1.jpg", metadataRemoved: true });
    expect(seen!.url).toContain("/functions/v1/report-evidence-upload");
    const form = seen!.init.body as FormData;
    expect(form.get("code")).toBe("CR-AAAA-BBBB");
    expect((form.get("file") as File).name).toBe("upload"); // the reporter's own file name is never sent
    expect(JSON.stringify(Object.fromEntries(form.entries()))).not.toContain("x.jpg");
  });
  test("a refused file is not retryable; a busy network, a server error and an undeployed function are", async () => {
    globalThis.fetch = reply(415, { ok: false, error: "UNSUPPORTED_TYPE", message: "Only photos…" });
    expect(await uploadReportFile("c", file("a", "image/jpeg"))).toMatchObject({ ok: false, retryable: false });
    globalThis.fetch = reply(409, { ok: false, error: "LIMIT_REACHED", message: "Full." });
    expect(await uploadReportFile("c", file("a", "image/jpeg"))).toMatchObject({ ok: false, retryable: false, message: "Full." });
    for (const status of [429, 500, 404]) {
      globalThis.fetch = reply(status, { ok: false, error: "X" });
      expect(await uploadReportFile("c", file("a", "image/jpeg"))).toMatchObject({ ok: false, retryable: true });
    }
  });
  test("no connection never throws and says the report itself was received", async () => {
    globalThis.fetch = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    const out = await uploadReportFile("c", file("a", "image/jpeg"));
    expect(out).toMatchObject({ ok: false, error: "NETWORK", retryable: true });
    expect((out as { message: string }).message).toContain("report was received");
  });
});

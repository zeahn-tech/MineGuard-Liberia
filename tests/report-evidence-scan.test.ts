// ---------------------------------------------------------------------------
// Reporter evidence safety checks (migration 0077). These are content checks, NOT an antivirus, and the tests pin
// that honesty: what is refused, what is "clean", what is only "unscanned", and what an external engine can change.
// ---------------------------------------------------------------------------
import { afterEach, describe, expect, test } from "bun:test";
import { detectFile, stripJpeg, stripWebp } from "../supabase/functions/_shared/report-evidence/files";
import { BUILTIN_ENGINE, externalScannerFromEnv, scanBuiltin, scanFile, type ExternalScan } from "../supabase/functions/_shared/report-evidence/scan";
import { scanLabel } from "../src/lib/report-evidence";

const enc = (s: string) => Uint8Array.from([...s].map((c) => c.charCodeAt(0) & 255));
const cat = (...p: Uint8Array[]) => {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of p) {
    out.set(x, at);
    at += x.length;
  }
  return out;
};
const be32 = (n: number) => Uint8Array.from([(n >>> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255]);
const box = (type: string, payload = new Uint8Array(8)) => cat(be32(payload.length + 8), enc(type), payload);
const mp4 = () => cat(box("ftyp", enc("isom\0\0\0\0isom")), box("moov", new Uint8Array(24)), box("mdat", new Uint8Array(40)));
const pdf = (body: string) => enc(`%PDF-1.7\n${body}\n%%EOF`);
const verdict = (b: Uint8Array) => scanBuiltin(b, detectFile(b)!);

describe("hidden payloads", () => {
  test("a script, web page or program tucked inside a video or PDF is refused", () => {
    for (const evil of ["<script>alert(1)</script>", "<?php system($_GET[1]); ?>", "This program cannot be run in DOS mode", "\x7fELF\x02\x01\x01\0", "#!/bin/sh\nrm -rf /", "powershell.exe -enc AAAA"]) {
      const v = verdict(cat(mp4(), enc(evil)));
      expect(v.ok).toBe(false);
      const p = verdict(pdf(`1 0 obj << /Length 5 >> stream\n${evil}\nendstream`));
      expect(p.ok).toBe(false);
    }
  });
  test("a JPEG with a payload appended after its end marker is cut before it is stored", () => {
    const jpeg = cat(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1, 0xff, 0xdb, 0, 3, 0, 0xff, 0xda, 0, 3, 1, 0x11, 0x22, 0xff, 0xd9]), enc("<script>steal()</script>MZ\x90\0This program cannot be run in DOS mode"));
    const out = stripJpeg(jpeg)!;
    expect(Buffer.from(out).includes("script")).toBe(false);
    expect(Buffer.from(out).includes("DOS mode")).toBe(false);
    expect([out[out.length - 2], out[out.length - 1]]).toEqual([0xff, 0xd9]);
  });
  test("a JPEG that never ends is refused", () => {
    expect(stripJpeg(Uint8Array.from([0xff, 0xd8, 0xff, 0xda, 0, 3, 1, 0x11, 0x22, 0x33]))).toBeNull();
  });
  test("WebP bytes after the size the file declares are never kept", () => {
    const le32 = (n: number) => Uint8Array.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255]);
    const chunk = cat(enc("VP8 "), le32(4), Uint8Array.from([1, 2, 3, 4]));
    const body = cat(enc("WEBP"), chunk);
    const webp = cat(enc("RIFF"), le32(body.length), body, enc("<script>x</script>"));
    expect(Buffer.from(stripWebp(webp)!).includes("script")).toBe(false);
  });
});

describe("PDF active content", () => {
  test.each(["/JavaScript", "/JS (app.alert(1))", "/OpenAction 5 0 R", "/Launch", "/EmbeddedFile", "/AA << >>", "/SubmitForm", "/XFA"])(
    "%s is refused",
    (frag) => {
      expect(verdict(pdf(`1 0 obj << ${frag} >> endobj`)).ok).toBe(false);
    },
  );
  test("the same words disguised with #-escapes are refused too", () => {
    expect(verdict(pdf("1 0 obj << /Java#53cript (x) >> endobj")).ok).toBe(false);
    expect(verdict(pdf("1 0 obj << /#4A#61vaScript (x) >> endobj")).ok).toBe(false);
  });
  test("names that merely start the same way are not mistaken for them", () => {
    const v = verdict(pdf("1 0 obj << /JSONish 1 /Authors (A) /AAPL 2 >> endobj"));
    expect(v).toMatchObject({ ok: true, status: "clean" });
  });
  test("a plain PDF with a web link is clean; one with compressed objects is only 'unscanned'", () => {
    expect(verdict(pdf("1 0 obj << /Type /Annot /A << /URI (https://example.org) >> >> endobj"))).toMatchObject({ ok: true, status: "clean", engine: BUILTIN_ENGINE });
    expect(verdict(pdf("1 0 obj << /Type /ObjStm /N 3 /First 20 >> endobj"))).toMatchObject({ ok: true, status: "unscanned" });
    expect(verdict(pdf("trailer << /Encrypt 9 0 R >>"))).toMatchObject({ ok: true, status: "unscanned" });
  });
});

describe("media structure", () => {
  test("a well-formed MP4 is clean; a truncated or lying one is refused", () => {
    expect(verdict(mp4())).toMatchObject({ ok: true, status: "clean" });
    expect(verdict(mp4().subarray(0, mp4().length - 5)).ok).toBe(false);
    const lying = mp4();
    lying[0] = 0x7f; // first box claims a size far past the end
    expect(verdict(lying).ok).toBe(false);
  });
  test("a WAV whose size matches is clean; formats with no parser here are 'unscanned', never 'clean'", () => {
    const le32 = (n: number) => Uint8Array.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255]);
    const body = cat(enc("WAVEfmt "), new Uint8Array(20));
    const wav = cat(enc("RIFF"), le32(body.length), body);
    expect(verdict(wav)).toMatchObject({ ok: true, status: "clean" });
    expect(verdict(enc("OggS\0\x02\0\0\0\0\0\0\0\0"))).toMatchObject({ ok: true, status: "unscanned" });
    expect(verdict(enc("#!AMR\n\0\0\0\0\0\0\0\0"))).toMatchObject({ ok: true, status: "unscanned" });
  });
});

describe("an external antivirus engine", () => {
  const photo = cat(Uint8Array.from([0xff, 0xd8, 0xff]), new Uint8Array(20));
  const d = { kind: "photo", mime: "image/jpeg", ext: "jpg" } as const;
  const engine = (r: "clean" | "infected" | "error"): ExternalScan => async () => r;
  test("no engine configured: built-in result only, and it is never labelled as antivirus-scanned", async () => {
    const v = await scanFile(photo, d, null, { required: false });
    expect(v).toMatchObject({ ok: true, status: "clean", engine: BUILTIN_ENGINE });
    expect(scanLabel({ scanStatus: "clean", scanEngine: BUILTIN_ENGINE }).text).toContain("not an antivirus");
  });
  test("infected refuses the file; clean upgrades the label", async () => {
    expect(await scanFile(photo, d, engine("infected"), { required: false })).toMatchObject({ ok: false });
    const v = await scanFile(photo, d, engine("clean"), { required: false });
    expect(v).toMatchObject({ ok: true, status: "clean", engine: `${BUILTIN_ENGINE}+external` });
    expect(scanLabel({ scanStatus: "clean", scanEngine: `${BUILTIN_ENGINE}+external` }).text).toContain("Antivirus scan");
  });
  test("engine down: kept with the built-in result when optional; refused as retryable when required", async () => {
    expect(await scanFile(photo, d, engine("error"), { required: false })).toMatchObject({ ok: true, engine: BUILTIN_ENGINE });
    expect(await scanFile(photo, d, engine("error"), { required: true })).toMatchObject({ ok: false, retry: true });
    const throwing: ExternalScan = async () => {
      throw new Error("down");
    };
    expect(await scanFile(photo, d, throwing, { required: true })).toMatchObject({ ok: false, retry: true });
  });
  test("a built-in refusal is final even if the engine would say clean", async () => {
    const bad = cat(mp4(), enc("<script>x</script>"));
    expect(await scanFile(bad, detectFile(bad)!, engine("clean"), { required: false })).toMatchObject({ ok: false });
  });
  test("labels are never stronger than what ran", () => {
    expect(scanLabel({ scanStatus: "unscanned", scanEngine: BUILTIN_ENGINE }).tone).toBe("care");
    expect(scanLabel({ scanStatus: "quarantined", scanEngine: "x" }).tone).toBe("danger");
  });
});

describe("the external engine adapter", () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });
  test("only an https address counts as configured", () => {
    expect(externalScannerFromEnv({ url: "" })).toBeNull();
    expect(externalScannerFromEnv({ url: "http://scan.local/x" })).toBeNull();
    expect(externalScannerFromEnv({ url: "https://scan.example.org/scan" })).not.toBeNull();
  });
  test("sends the file with the token and maps the answer; anything odd is an error", async () => {
    let auth = "";
    const answer = (body: unknown, status = 200) =>
      (async (_u: string, init: RequestInit) => {
        auth = (init.headers as Record<string, string>).Authorization ?? "";
        return new Response(JSON.stringify(body), { status });
      }) as unknown as typeof fetch;
    const scan = externalScannerFromEnv({ url: "https://scan.example.org/scan", token: "tok" })!;
    globalThis.fetch = answer({ status: "clean" });
    expect(await scan(Uint8Array.from([1]))).toBe("clean");
    expect(auth).toBe("Bearer tok");
    globalThis.fetch = answer({ status: "infected" });
    expect(await scan(Uint8Array.from([1]))).toBe("infected");
    globalThis.fetch = answer({ status: "maybe" });
    expect(await scan(Uint8Array.from([1]))).toBe("error");
    globalThis.fetch = answer({}, 500);
    expect(await scan(Uint8Array.from([1]))).toBe("error");
    globalThis.fetch = (async () => {
      throw new Error("timeout");
    }) as unknown as typeof fetch;
    expect(await scan(Uint8Array.from([1]))).toBe("error");
  });
});

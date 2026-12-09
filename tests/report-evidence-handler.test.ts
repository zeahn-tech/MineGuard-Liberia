// ---------------------------------------------------------------------------
// Reporter evidence upload (migration 0077): file type detection, metadata removal, and the handler's ordering.
// ---------------------------------------------------------------------------
import { describe, expect, test } from "bun:test";
import { detectFile, sanitizeFile, stripJpeg, stripPng, stripWebp, sha256Hex } from "../supabase/functions/_shared/report-evidence/files";
import { handleReportEvidenceUpload, MAX_FILE_BYTES, type UploadDeps } from "../supabase/functions/_shared/report-evidence/handler";

const enc = (s: string) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)));
const cat = (...p: Uint8Array[]) => {
  const out = new Uint8Array(p.reduce((n, x) => n + x.length, 0));
  let at = 0;
  for (const x of p) {
    out.set(x, at);
    at += x.length;
  }
  return out;
};
const has = (b: Uint8Array, s: string) => Buffer.from(b).includes(s);
const seg = (marker: number, payload: Uint8Array) => cat(Uint8Array.from([0xff, marker, (payload.length + 2) >> 8, (payload.length + 2) & 0xff]), payload);

const SCAN = Uint8Array.from([0x11, 0x22, 0x33, 0xff, 0x00, 0x44]); // pretend compressed pixels (with a stuffed 0xFF00)
/** A JPEG with JFIF, an EXIF block carrying GPS, an XMP block, a comment and an Adobe flag, then image data. */
function jpegWithExif() {
  return cat(
    Uint8Array.from([0xff, 0xd8]),
    seg(0xe0, enc("JFIF\0\x01\x01\0\0\x01\0\x01\0\0")),
    seg(0xe1, enc("Exif\0\0GPSLatitude=6.3N GPSLongitude=10.8W Make=Tecno")),
    seg(0xe1, enc("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>owner John</x:xmpmeta>")),
    seg(0xfe, enc("shot by John 0777000111")),
    seg(0xee, enc("Adobe\0\x64\0\0\0\0\x01")),
    seg(0xdb, new Uint8Array(65)),
    seg(0xda, Uint8Array.from([1, 1, 0, 0, 0x3f, 0])),
    SCAN,
    Uint8Array.from([0xff, 0xd9]),
  );
}
const chunk = (type: string, data: Uint8Array) =>
  cat(Uint8Array.from([(data.length >>> 24) & 255, (data.length >> 16) & 255, (data.length >> 8) & 255, data.length & 255]), enc(type), data, Uint8Array.from([9, 9, 9, 9]));
function pngWithText() {
  return cat(
    Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", new Uint8Array(13)),
    chunk("tEXt", enc("Author\0John Doe phone 0777000111")),
    chunk("eXIf", enc("GPS 6.3 -10.8")),
    chunk("tIME", new Uint8Array(7)),
    chunk("IDAT", Uint8Array.from([1, 2, 3, 4])),
    chunk("IEND", new Uint8Array(0)),
  );
}
const le32 = (n: number) => Uint8Array.from([n & 255, (n >> 8) & 255, (n >> 16) & 255, (n >> 24) & 255]);
const wchunk = (type: string, data: Uint8Array) => cat(enc(type), le32(data.length), data, data.length % 2 ? Uint8Array.from([0]) : new Uint8Array(0));
function webpWithExif() {
  const body = cat(
    enc("WEBP"),
    wchunk("VP8X", Uint8Array.from([0x08 | 0x04 | 0x10, 0, 0, 0, 1, 0, 0, 1, 0, 0])),
    wchunk("VP8 ", Uint8Array.from([5, 6, 7, 8])),
    wchunk("EXIF", enc("GPS 6.3 -10.8 Make=Tecno")),
    wchunk("XMP ", enc("<xmp>owner</xmp>")),
  );
  return cat(enc("RIFF"), le32(body.length), body);
}

describe("what a file really is (decided from its bytes, never its name)", () => {
  test("photos, video, audio and PDF are recognised", () => {
    expect(detectFile(jpegWithExif())?.mime).toBe("image/jpeg");
    expect(detectFile(pngWithText())?.mime).toBe("image/png");
    expect(detectFile(webpWithExif())?.mime).toBe("image/webp");
    expect(detectFile(enc("%PDF-1.7\n1 0 obj"))?.kind).toBe("document");
    expect(detectFile(cat(Uint8Array.from([0, 0, 0, 24]), enc("ftypisom\0\0\0\0")))?.mime).toBe("video/mp4");
    expect(detectFile(cat(Uint8Array.from([0, 0, 0, 24]), enc("ftypM4A \0\0\0\0")))?.kind).toBe("audio");
    expect(detectFile(enc("OggS\0\x02\0\0\0\0\0\0"))?.kind).toBe("audio");
    expect(detectFile(enc("#!AMR\n\0\0\0\0\0\0\0"))?.mime).toBe("audio/amr");
  });
  test("web pages, scripts, SVG, archives, programs and tiny junk are refused", () => {
    for (const bad of [
      "<!DOCTYPE html><html><script>alert(1)</script>",
      "<svg xmlns='http://www.w3.org/2000/svg'><script/></svg>",
      "PK\x03\x04 office or zip archive....",
      "MZ\x90\0\x03\0\0\0 program.exe.......",
      "#!/bin/sh\nrm -rf / ; echo ....",
      "GIF89a\x01\0\x01\0\0\0\0",
      "short",
    ]) {
      expect(detectFile(enc(bad))).toBeNull();
    }
  });
});

describe("photos lose their embedded metadata", () => {
  test("JPEG: EXIF/GPS, XMP and comment are gone; picture data and colour flag are intact", () => {
    const src = jpegWithExif();
    expect(has(src, "GPSLatitude")).toBe(true);
    const out = stripJpeg(src)!;
    for (const secret of ["Exif", "GPS", "Tecno", "owner John", "0777000111", "xmpmeta"]) expect(has(out, secret)).toBe(false);
    expect(has(out, "JFIF")).toBe(true);
    expect(has(out, "Adobe")).toBe(true);
    expect(Buffer.from(out).includes(Buffer.from(SCAN))).toBe(true);
    expect([out[0], out[1], out[out.length - 2], out[out.length - 1]]).toEqual([0xff, 0xd8, 0xff, 0xd9]);
    expect(detectFile(out)?.mime).toBe("image/jpeg");
  });
  test("PNG: text, EXIF and time chunks are gone; header, pixels and end are intact", () => {
    const out = stripPng(pngWithText())!;
    for (const secret of ["John", "0777000111", "GPS", "tEXt", "eXIf", "tIME"]) expect(has(out, secret)).toBe(false);
    for (const keep of ["IHDR", "IDAT", "IEND"]) expect(has(out, keep)).toBe(true);
  });
  test("WebP: EXIF and XMP are gone, the flags are cleared and the RIFF size is right", () => {
    const out = stripWebp(webpWithExif())!;
    for (const secret of ["GPS", "Tecno", "owner", "EXIF", "XMP "]) expect(has(out, secret)).toBe(false);
    expect(has(out, "VP8 ")).toBe(true);
    const size = out[4] | (out[5] << 8) | (out[6] << 16) | (out[7] << 24);
    expect(size).toBe(out.length - 8);
    const vp8x = Buffer.from(out).indexOf("VP8X");
    expect(out[vp8x + 8] & (0x08 | 0x04)).toBe(0);
    expect(out[vp8x + 8] & 0x10).toBe(0x10); // the alpha flag we did not touch
  });
  test("a damaged photo is refused, never stored as it came; video/audio/PDF are kept as sent and flagged not-stripped", () => {
    const broken = cat(Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff]), enc("not really a jpeg at all"));
    expect(sanitizeFile(broken, detectFile(broken)!)).toBeNull();
    const pdf = enc("%PDF-1.7 hello world body");
    const res = sanitizeFile(pdf, detectFile(pdf)!)!;
    expect(res.stripped).toBe(false);
    expect(res.bytes).toBe(pdf);
    expect(sanitizeFile(jpegWithExif(), detectFile(jpegWithExif())!)?.stripped).toBe(true);
  });
});

function deps(over: Partial<UploadDeps> = {}) {
  const calls: string[] = [];
  const stored: Record<string, Uint8Array> = {};
  const rows: Array<Record<string, unknown>> = [];
  const d: UploadDeps = {
    claim: async () => {
      calls.push("claim");
      return { data: { reportId: "r-1", next: 2 }, error: null };
    },
    store: async (path, bytes) => {
      calls.push("store");
      stored[path] = bytes;
      return { error: null };
    },
    remove: async (path) => {
      calls.push("remove");
      delete stored[path];
    },
    insertRow: async (row) => {
      calls.push("insert");
      rows.push(row);
      return { error: null };
    },
    scan: async () => ({ ok: true as const, status: "clean" as const, engine: "builtin-v1" }),
    randomId: () => "uuid-1",
    ...over,
  };
  return { d, calls, stored, rows };
}
const CODE = "CR-55F3-38FF-145F-0E41-7EC2";

describe("the upload handler", () => {
  test("a good photo: claimed, metadata removed, stored, recorded with a generic label and no original name", async () => {
    const { d, calls, stored, rows } = deps();
    const r = await handleReportEvidenceUpload(d, { code: CODE, bytes: jpegWithExif(), sourceKey: "k" });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, label: "photo-2.jpg", kind: "photo", metadataRemoved: true, scanStatus: "clean" });
    expect(calls).toEqual(["claim", "store", "insert"]);
    const path = Object.keys(stored)[0];
    expect(path).toBe("public-reports/r-1/uuid-1.jpg");
    expect(has(stored[path], "GPS")).toBe(false);
    expect(rows[0]).toMatchObject({ report_id: "r-1", kind: "photo", file_label: "photo-2.jpg", mime_type: "image/jpeg", metadata_stripped: true, scan_status: "clean", scan_engine: "builtin-v1" });
    expect(rows[0].sha256).toBe(await sha256Hex(stored[path])); // the hash describes the stored bytes
    expect(Object.keys(rows[0])).not.toContain("file_name");
  });

  test("refusals that happen BEFORE the database is touched: no file, too large, wrong type, bad code", async () => {
    const { d, calls } = deps();
    expect((await handleReportEvidenceUpload(d, { code: CODE, bytes: null, sourceKey: "k" })).status).toBe(400);
    expect((await handleReportEvidenceUpload(d, { code: CODE, bytes: new Uint8Array(MAX_FILE_BYTES + 1), sourceKey: "k" })).status).toBe(413);
    expect((await handleReportEvidenceUpload(d, { code: CODE, bytes: enc("<html><script>x</script></html>"), sourceKey: "k" })).status).toBe(415);
    expect((await handleReportEvidenceUpload(d, { code: "x", bytes: jpegWithExif(), sourceKey: "k" })).status).toBe(409);
    expect((await handleReportEvidenceUpload(d, { code: 42, bytes: jpegWithExif(), sourceKey: "k" })).status).toBe(409);
    expect(calls).toEqual([]);
  });

  test("database refusals map to clear answers and nothing is stored", async () => {
    for (const [msg, status, err] of [
      ["NOT_ACCEPTING: this report cannot take more files", 409, "NOT_ACCEPTING"],
      ["LIMIT_REACHED: a report can carry at most 5 files", 409, "LIMIT_REACHED"],
      ["RATE_LIMITED: too many uploads", 429, "RATE_LIMITED"],
      ["something unexpected", 500, "INTERNAL"],
    ] as const) {
      const { d, calls } = deps({ claim: async () => ({ data: null, error: { message: msg } }) });
      const r = await handleReportEvidenceUpload(d, { code: CODE, bytes: jpegWithExif(), sourceKey: "k" });
      expect([r.status, r.body.error]).toEqual([status, err]);
      expect(calls).toEqual([]);
    }
  });

  test("if recording fails, the stored bytes are removed again (no orphan files)", async () => {
    const { d, calls, stored } = deps({ insertRow: async () => ({ error: { message: "boom" } }) });
    const r = await handleReportEvidenceUpload(d, { code: CODE, bytes: jpegWithExif(), sourceKey: "k" });
    expect(r.status).toBe(500);
    expect(calls).toEqual(["claim", "store", "remove"]);
    expect(Object.keys(stored)).toEqual([]);
  });

  test("a sixth file that slips past the claim is stopped by the row cap and its bytes removed", async () => {
    const { d, calls } = deps({ insertRow: async () => ({ error: { message: "LIMIT_REACHED: a report can carry at most 5 files" } }) });
    const r = await handleReportEvidenceUpload(d, { code: CODE, bytes: jpegWithExif(), sourceKey: "k" });
    expect([r.status, r.body.error]).toEqual([409, "LIMIT_REACHED"]);
    expect(calls).toEqual(["claim", "store", "remove"]);
  });

  test("a PDF is stored as sent and reported as metadata NOT removed", async () => {
    const { d } = deps();
    const r = await handleReportEvidenceUpload(d, { code: CODE, bytes: enc("%PDF-1.7 lab result body..."), sourceKey: "k" });
    expect(r.body).toMatchObject({ ok: true, kind: "document", metadataRemoved: false });
  });
});

describe("the safety check inside the handler", () => {
  test("a refused file is never stored, and the answer does not say what was found", async () => {
    const { d, calls } = deps({ scan: async () => ({ ok: false as const, reason: "hidden script or program inside the file" }) });
    const r = await handleReportEvidenceUpload(d, { code: CODE, bytes: jpegWithExif(), sourceKey: "k" });
    expect([r.status, r.body.error]).toEqual([422, "FAILED_SAFETY_CHECK"]);
    expect(JSON.stringify(r.body)).not.toContain("script");
    expect(calls).toEqual(["claim"]);
  });
  test("a scanner that is required but down is retryable, and nothing is stored", async () => {
    const { d, calls } = deps({ scan: async () => ({ ok: false as const, reason: "scanner unavailable" as const, retry: true as const }) });
    const r = await handleReportEvidenceUpload(d, { code: CODE, bytes: jpegWithExif(), sourceKey: "k" });
    expect([r.status, r.body.error]).toEqual([503, "SCANNER_UNAVAILABLE"]);
    expect(calls).toEqual(["claim"]);
  });
  test("what is scanned is exactly what is stored (the metadata-free bytes)", async () => {
    let scanned: Uint8Array | null = null;
    const { d, stored } = deps({
      scan: async (bytes) => {
        scanned = bytes;
        return { ok: true as const, status: "unscanned" as const, engine: "builtin-v1" };
      },
    });
    const r = await handleReportEvidenceUpload(d, { code: CODE, bytes: jpegWithExif(), sourceKey: "k" });
    expect(r.body).toMatchObject({ scanStatus: "unscanned" });
    expect(Buffer.from(scanned!).equals(Buffer.from(Object.values(stored)[0]))).toBe(true);
  });
});

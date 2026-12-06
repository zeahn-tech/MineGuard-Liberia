// ---------------------------------------------------------------------------
// Safety checks for reporter files (migration 0076). READ THIS BEFORE TRUSTING THE WORD "CLEAN".
//
// This is NOT an antivirus. It cannot recognise a known virus. It is a built-in, dependency-free CONTENT CHECK that
// refuses the commonest ways a harmless-looking upload is turned into a weapon, and that is honest about what it could
// not look inside:
//   * a file that carries a hidden web page, script, program or archive signature is refused;
//   * a PDF with active content (JavaScript, auto-run actions, launch actions, embedded files, forms that submit data)
//     is refused, including when those words are disguised with #-escapes;
//   * a video/audio container whose structure does not hold together is refused;
//   * photos are already cut at their end marker and stripped (files.ts), so appended payloads never reach storage.
// A file the checks could not fully inspect (a PDF whose objects are compressed, an audio/video format with no parser
// here) is reported as "unscanned", never "clean", and the app tells staff so.
// A real antivirus engine can be plugged in with REPORT_SCAN_URL (see the contract below): when it is configured, an
// "infected" verdict refuses the file and a "clean" verdict upgrades the file to "scanned by the external engine".
// ---------------------------------------------------------------------------
import type { Detected } from "./files.ts";

export type ScanStatus = "clean" | "unscanned";
export type ScanVerdict =
  | { ok: true; status: ScanStatus; engine: string; note?: string }
  | { ok: false; reason: string };

export const BUILTIN_ENGINE = "builtin-v1";

const latin1 = (b: Uint8Array) => {
  let s = "";
  const CH = 0x8000;
  for (let i = 0; i < b.length; i += CH) s += String.fromCharCode(...b.subarray(i, i + CH));
  return s;
};

/** Strong markers of a script, program or web page hidden inside a media file. Each is long enough that a genuine photo,
 *  video or recording will not contain it by chance. */
const HIDDEN_PAYLOAD = [
  /<script[\s>]/i,
  /<\?php/i,
  /<%@|<%=/,
  /<iframe[\s>]/i,
  /javascript\s*:/i,
  /This program cannot be run in DOS mode/,
  /#!\/bin\/(sh|bash)/,
  /powershell(\.exe)?\s+-/i,
  /cmd(\.exe)?\s+\/c\s/i,
];

/** Fixed byte strings (program and archive headers). Kept as plain strings, not patterns, because they hold control bytes. */
const HIDDEN_BYTES = ["\x7fELF\x01\x01\x01", "\x7fELF\x02\x01\x01", "MSCF\0\0\0\0"];

/** PDF names that run code, fetch things or hide files. Matched after #xx escapes are decoded. */
const PDF_ACTIVE = [
  "/JavaScript", "/JS", "/OpenAction", "/AA", "/Launch", "/EmbeddedFile", "/EmbeddedFiles", "/RichMedia",
  "/XFA", "/SubmitForm", "/ImportData", "/GoToR", "/GoToE", "/Movie", "/Sound", "/Rendition", "/FileAttachment",
];

function decodePdfNames(text: string): string {
  return text.replace(/#([0-9A-Fa-f]{2})/g, (_, h: string) => String.fromCharCode(parseInt(h, 16)));
}

function scanPdf(bytes: Uint8Array): ScanVerdict {
  const text = decodePdfNames(latin1(bytes));
  for (const name of PDF_ACTIVE) {
    // a PDF name ends at whitespace, a delimiter or the end; "/JS" must not match "/JSON" style prefixes
    const re = new RegExp(name.replace("/", "\\/") + "(?![A-Za-z0-9])");
    if (re.test(text)) return { ok: false, reason: `PDF active content ${name}` };
  }
  // Objects inside compressed object streams cannot be read here, so the file cannot be called fully checked.
  if (/\/ObjStm(?![A-Za-z0-9])/.test(text) || /\/Encrypt(?![A-Za-z0-9])/.test(text)) {
    return { ok: true, status: "unscanned", engine: BUILTIN_ENGINE, note: "PDF has compressed or encrypted parts that could not be inspected" };
  }
  return { ok: true, status: "clean", engine: BUILTIN_ENGINE };
}

/** ISO base media (MP4, MOV, 3GP, M4A): top-level boxes must follow one another and end exactly at the end of the file. */
function boxesWellFormed(b: Uint8Array): boolean {
  let i = 0;
  let sawMedia = false;
  let boxes = 0;
  while (i + 8 <= b.length) {
    let size = ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
    if (!/^[\x20-\x7e]{4}$/.test(type)) return false;
    if (size === 1) {
      if (i + 16 > b.length) return false;
      const hi = ((b[i + 8] << 24) | (b[i + 9] << 16) | (b[i + 10] << 8) | b[i + 11]) >>> 0;
      const lo = ((b[i + 12] << 24) | (b[i + 13] << 16) | (b[i + 14] << 8) | b[i + 15]) >>> 0;
      if (hi !== 0) return false; // > 4 GB cannot be a file we accepted
      size = lo;
    } else if (size === 0) {
      size = b.length - i; // box runs to the end of the file
    }
    if (size < 8 || i + size > b.length) return false;
    if (type === "moov" || type === "mdat" || type === "moof") sawMedia = true;
    boxes++;
    i += size;
  }
  return i === b.length && boxes >= 2 && sawMedia;
}

function wavWellFormed(b: Uint8Array): boolean {
  const declared = ((b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24)) >>> 0) + 8;
  return declared === b.length || declared + 1 === b.length;
}

/** The built-in checks. Never throws. */
export function scanBuiltin(bytes: Uint8Array, d: Detected): ScanVerdict {
  const text = latin1(bytes);
  for (const re of HIDDEN_PAYLOAD) {
    if (d.kind === "document" && d.mime === "application/pdf" && re.source.startsWith("javascript")) continue; // PDF rules below cover it
    if (re.test(text)) return { ok: false, reason: "hidden script or program inside the file" };
  }
  for (const sig of HIDDEN_BYTES) {
    if (text.includes(sig)) return { ok: false, reason: "hidden script or program inside the file" };
  }
  if (d.mime === "application/pdf") return scanPdf(bytes);
  if (d.mime === "video/mp4" || d.mime === "video/quicktime" || d.mime === "video/3gpp" || d.mime === "audio/mp4") {
    return boxesWellFormed(bytes) ? { ok: true, status: "clean", engine: BUILTIN_ENGINE } : { ok: false, reason: "damaged or disguised media file" };
  }
  if (d.mime === "audio/wav") {
    return wavWellFormed(bytes) ? { ok: true, status: "clean", engine: BUILTIN_ENGINE } : { ok: false, reason: "damaged or disguised media file" };
  }
  if (d.kind === "photo") return { ok: true, status: "clean", engine: BUILTIN_ENGINE }; // rewritten by sanitizeFile; appended data already cut
  // WebM, Ogg, MP3, AMR: no parser here. Hidden-payload markers were checked; structure was not.
  return { ok: true, status: "unscanned", engine: BUILTIN_ENGINE, note: "format has no structural check" };
}

/**
 * External antivirus contract (optional). Set REPORT_SCAN_URL (and REPORT_SCAN_TOKEN) to an HTTPS service that accepts
 *   POST multipart/form-data  field "file"   (header  Authorization: Bearer <token>  when a token is set)
 * and answers HTTP 200 with JSON  {"status":"clean"}  or  {"status":"infected"}. A small adapter in front of ClamAV's
 * clamd does this. Anything else (timeout, error, odd answer) is "error". The file bytes leave this function only to that
 * URL, so it must be an endpoint the Ministry controls.
 */
export type ExternalScan = (bytes: Uint8Array) => Promise<"clean" | "infected" | "error">;

export async function scanFile(
  bytes: Uint8Array,
  d: Detected,
  external: ExternalScan | null,
  opts: { required: boolean },
): Promise<ScanVerdict | { ok: false; reason: "scanner unavailable"; retry: true }> {
  const built = scanBuiltin(bytes, d);
  if (!built.ok) return built;
  if (!external) return built;
  const ext = await external(bytes).catch(() => "error" as const);
  if (ext === "infected") return { ok: false, reason: "flagged by the antivirus engine" };
  if (ext === "clean") return { ok: true, status: "clean", engine: `${BUILTIN_ENGINE}+external` };
  if (opts.required) return { ok: false, reason: "scanner unavailable", retry: true };
  // Engine configured but down and not required: keep the built-in result, and say plainly that the engine did not run.
  return { ...built, note: "external engine did not answer" };
}

/** Build the optional external scanner from the function's environment. Returns null when none is configured. */
export function externalScannerFromEnv(env: { url?: string | null; token?: string | null; timeoutMs?: number }): ExternalScan | null {
  const url = (env.url ?? "").trim();
  if (!url.startsWith("https://")) return null;
  const token = (env.token ?? "").trim();
  return async (bytes) => {
    const form = new FormData();
    form.append("file", new File([bytes], "scan.bin"));
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), env.timeoutMs ?? 15000);
    try {
      const res = await fetch(url, { method: "POST", body: form, signal: ctl.signal, headers: token ? { Authorization: `Bearer ${token}` } : {} });
      if (!res.ok) return "error";
      const body = (await res.json().catch(() => null)) as { status?: string } | null;
      return body?.status === "clean" ? "clean" : body?.status === "infected" ? "infected" : "error";
    } catch {
      return "error";
    } finally {
      clearTimeout(timer);
    }
  };
}

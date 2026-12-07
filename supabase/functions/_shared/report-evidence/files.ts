// ---------------------------------------------------------------------------
// Reporter evidence: what a file really is, and what we remove from it (migration 0077).
// Pure functions over bytes, so they are testable without a Deno runtime.
//
//  * The file's TYPE is decided from its first bytes, never from the name or the type the browser claims.
//    Only photos, short video, audio and PDF are accepted. Anything else (web pages, scripts, SVG, archives,
//    office files, programs) is refused.
//  * Photos (JPEG, PNG, WebP) have their embedded METADATA removed on the server: camera/phone model, time, and
//    above all GPS position. Video, audio and PDF are kept exactly as sent because removing their metadata safely
//    needs a media toolkit; the reporter is told this plainly before sending.
// ---------------------------------------------------------------------------

export type EvidenceKind = "photo" | "video" | "audio" | "document";
export interface Detected {
  kind: EvidenceKind;
  mime: string;
  ext: string;
}

const eq = (b: Uint8Array, at: number, sig: number[]) => sig.every((v, i) => b[at + i] === v);
const ascii = (b: Uint8Array, at: number, s: string) => [...s].every((c, i) => b[at + i] === c.charCodeAt(0));

/** Decide the real type from the first bytes. Returns null for anything not on the allow-list. */
export function detectFile(b: Uint8Array): Detected | null {
  if (b.length < 12) return null;
  if (eq(b, 0, [0xff, 0xd8, 0xff])) return { kind: "photo", mime: "image/jpeg", ext: "jpg" };
  if (eq(b, 0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return { kind: "photo", mime: "image/png", ext: "png" };
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP")) return { kind: "photo", mime: "image/webp", ext: "webp" };
  if (ascii(b, 0, "%PDF-")) return { kind: "document", mime: "application/pdf", ext: "pdf" };
  if (ascii(b, 0, "RIFF") && ascii(b, 8, "WAVE")) return { kind: "audio", mime: "audio/wav", ext: "wav" };
  if (ascii(b, 0, "OggS")) return { kind: "audio", mime: "audio/ogg", ext: "ogg" };
  if (ascii(b, 0, "ID3") || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0 && (b[1] & 0x06) !== 0)) return { kind: "audio", mime: "audio/mpeg", ext: "mp3" };
  if (ascii(b, 0, "#!AMR")) return { kind: "audio", mime: "audio/amr", ext: "amr" };
  if (eq(b, 0, [0x1a, 0x45, 0xdf, 0xa3])) return { kind: "video", mime: "video/webm", ext: "webm" };
  if (ascii(b, 4, "ftyp")) {
    const brand = String.fromCharCode(b[8], b[9], b[10], b[11]);
    if (brand === "M4A " || brand === "M4B ") return { kind: "audio", mime: "audio/mp4", ext: "m4a" };
    if (brand === "qt  ") return { kind: "video", mime: "video/quicktime", ext: "mov" };
    if (brand.startsWith("3gp")) return { kind: "video", mime: "video/3gpp", ext: "3gp" };
    // other ISO-media brands (isom, mp41, mp42, avc1, ...) are ordinary phone videos
    return { kind: "video", mime: "video/mp4", ext: "mp4" };
  }
  return null;
}

/** JPEG: drop APP1 (EXIF, XMP), APP2 (ICC profile and MPF extras), APP3-APP12, APP13 (Photoshop), APP15 and COM. Keep APP0 (JFIF) and
 *  APP14 (Adobe colour flag, needed to decode CMYK/YCCK correctly). Everything from the scan data onward is copied unchanged. */
export function stripJpeg(b: Uint8Array): Uint8Array | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const head = Uint8Array.from([0xff, 0xd8]);
  const chunks: Uint8Array[] = [];
  let i = 2;
  while (i < b.length) {
    if (b[i] !== 0xff) return null; // malformed: refuse rather than guess
    while (b[i] === 0xff && i < b.length) i++; // fill bytes
    const marker = b[i];
    i++;
    if (marker === 0xd9) {
      chunks.push(Uint8Array.from([0xff, 0xd9]));
      i = b.length;
      break;
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      chunks.push(Uint8Array.from([0xff, marker]));
      continue;
    }
    if (i + 2 > b.length) return null;
    const len = (b[i] << 8) | b[i + 1];
    if (len < 2 || i + len > b.length) return null;
    const segment = b.subarray(i - 2, i + len); // 0xFF, marker, length, payload
    if (marker === 0xda) {
      // Start of scan: what follows is compressed pixel data. Keep it up to the FIRST end-of-image marker (FF D9 cannot
      // occur inside pixel data) and drop everything after it: that removes payloads appended to a photo and the extra
      // embedded pictures some phones add. Progressive photos have more scans, so look for the marker, not the next segment.
      let eoi = -1;
      for (let k = i + len; k + 1 < b.length; k++) {
        if (b[k] === 0xff && b[k + 1] === 0xd9) {
          eoi = k + 2;
          break;
        }
      }
      if (eoi < 0) return null; // no end marker: truncated or not a real photo
      chunks.push(segment, b.subarray(i + len, eoi));
      i = b.length;
      break;
    }
    const drop = marker === 0xfe || (marker >= 0xe1 && marker <= 0xed) || marker === 0xef;
    if (!drop) chunks.push(segment);
    i += len;
  }
  const total = head.length + chunks.reduce((n, c) => n + c.length, 0);
  const res = new Uint8Array(total);
  res.set(head, 0);
  let at = head.length;
  for (const c of chunks) {
    res.set(c, at);
    at += c.length;
  }
  return res;
}

/** PNG: remove text, time and EXIF chunks. All other chunks (and every CRC) are copied unchanged. */
export function stripPng(b: Uint8Array): Uint8Array | null {
  const DROP = new Set(["tEXt", "iTXt", "zTXt", "eXIf", "tIME"]);
  const parts: Uint8Array[] = [b.subarray(0, 8)];
  let i = 8;
  let sawEnd = false;
  while (i + 12 <= b.length) {
    const len = ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0;
    const type = String.fromCharCode(b[i + 4], b[i + 5], b[i + 6], b[i + 7]);
    const end = i + 12 + len;
    if (end > b.length) return null;
    if (!DROP.has(type)) parts.push(b.subarray(i, end));
    i = end;
    if (type === "IEND") {
      sawEnd = true;
      break;
    }
  }
  if (!sawEnd) return null; // truncated or malformed: refuse
  const res = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    res.set(p, at);
    at += p.length;
  }
  return res;
}

/** WebP: remove the EXIF and XMP chunks, clear their flags in VP8X, and fix the RIFF size. */
export function stripWebp(b: Uint8Array): Uint8Array | null {
  const parts: Uint8Array[] = [];
  let i = 12;
  // Only the bytes the RIFF header says belong to the file; anything after is ignored (never stored).
  const declared = ((b[4] | (b[5] << 8) | (b[6] << 16) | (b[7] << 24)) >>> 0) + 8;
  if (declared > b.length || declared < 20) return null;
  b = b.subarray(0, declared);
  while (i + 8 <= b.length) {
    const type = String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
    const len = (b[i + 4] | (b[i + 5] << 8) | (b[i + 6] << 16) | (b[i + 7] << 24)) >>> 0;
    const end = i + 8 + len + (len % 2);
    if (i + 8 + len > b.length) return null;
    const chunk = b.slice(i, Math.min(end, b.length));
    if (type === "EXIF" || type === "XMP ") {
      i = end;
      continue;
    }
    if (type === "VP8X" && chunk.length >= 9) chunk[8] = chunk[8] & ~(0x08 | 0x04); // EXIF + XMP flags
    parts.push(chunk);
    i = end;
  }
  const bodyLen = parts.reduce((n, p) => n + p.length, 0);
  const res = new Uint8Array(12 + bodyLen);
  res.set(b.subarray(0, 12), 0);
  const size = res.length - 8;
  res[4] = size & 0xff;
  res[5] = (size >> 8) & 0xff;
  res[6] = (size >> 16) & 0xff;
  res[7] = (size >> 24) & 0xff;
  let at = 12;
  for (const p of parts) {
    res.set(p, at);
    at += p.length;
  }
  return res;
}

/** Remove metadata from photos. `stripped` is true only when a photo was actually rewritten without it. */
export function sanitizeFile(bytes: Uint8Array, d: Detected): { bytes: Uint8Array; stripped: boolean } | null {
  if (d.kind !== "photo") return { bytes, stripped: false };
  const out = d.mime === "image/jpeg" ? stripJpeg(bytes) : d.mime === "image/png" ? stripPng(bytes) : stripWebp(bytes);
  if (!out || out.length === 0) return null; // a photo we cannot parse is refused, never stored as-is
  return { bytes: out, stripped: true };
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(d)].map((x) => x.toString(16).padStart(2, "0")).join("");
}

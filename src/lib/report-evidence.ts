// ---------------------------------------------------------------------------
// Reporter evidence (migration 0077): what the public report form checks and how it sends files.
//
// The browser checks are a courtesy (clear messages before a slow upload). The SERVER decides: it re-detects the file
// type from its bytes, removes photo metadata, and enforces the limits in the database.
//
// Privacy by design:
//  * nothing is kept on this device — files live in memory until sent, and are gone when the page closes (the same
//    promise the anonymous report form already makes);
//  * photos are re-drawn at a smaller size before sending, which also drops location and device data and saves the
//    reporter's mobile data; the server removes metadata again as a second layer;
//  * video, audio and PDF are sent as they are (their metadata cannot be removed safely in the browser) and the form
//    says so plainly.
// ---------------------------------------------------------------------------
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/supabase";

export const MAX_REPORT_FILES = 5;
export const MAX_REPORT_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_REPORT_TOTAL_BYTES = 30 * 1024 * 1024;
export const REPORT_FILE_ACCEPT = "image/jpeg,image/png,image/webp,video/mp4,video/quicktime,video/webm,video/3gpp,audio/mpeg,audio/mp4,audio/ogg,audio/wav,audio/amr,application/pdf";

const OK_MIME = /^(image\/(jpeg|png|webp)|video\/(mp4|quicktime|webm|3gpp)|audio\/(mpeg|mp4|x-m4a|ogg|wav|x-wav|amr|webm)|application\/pdf)$/;
const OK_EXT = /\.(jpe?g|png|webp|mp4|mov|webm|3gp|mp3|m4a|ogg|wav|amr|pdf)$/i;

export function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

/** Check a batch of newly chosen files against what is already chosen. Returns the files to add and plain-language
 *  reasons for any that were left out. */
export function checkChosenFiles(
  existing: readonly File[],
  incoming: readonly File[],
): { accepted: File[]; problems: string[] } {
  const accepted: File[] = [];
  const problems: string[] = [];
  let count = existing.length;
  let total = existing.reduce((n, f) => n + f.size, 0);
  for (const f of incoming) {
    const typeOk = f.type ? OK_MIME.test(f.type) : OK_EXT.test(f.name);
    if (!typeOk) {
      problems.push("A file was not added: only photos, short videos, audio recordings and PDF files can be sent.");
      continue;
    }
    if (f.size === 0) {
      problems.push("A file was not added because it is empty.");
      continue;
    }
    if (f.size > MAX_REPORT_FILE_BYTES) {
      problems.push(`A file was not added: it is ${formatBytes(f.size)} and the limit is 10 MB for each file. A shorter video or a smaller photo will fit.`);
      continue;
    }
    if (count >= MAX_REPORT_FILES) {
      problems.push(`Only ${MAX_REPORT_FILES} files can be sent with one report.`);
      continue;
    }
    if (total + f.size > MAX_REPORT_TOTAL_BYTES) {
      problems.push("That file would take the report past 30 MB in total, so it was not added.");
      continue;
    }
    accepted.push(f);
    count++;
    total += f.size;
  }
  return { accepted, problems: [...new Set(problems)] };
}

/** Largest edge a photo is sent at. Plenty to see a polluted river or a pit; far smaller than a phone's full-size photo. */
export const PHOTO_MAX_EDGE = 1600;
export function fitWithin(width: number, height: number, maxEdge = PHOTO_MAX_EDGE): { width: number; height: number } {
  const longest = Math.max(width, height);
  if (longest <= maxEdge) return { width, height };
  const k = maxEdge / longest;
  return { width: Math.max(1, Math.round(width * k)), height: Math.max(1, Math.round(height * k)) };
}

/** Re-draw a photo smaller as a JPEG (this drops EXIF/GPS and honours the phone's rotation). Anything that is not a
 *  photo, or any failure, returns the file unchanged — the server still removes metadata. */
export async function preparePhoto(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return file;
  try {
    if (typeof createImageBitmap !== "function" || typeof document === "undefined") return file;
    const bmp = await createImageBitmap(file, { imageOrientation: "from-image" } as ImageBitmapOptions);
    const srcW = bmp.width;
    const srcH = bmp.height;
    const { width, height } = fitWithin(srcW, srcH);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      bmp.close?.();
      return file;
    }
    ctx.drawImage(bmp, 0, 0, width, height);
    bmp.close?.();
    const blob: Blob | null = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.82));
    if (!blob || blob.size === 0) return file;
    // Keep the original only when re-drawing gained nothing (same size, not smaller). The server strips metadata anyway.
    if (blob.size >= file.size && width === srcW && height === srcH) return file;
    return new File([blob], "photo.jpg", { type: "image/jpeg" });
  } catch {
    return file;
  }
}

export type UploadOutcome =
  | { ok: true; label: string; metadataRemoved: boolean }
  | { ok: false; error: string; message: string; retryable: boolean };

/** Send one file for the report with this tracking code. Never throws. */
export async function uploadReportFile(trackingCode: string, file: File, signal?: AbortSignal): Promise<UploadOutcome> {
  const form = new FormData();
  form.append("code", trackingCode);
  // Re-wrap the file under a neutral name so the reporter's own file name (which can identify them) is never sent,
  // whatever the browser does with the third argument of append().
  form.append("file", new File([file], "upload", { type: file.type }));
  try {
    const res = await fetch(`${SUPABASE_URL}/functions/v1/report-evidence-upload`, {
      method: "POST",
      headers: { apikey: SUPABASE_ANON_KEY },
      body: form,
      signal,
    });
    const body = (await res.json().catch(() => null)) as { ok?: boolean; error?: string; message?: string; label?: string; metadataRemoved?: boolean } | null;
    if (res.ok && body?.ok) return { ok: true, label: body.label ?? "file", metadataRemoved: body.metadataRemoved === true };
    const error = body?.error ?? "FAILED";
    // Retrying cannot fix a refused file or a full report; it can fix a busy network or a server hiccup.
    const retryable = res.status === 429 || res.status >= 500 || res.status === 404;
    const message =
      body?.message ??
      (res.status === 404
        ? "File sending is not available right now. Your report itself was received."
        : "The file could not be sent. Your report itself was received.");
    return { ok: false, error, message, retryable };
  } catch {
    return { ok: false, error: "NETWORK", message: "No connection. Your report was received; try sending this file again when you are back online.", retryable: true };
  }
}

/** What staff are told about a reporter file's safety checks. Plain, and never stronger than what really ran. */
export function scanLabel(f: { scanStatus: string; scanEngine: string }): { text: string; tone: "ok" | "care" | "danger" } {
  if (f.scanStatus === "quarantined") return { text: "Flagged by a safety check: do not open", tone: "danger" };
  if (f.scanStatus === "clean") {
    return f.scanEngine.includes("external")
      ? { text: "Antivirus scan: no threat found", tone: "ok" }
      : { text: "Passed content checks (not an antivirus scan)", tone: "care" };
  }
  return { text: "Could not be fully checked: open with extra care", tone: "care" };
}

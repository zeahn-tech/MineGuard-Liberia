// ---------------------------------------------------------------------------
// Reporter evidence upload (migration 0076). Pure logic over injected dependencies so it is testable without Deno.
//
// Order is the whole safety story:
//   1. cheap refusals first: size, then what the bytes really are (allow-list), before the database is touched;
//   2. the DATABASE decides whether this report can take another file (tracking code = credential, per-network rate
//      limit, report still awaiting triage, 72-hour window, 5 files / 30 MB) and answers "unknown code", "already in
//      review" and "expired" identically;
//   3. photos are rewritten WITHOUT their embedded metadata (GPS, device, time) and cut at their end marker;
//   4. the bytes that WILL be stored are safety-checked (scan.ts): hidden scripts/programs, active PDF content and broken
//      media structure are refused; a file that could not be fully inspected is recorded as "unscanned", never "clean";
//   5. bytes are stored first, the row second; if the row fails, the bytes are removed again (no orphans);
//   6. what is stored carries no original file name and no uploader identity.
// Nothing here logs the tracking code, file bytes or network address.
// ---------------------------------------------------------------------------
import { detectFile, sanitizeFile, sha256Hex } from "./files.ts";
import type { Detected } from "./files.ts";
import type { ScanVerdict } from "./scan.ts";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;

export interface UploadDeps {
  /** service-role RPC: mg_claim_report_attachment_slot */
  claim(code: string, sizeBytes: number, sourceKey: string): Promise<{ data: unknown; error: { message: string } | null }>;
  store(path: string, bytes: Uint8Array, mime: string): Promise<{ error: { message: string } | null }>;
  remove(path: string): Promise<void>;
  insertRow(row: {
    report_id: string;
    storage_path: string;
    kind: string;
    file_label: string;
    mime_type: string;
    size_bytes: number;
    sha256: string;
    metadata_stripped: boolean;
    scan_status: string;
    scan_engine: string;
  }): Promise<{ error: { message: string } | null }>;
  /** Safety checks on the exact bytes to be stored (built-in checks, plus an antivirus engine when one is configured). */
  scan(bytes: Uint8Array, detected: Detected): Promise<ScanVerdict | { ok: false; reason: "scanner unavailable"; retry: true }>;
  randomId(): string;
}
export interface UploadResult {
  status: number;
  body: Record<string, unknown>;
}

const fail = (status: number, error: string, message: string): UploadResult => ({ status, body: { ok: false, error, message } });

export async function handleReportEvidenceUpload(
  deps: UploadDeps,
  input: { code: unknown; bytes: Uint8Array | null; sourceKey: string },
): Promise<UploadResult> {
  const code = typeof input.code === "string" ? input.code.trim() : "";
  if (code.length < 6 || code.length > 40) {
    return fail(409, "NOT_ACCEPTING", "This report cannot take more files.");
  }
  const bytes = input.bytes;
  if (!bytes || bytes.length === 0) return fail(400, "NO_FILE", "Choose a file to send.");
  if (bytes.length > MAX_FILE_BYTES) return fail(413, "TOO_LARGE", "This file is larger than 10 MB.");

  const detected = detectFile(bytes);
  if (!detected) {
    return fail(415, "UNSUPPORTED_TYPE", "Only photos, short videos, audio recordings and PDF files can be sent.");
  }

  const claimed = await deps.claim(code, bytes.length, input.sourceKey);
  if (claimed.error) {
    const m = claimed.error.message;
    if (m.includes("RATE_LIMITED")) return fail(429, "RATE_LIMITED", "Too many files from your network right now. Wait a minute and try again.");
    if (m.includes("LIMIT_REACHED")) return fail(409, "LIMIT_REACHED", "This report already has the most files it can carry (5 files, 30 MB in total).");
    if (m.includes("INVALID_INPUT")) return fail(400, "INVALID_INPUT", "This file cannot be accepted.");
    if (m.includes("NOT_ACCEPTING")) return fail(409, "NOT_ACCEPTING", "This report cannot take more files.");
    return fail(500, "INTERNAL", "The file could not be sent. Nothing was saved.");
  }
  const slot = claimed.data as { reportId?: string; next?: number } | null;
  if (!slot?.reportId || typeof slot.next !== "number") return fail(500, "INTERNAL", "The file could not be sent. Nothing was saved.");

  const clean = sanitizeFile(bytes, detected);
  if (!clean) return fail(415, "UNREADABLE_FILE", "This photo could not be read. Try taking it again.");

  const verdict = await deps.scan(clean.bytes, detected);
  if (!verdict.ok) {
    if ("retry" in verdict) return fail(503, "SCANNER_UNAVAILABLE", "File checking is busy right now. Try this file again in a minute.");
    return fail(422, "FAILED_SAFETY_CHECK", "This file did not pass the safety check and was not sent. Try a different file.");
  }

  const digest = await sha256Hex(clean.bytes);
  const path = `public-reports/${slot.reportId}/${deps.randomId()}.${detected.ext}`;
  const stored = await deps.store(path, clean.bytes, detected.mime);
  if (stored.error) return fail(500, "INTERNAL", "The file could not be sent. Nothing was saved.");

  const row = await deps.insertRow({
    report_id: slot.reportId,
    storage_path: path,
    kind: detected.kind,
    // generic label only: the reporter's own file name is never kept
    file_label: `${detected.kind}-${slot.next}.${detected.ext}`,
    mime_type: detected.mime,
    size_bytes: clean.bytes.length,
    sha256: digest,
    metadata_stripped: clean.stripped,
    scan_status: verdict.status,
    scan_engine: verdict.engine,
  });
  if (row.error) {
    await deps.remove(path).catch(() => {});
    if (row.error.message.includes("LIMIT_REACHED")) {
      return fail(409, "LIMIT_REACHED", "This report already has the most files it can carry (5 files, 30 MB in total).");
    }
    return fail(500, "INTERNAL", "The file could not be sent. Nothing was saved.");
  }
  return {
    status: 200,
    body: {
      ok: true,
      label: `${detected.kind}-${slot.next}.${detected.ext}`,
      kind: detected.kind,
      metadataRemoved: clean.stripped,
      scanStatus: verdict.status,
    },
  };
}

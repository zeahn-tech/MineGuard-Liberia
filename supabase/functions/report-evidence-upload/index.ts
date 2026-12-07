// ---------------------------------------------------------------------------
// report-evidence-upload — Supabase Edge Function (migration 0077). Lets the person who made a community report
// add supporting files, using the tracking code they were given. There is NO login, so it is deployed WITHOUT JWT checks.
// DEPLOY: the production pipeline (.github/workflows/db-migrate.yml, "functions" job, after the production approval) deploys
// this from the repo. Manual equivalent:  supabase functions deploy report-evidence-upload --no-verify-jwt --use-api
// Migration 0077 must be applied to that project first (the function calls its database functions).
// Request: multipart/form-data with fields  code  (tracking code)  and  file  (one file, max 10 MB).
// CORS uses the same origin secret as the other public-facing functions (INVITE_ALLOWED_ORIGIN).
// Optional antivirus: REPORT_SCAN_URL (https) + REPORT_SCAN_TOKEN; REPORT_SCAN_REQUIRED=true refuses uploads while the engine
// is down (otherwise files are kept as "unscanned"). Contract in _shared/report-evidence/scan.ts. Without it, only the
// built-in content checks run and files are never labelled as antivirus-scanned.
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are platform-provided. See _shared/report-evidence/handler.ts.
// ---------------------------------------------------------------------------
import { createClient } from "npm:@supabase/supabase-js@2";
import { handleReportEvidenceUpload, MAX_FILE_BYTES } from "../_shared/report-evidence/handler.ts";
import { sha256Hex } from "../_shared/report-evidence/files.ts";
import { externalScannerFromEnv, scanFile } from "../_shared/report-evidence/scan.ts";

const CORS = {
  "Access-Control-Allow-Origin": Deno.env.get("INVITE_ALLOWED_ORIGIN") ?? "null",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json", "Cache-Control": "no-store" } });

const external = externalScannerFromEnv({
  url: Deno.env.get("REPORT_SCAN_URL"),
  token: Deno.env.get("REPORT_SCAN_TOKEN"),
});
const scanRequired = (Deno.env.get("REPORT_SCAN_REQUIRED") ?? "").trim().toLowerCase() === "true";

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (req.method !== "POST") return json(405, { ok: false, error: "METHOD_NOT_ALLOWED", message: "POST only" });

  // Refuse oversized bodies before reading them (multipart overhead allowance: 1 MB).
  const declared = Number(req.headers.get("content-length") ?? "0");
  if (declared > MAX_FILE_BYTES + 1024 * 1024) return json(413, { ok: false, error: "TOO_LARGE", message: "This file is larger than 10 MB." });

  let code: unknown = null;
  let bytes: Uint8Array | null = null;
  try {
    const form = await req.formData();
    code = form.get("code");
    const file = form.get("file");
    if (file instanceof File) bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return json(400, { ok: false, error: "BAD_REQUEST", message: "The file could not be read." });
  }

  // Network key: a one-way hash, never the address itself.
  const xff = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim().toLowerCase();
  const sourceKey = xff ? await sha256Hex(new TextEncoder().encode(`mgliberia-v1:${xff}`)) : "global";

  const service = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const r = await handleReportEvidenceUpload(
    {
      claim: (c, size, src) => service.rpc("mg_claim_report_attachment_slot", { p_code: c, p_size_bytes: size, p_source_key: src }),
      store: (path, data, mime) => service.storage.from("report-uploads").upload(path, data, { contentType: mime, upsert: false }),
      remove: async (path) => {
        await service.storage.from("report-uploads").remove([path]);
      },
      insertRow: async (row) => await service.from("report_attachments").insert(row),
      scan: (data, detected) => scanFile(data, detected, external, { required: scanRequired }),
      randomId: () => crypto.randomUUID(),
    },
    { code, bytes, sourceKey },
  );
  return json(r.status, r.body);
});

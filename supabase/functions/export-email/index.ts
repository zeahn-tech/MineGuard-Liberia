// ---------------------------------------------------------------------------
// export-email — Supabase Edge Function (scheduled exports by email, migration 0112).
// Called ONLY by a scheduler holding a shared secret (supabase/cron/export-email-sweep.sql); there is no user-facing entry
// point and no JWT. It delivers each due schedule's CSV to the schedule owner's own sign-in email through the Resend API.
//     supabase functions deploy export-email --no-verify-jwt --use-api
// Secrets: EXPORT_EMAIL_SECRET  (its own long random string, sent by the scheduler as x-sweep-secret)
//          RESEND_API_KEY       (from resend.com; a "sending access" key is enough)
//          EXPORT_EMAIL_FROM    (a sender on a domain verified in Resend, e.g. "MineGuard Liberia <exports@yourdomain>")
//          SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are platform-provided.
// Without RESEND_API_KEY and EXPORT_EMAIL_FROM nothing is claimed or sent: schedules stay due and nothing is marked sent.
// ---------------------------------------------------------------------------
import { createClient } from "npm:@supabase/supabase-js@2";
import { secretsMatch } from "../_shared/emergency/dispatch.ts";
import { handleExportSweep, type BuiltExport, type ClaimedExport, type MailSender } from "../_shared/export/handler.ts";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
const clean = (v: string) => {
  const t = v.trim();
  return t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) ? t.slice(1, -1).trim() : t;
};

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return json(405, { ok: false, error: "METHOD_NOT_ALLOWED" });
  const expected = clean(Deno.env.get("EXPORT_EMAIL_SECRET") ?? "");
  const presented = clean(req.headers.get("x-sweep-secret") ?? "");
  if (!secretsMatch(presented, expected)) {
    console.warn(`[export-email] sweep rejected: server secret ${expected ? `is set (${expected.length} chars)` : "is NOT set"}, request header ${presented ? `present (${presented.length} chars)` : "missing"}`);
    return json(401, { ok: false, error: "UNAUTHENTICATED" });
  }
  const apiKey = clean(Deno.env.get("RESEND_API_KEY") ?? "");
  const from = clean(Deno.env.get("EXPORT_EMAIL_FROM") ?? "");
  if (!apiKey || !from) {
    console.error("[export-email] RESEND_API_KEY and/or EXPORT_EMAIL_FROM are not set: nothing was claimed or sent.");
    return json(200, { ok: true, configured: false });
  }

  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
  const service = {
    claim: async (limit: number): Promise<ClaimedExport[]> => {
      const { data, error } = await db.rpc("mg_export_claim_due", { p_limit: limit });
      if (error) throw new Error(error.message);
      return (data ?? []) as ClaimedExport[];
    },
    build: async (id: string): Promise<BuiltExport> => {
      const { data, error } = await db.rpc("mg_export_build", { p_schedule_id: id });
      if (error) throw new Error(error.message);
      return data as BuiltExport;
    },
    report: async (id: string, ok: boolean, err?: string) => {
      await db.rpc("mg_export_report_result", { p_schedule_id: id, p_ok: ok, p_error: err ?? null });
    },
  };
  const send: MailSender = async (m) => {
    try {
      const r = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "Idempotency-Key": m.idempotencyKey },
        body: JSON.stringify({
          from, to: [m.to], subject: m.subject, text: m.text,
          attachments: [{ filename: m.attachment.filename, content: m.attachment.contentBase64 }],
        }),
      });
      if (r.ok) return { ok: true };
      // the provider's status only: never the body, which can echo the address
      return { ok: false, error: `The mail provider refused the message (HTTP ${r.status}). Check the sender domain and API key.` };
    } catch {
      return { ok: false, error: "The mail provider could not be reached." };
    }
  };
  const result = await handleExportSweep({ service, send });
  console.log(`[export-email] claimed ${result.claimed}, sent ${result.sent}, failed ${result.failed}, blocked ${result.blocked}`);
  return json(200, { ok: true, configured: true, ...result });
});

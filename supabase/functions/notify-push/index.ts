// ---------------------------------------------------------------------------
// notify-push — Supabase Edge Function (general push notifications, migrations 0063 + 0072).
// Delivers the nine approved general categories as CONTENT-FREE push messages (see _shared/push/general.ts). Called only
// by a scheduler holding a shared secret (supabase/cron/notify-push-sweep.sql); there is no user-facing entry point and
// no JWT. Emergency alerts and Worker/Ministry Voice keep their own functions and are not touched by this one.
//     supabase functions deploy notify-push --no-verify-jwt --use-api
// Secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (the SAME ones emergency-dispatch uses),
//          NOTIFY_PUSH_SECRET (its own long random string — not shared with the other functions).
//          SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are platform-provided.
// Without the VAPID secrets nothing is sent and rows stay queued; messages older than 6 hours are closed out, never pushed late.
// ---------------------------------------------------------------------------
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";
import { describeVapidProblem, resolveVapidConfig } from "../_shared/push/vapid.ts";
import { secretsMatch } from "../_shared/emergency/dispatch.ts";
import { handleGeneralPushSweep } from "../_shared/push/general.ts";

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });

const vapid = resolveVapidConfig({
  subject: Deno.env.get("VAPID_SUBJECT"),
  publicKey: Deno.env.get("VAPID_PUBLIC_KEY"),
  privateKey: Deno.env.get("VAPID_PRIVATE_KEY"),
});
const configured = vapid.ok;
if (vapid.ok) {
  webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
  console.log("[notify-push] VAPID configured: key pair verified.");
} else {
  console.error(describeVapidProblem("notify-push", vapid.diagnostics));
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method !== "POST") return json(405, { ok: false, error: "METHOD_NOT_ALLOWED" });
  const clean = (v: string) => {
    const t = v.trim();
    return t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'"))) ? t.slice(1, -1).trim() : t;
  };
  const expected = clean(Deno.env.get("NOTIFY_PUSH_SECRET") ?? "");
  const presented = clean(req.headers.get("x-sweep-secret") ?? "");
  if (!secretsMatch(presented, expected)) {
    // presence and lengths only — never the values
    console.warn(`[notify-push] sweep rejected: server secret ${expected ? `is set (${expected.length} chars)` : "is NOT set"}, request header ${presented ? `present (${presented.length} chars)` : "missing"}.`);
    return json(401, { ok: false, error: "UNAUTHENTICATED" });
  }
  const service = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false, autoRefreshToken: false } });
  const sender = configured
    ? async (sub: { endpoint: string; p256dh: string; auth: string }, payload: string) => {
        try {
          const r = await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, { TTL: 3600, urgency: "normal", timeout: 8000 });
          return { status: r.statusCode };
        } catch (e) {
          const status = (e as { statusCode?: number }).statusCode;
          if (typeof status === "number") return { status };
          throw e;
        }
      }
    : null;
  const r = await handleGeneralPushSweep({ service, sender });
  const alerts = (r.body as { alerts?: string[] }).alerts ?? [];
  if (alerts.length) console.warn(`[notify-push] queue warning: ${alerts.join("; ")}`);
  return json(r.status, r.body);
});

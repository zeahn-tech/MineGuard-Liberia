// helpers for driving the local stack exactly as a client would (HTTP), plus psql for owner-side setup
import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
export const BASE = process.env.SUPABASE_URL ?? "http://127.0.0.1:54321";
export const ANON = process.env.SUPABASE_ANON_KEY;
export const SERVICE = process.env.SUPABASE_SERVICE_ROLE_KEY;
const DB = process.env.SUPABASE_DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
// this script writes and deletes accounts: it only ever talks to this machine
for (const u of [BASE, DB]) if (!["127.0.0.1", "localhost"].includes(new URL(u).hostname)) throw new Error(`Refusing a non-local target: ${new URL(u).hostname}`);
if (!ANON || !SERVICE) throw new Error("Set SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY (see README.md)");
export const sql = (q) => execFileSync(process.env.PSQL ?? "psql", [DB,"-v","ON_ERROR_STOP=1","-qAt","-c",q], { encoding: "utf8" }).trim();
export async function http(path, { token, method = "POST", body, headers = {} } = {}) {
  const r = await fetch(BASE + path, { method, headers: { apikey: ANON, "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; }
  return { status: r.status, body: j };
}
export const rpc = (fn, token, args = {}) => http(`/rest/v1/rpc/${fn}`, { token, body: args });
export function totp(secret, at = Date.now()) {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"; let bits = "";
  for (const c of secret.replace(/=+$/,"")) bits += A.indexOf(c.toUpperCase()).toString(2).padStart(5,"0");
  const key = Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b,2)));
  const c = Buffer.alloc(8); c.writeBigUInt64BE(BigInt(Math.floor(at/30000)));
  const h = crypto.createHmac("sha1", key).update(c).digest(); const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6,"0");
}
export const PASSWORD = "Local-Test-Passw0rd!";
export async function signUp(email, name) {
  const r = await http("/auth/v1/signup", { body: { email, password: PASSWORD, data: { name } } });
  if (!r.body.access_token) throw new Error("signup " + JSON.stringify(r.body));
  return { email, id: r.body.user.id, token: r.body.access_token };
}
export const signIn = async (email) => (await http("/auth/v1/token?grant_type=password", { body: { email, password: PASSWORD } })).body.access_token;
/** enrols and verifies a TOTP factor through GoTrue; returns { factorId, secret, token(aal2) } */
export async function addFactor(token, name) {
  const e = await http("/auth/v1/factors", { token, body: { factor_type: "totp", friendly_name: name } });
  if (e.status !== 200) return { error: e };
  const factorId = e.body.id, secret = e.body.totp.secret;
  const v = await verify(token, factorId, secret);
  return { factorId, secret, token: v.body.access_token, error: v.body.access_token ? undefined : v };
}
export async function verify(token, factorId, secret) {
  const ch = await http(`/auth/v1/factors/${factorId}/challenge`, { token, body: {} });
  return http(`/auth/v1/factors/${factorId}/verify`, { token, body: { challenge_id: ch.body.id, code: totp(secret) } });
}
export const removeFactor = (token, id) => http(`/auth/v1/factors/${id}`, { token, method: "DELETE" });
export const makeDeveloper = (id) => { sql(`update public.profiles set role='admin', scope='national', profile_complete=true where id='${id}'`); sql(`insert into public.platform_developers (user_id) values ('${id}')`); };

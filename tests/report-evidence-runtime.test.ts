// ---------------------------------------------------------------------------
// Reporter evidence upload: the REAL Edge Function code running in the Deno runtime (migration 0077).
// A local stand-in for Supabase answers the function's database and storage calls, so this proves the parts the pure
// handler tests cannot: multipart parsing, CORS, size refusal, network-key hashing and the wiring in index.ts.
// It does NOT prove anything about the real Supabase platform. Skipped where Deno is not installed.
// ---------------------------------------------------------------------------
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { join } from "node:path";

const HAS_DENO = spawnSync("deno", ["--version"]).status === 0;
const ROOT = join(import.meta.dir, "..");
const FN_PORT = 18931;
const MOCK_PORT = 18932;

const seen: { rpc: Array<Record<string, unknown>>; stored: string[]; rows: Array<Record<string, unknown>>; removed: string[] } = { rpc: [], stored: [], rows: [], removed: [] };
let mockMode: "ok" | "notAccepting" | "rowFails" = "ok";
let mock: ReturnType<typeof Bun.serve>;
let fn: ChildProcess;

const JPEG = Uint8Array.from([
  0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 1,
  0xff, 0xe1, 0, 22, ...Buffer.from("Exif\0\0GPS 6.3 -10.8\0"),
  0xff, 0xdb, 0, 3, 0,
  0xff, 0xda, 0, 3, 1, 0x11, 0x22, 0xff, 0xd9,
]);

async function waitUp(url: string) {
  for (let i = 0; i < 80; i++) {
    try {
      await fetch(url, { method: "OPTIONS" });
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  throw new Error("function did not start");
}

beforeAll(async () => {
  if (!HAS_DENO) return;
  mock = Bun.serve({
    port: MOCK_PORT,
    async fetch(req) {
      const u = new URL(req.url);
      if (u.pathname.endsWith("/rpc/mg_claim_report_attachment_slot")) {
        seen.rpc.push((await req.json()) as Record<string, unknown>);
        if (mockMode === "notAccepting") return Response.json({ message: "NOT_ACCEPTING: this report cannot take more files" }, { status: 400 });
        return Response.json({ reportId: "11111111-1111-4111-8111-111111111111", next: 1 });
      }
      if (req.method === "DELETE" && u.pathname === "/storage/v1/object/report-uploads") {
        const b = (await req.json()) as { prefixes?: string[] };
        seen.removed.push(...(b.prefixes ?? []));
        return Response.json([]);
      }
      if (u.pathname.startsWith("/storage/v1/object/report-uploads/")) {
        const body = new Uint8Array(await req.arrayBuffer());
        seen.stored.push(u.pathname + "|" + Buffer.from(body).toString("latin1"));
        return Response.json({ Key: "ok" });
      }
      if (u.pathname.endsWith("/rest/v1/report_attachments")) {
        seen.rows.push((await req.json()) as Record<string, unknown>);
        if (mockMode === "rowFails") return Response.json({ message: "boom" }, { status: 500 });
        return new Response(null, { status: 201 });
      }
      return new Response("not mocked", { status: 404 });
    },
  });
  fn = spawn("deno", ["run", "-A", "--no-lock", join(ROOT, "supabase/functions/report-evidence-upload/index.ts")], {
    env: {
      ...process.env,
      DENO_SERVE_ADDRESS: `tcp:127.0.0.1:${FN_PORT}`,
      SUPABASE_URL: `http://127.0.0.1:${MOCK_PORT}`,
      SUPABASE_SERVICE_ROLE_KEY: "service-role-test-key",
      INVITE_ALLOWED_ORIGIN: "https://app.example.org",
    },
    stdio: "ignore",
  });
  await waitUp(`http://127.0.0.1:${FN_PORT}/`);
}, 120000);

afterAll(() => {
  fn?.kill();
  mock?.stop(true);
});

const post = (form: FormData, headers: Record<string, string> = {}) =>
  fetch(`http://127.0.0.1:${FN_PORT}/`, { method: "POST", body: form, headers });
const formWith = (code: string, bytes: Uint8Array, name = "me-and-my-phone-0777000111.jpg") => {
  const f = new FormData();
  f.append("code", code);
  f.append("file", new File([bytes], name, { type: "image/jpeg" }));
  return f;
};
const reset = () => {
  seen.rpc.length = seen.stored.length = seen.rows.length = seen.removed.length = 0;
  mockMode = "ok";
};

describe.skipIf(!HAS_DENO)("report-evidence-upload in the Deno runtime", () => {
  test("CORS preflight answers for the configured origin only", async () => {
    const r = await fetch(`http://127.0.0.1:${FN_PORT}/`, { method: "OPTIONS" });
    expect(r.status).toBe(204);
    expect(r.headers.get("access-control-allow-origin")).toBe("https://app.example.org");
  });

  test("only POST is accepted", async () => {
    expect((await fetch(`http://127.0.0.1:${FN_PORT}/`, { method: "GET" })).status).toBe(405);
  });

  test("a photo upload: GPS is gone from the stored bytes, no original name anywhere, network key is a hash", async () => {
    reset();
    const r = await post(formWith("CR-AAAA-BBBB-CCCC", JPEG), { "x-forwarded-for": "203.0.113.9, 10.0.0.1" });
    expect(await r.json()).toMatchObject({ ok: true, kind: "photo", metadataRemoved: true, scanStatus: "clean" });
    expect(seen.stored).toHaveLength(1);
    expect(seen.stored[0]).toContain("/report-uploads/public-reports/11111111-1111-4111-8111-111111111111/");
    expect(seen.stored[0]).not.toContain("GPS");
    expect(seen.stored[0]).not.toContain("Exif");
    expect(seen.rows[0]).toMatchObject({ report_id: "11111111-1111-4111-8111-111111111111", kind: "photo", file_label: "photo-1.jpg", scan_status: "clean", scan_engine: "builtin-v1" });
    expect(JSON.stringify([seen.rows, seen.stored, seen.rpc])).not.toContain("0777000111");
    const key = String(seen.rpc[0].p_source_key);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toContain("203.0.113.9");
  });

  test("the same network address always yields the same key; a missing address falls back to 'global'", async () => {
    reset();
    await post(formWith("CR-AAAA-BBBB-CCCC", JPEG), { "x-forwarded-for": "198.51.100.7" });
    await post(formWith("CR-AAAA-BBBB-CCCC", JPEG), { "x-forwarded-for": "198.51.100.7" });
    expect(seen.rpc[0].p_source_key).toBe(seen.rpc[1].p_source_key);
    reset();
    await post(formWith("CR-AAAA-BBBB-CCCC", JPEG));
    expect(seen.rpc[0].p_source_key).toBe("global");
  });

  test("a web page renamed .jpg is refused before the database is contacted", async () => {
    reset();
    const r = await post(formWith("CR-AAAA-BBBB-CCCC", new TextEncoder().encode("<html><script>alert(1)</script></html>")));
    expect(r.status).toBe(415);
    expect(seen.rpc).toHaveLength(0);
    expect(seen.stored).toHaveLength(0);
  });

  test("an oversized body is refused without being read into storage", async () => {
    reset();
    const r = await post(formWith("CR-AAAA-BBBB-CCCC", new Uint8Array(12 * 1024 * 1024)));
    expect(r.status).toBe(413);
    expect(seen.stored).toHaveLength(0);
  });

  test("a report that cannot take files gets the database's refusal, and nothing is stored", async () => {
    reset();
    mockMode = "notAccepting";
    const r = await post(formWith("CR-AAAA-BBBB-CCCC", JPEG));
    expect(r.status).toBe(409);
    expect((await r.json()).error).toBe("NOT_ACCEPTING");
    expect(seen.stored).toHaveLength(0);
  });

  test("if recording the row fails the stored bytes are removed again", async () => {
    reset();
    mockMode = "rowFails";
    const r = await post(formWith("CR-AAAA-BBBB-CCCC", JPEG));
    expect(r.status).toBe(500);
    expect(seen.stored).toHaveLength(1);
    expect(seen.removed).toHaveLength(1);
    expect(seen.stored[0]).toContain(seen.removed[0]); // the very file that was stored is the one removed
  });

  test("a body that is not multipart is a clean 400, not a crash", async () => {
    const r = await fetch(`http://127.0.0.1:${FN_PORT}/`, { method: "POST", body: "plain text", headers: { "content-type": "text/plain" } });
    expect(r.status).toBe(400);
  });
});

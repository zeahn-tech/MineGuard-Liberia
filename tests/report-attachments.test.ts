// ---------------------------------------------------------------------------
// Migration 0077 — reporter evidence for community reports.
// Real Postgres (PGlite) with the production migrations; every session rolls back.
// ---------------------------------------------------------------------------
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, getFixture, withRole, type Runner } from "./helpers/pglite-db";

const ROOT = join(import.meta.dir, "..");
let f: Awaited<ReturnType<typeof getFixture>>;
beforeAll(async () => {
  f = await getFixture();
  const db = await getDb();
  // other files re-apply older migrations on the shared DB: assert the real end state
  await db.exec(readFileSync(join(ROOT, "supabase", "migrations", "0077_report_attachments.sql"), "utf8"));
}, 120000);

const SHA = "a".repeat(64);
const DESC = "The washing plant upstream is discharging brown water into the creek every evening.";
const asRole = (run: Runner, role: string, uid?: string) =>
  run(`set local role ${role}`).then(() =>
    run(`select set_config('request.jwt.claims', '${JSON.stringify(uid ? { sub: uid, role } : { role })}', true)`),
  );
const back = (run: Runner) => run("reset role");
async function denied(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return String((e as Error).message);
  }
  return "";
}
/** A freshly submitted anonymous report: returns its id and tracking code. */
async function newReport(run: Runner) {
  await asRole(run, "anon");
  const r = (await run(
    `select public.submit_community_report(null, 'pollution', '${DESC} ${Math.random()}', 'Bomi', 'Zorzor', 'Gbarnga') as r`,
  ))[0].r as { id: string; trackingCode: string };
  await back(run);
  return r;
}
const claim = (run: Runner, code: string, size = 1000, src = "src-a") =>
  run(`select public.mg_claim_report_attachment_slot('${code}', ${size}, '${src}') as r`).then((r) => r[0].r as { reportId: string; next: number });
/** What the Edge Function does after claiming: store the row (service role). */
const addRow = (run: Runner, reportId: string, n: number, size = 1000) =>
  run(`insert into public.report_attachments (report_id, storage_path, kind, file_label, mime_type, size_bytes, sha256)
       values ('${reportId}', 'public-reports/${reportId}/${n}-${Math.random()}.jpg', 'photo', 'photo-${n}.jpg', 'image/jpeg', ${size}, '${SHA}')`);

describe("0077: claiming an upload slot (service role only)", () => {
  test("neither the public nor signed-in accounts can call it; the service role can", async () => {
    await withRole("postgres", null, async (run) => {
      const r = await newReport(run);
      for (const role of ["anon", "authenticated"]) {
        await asRole(run, role, f.admin);
        expect(await denied(claim(run, r.trackingCode))).toMatch(/permission denied/i);
        await back(run);
      }
      await asRole(run, "service_role");
      const ok = await claim(run, r.trackingCode);
      expect(ok.reportId).toBe(r.id);
      expect(ok.next).toBe(1);
    });
  });

  test("unknown code, report already in review, and expired window all get the SAME answer", async () => {
    await withRole("postgres", null, async (run) => {
      const mk = (code: string, status: string, ageHours: number) =>
        run(`insert into public.community_reports (tracking_code, category, description, county, status, created_at)
             values ('${code}', 'pollution', '${DESC} ${code}', 'Bomi', '${status}', now() - interval '${ageHours} hours')`);
      await mk("CR-REVW-0000-0000-0001", "under_review", 1);
      await mk("CR-OLDR-0000-0000-0002", "submitted", 73);
      const inReview = { trackingCode: "CR-REVW-0000-0000-0001" };
      const old = { trackingCode: "CR-OLDR-0000-0000-0002" };
      await asRole(run, "service_role");
      const msgs = [
        await denied(claim(run, "CR-NOPE-NOPE-NOPE", 1000, "s1")),
        await denied(claim(run, inReview.trackingCode, 1000, "s2")),
        await denied(claim(run, old.trackingCode, 1000, "s3")),
      ];
      for (const m of msgs) expect(m).toContain("NOT_ACCEPTING");
      expect(new Set(msgs).size).toBe(1);
    });
  });

  test("a code typed with spaces and lower case still works (same normalising as tracking)", async () => {
    await withRole("postgres", null, async (run) => {
      const r = await newReport(run);
      await asRole(run, "service_role");
      const ok = await claim(run, ` ${r.trackingCode.toLowerCase()} `);
      expect(ok.reportId).toBe(r.id);
    });
  });

  test("at most 5 files and 30 MB per report; a single file at most 10 MB", async () => {
    await withRole("postgres", null, async (run) => {
      const r = await newReport(run);
      await asRole(run, "service_role");
      expect(await denied(claim(run, r.trackingCode, 10485761))).toContain("INVALID_INPUT");
      expect(await denied(claim(run, r.trackingCode, 0))).toContain("INVALID_INPUT");
      for (let n = 1; n <= 3; n++) await addRow(run, r.id, n, 10485760);   // 30 MB used (3 x 10 MB)
      expect(await denied(claim(run, r.trackingCode, 1))).toContain("30 MB");
      await back(run);
      await run(`delete from public.report_attachments where report_id = '${r.id}'`);
      await asRole(run, "service_role");
      for (let n = 1; n <= 5; n++) await addRow(run, r.id, n, 1000);
      expect(await denied(claim(run, r.trackingCode, 1000))).toContain("LIMIT_REACHED");
    });
  });

  test("the row cap holds even if a 6th insert skips the claim (concurrent uploads)", async () => {
    await withRole("postgres", null, async (run) => {
      const r = await newReport(run);
      for (let n = 1; n <= 5; n++) await addRow(run, r.id, n);
      expect(await denied(addRow(run, r.id, 6))).toContain("LIMIT_REACHED");
    });
  });

  test("one network is limited to 20 claims a minute", async () => {
    await withRole("postgres", null, async (run) => {
      const r = await newReport(run);
      await asRole(run, "service_role");
      for (let i = 0; i < 20; i++) await claim(run, r.trackingCode, 10, "busy-net");
      expect(await denied(claim(run, r.trackingCode, 10, "busy-net"))).toContain("RATE_LIMITED");
      // a different network is unaffected
      expect((await claim(run, r.trackingCode, 10, "other-net")).reportId).toBe(r.id);
    });
  });
});

describe("0077: who can see and open reporter files", () => {
  test("staff can list and open (and every open is logged); operators and the public cannot", async () => {
    await withRole("postgres", null, async (run) => {
      const r = await newReport(run);
      await addRow(run, r.id, 1);
      const id = (await run(`select id from public.report_attachments where report_id = '${r.id}'`))[0].id as string;

      await asRole(run, "authenticated", f.admin);
      expect((await run("select count(*)::int as n from public.report_attachments"))[0].n).toBe(1);
      const path = (await run(`select public.mg_report_attachment_url('${id}', 9999) as p`))[0].p as string;
      expect(path).toContain(`public-reports/${r.id}/`);
      await back(run);
      const audit = await run("select ttl_seconds from public.report_attachment_url_audit");
      expect(audit).toEqual([{ ttl_seconds: 300 }]); // TTL clamped to the 300 s ceiling

      await asRole(run, "authenticated", f.opA);
      expect((await run("select count(*)::int as n from public.report_attachments"))[0].n).toBe(0);
      expect(await denied(run(`select public.mg_report_attachment_url('${id}')`))).toContain("FORBIDDEN");
      await back(run);

      await asRole(run, "anon");
      expect(await denied(run("select count(*) from public.report_attachments"))).toMatch(/permission denied/i);
      expect(await denied(run(`select public.mg_report_attachment_url('${id}')`))).toMatch(/permission denied/i);
    });
  });

  test("no client role can write the table or read the audit table", async () => {
    await withRole("postgres", null, async (run) => {
      const r = await newReport(run);
      for (const role of ["anon", "authenticated"]) {
        await asRole(run, role, f.admin);
        expect(await denied(addRow(run, r.id, 1))).toMatch(/permission denied|row-level security/i);
        expect(await denied(run("select * from public.report_attachment_url_audit"))).toMatch(/permission denied/i);
        await back(run);
      }
    });
  });

  test("no original file name or uploader identity is stored", async () => {
    await withRole("postgres", null, async (run) => {
      const cols = (
        await run(`select column_name from information_schema.columns
                    where table_schema = 'public' and table_name = 'report_attachments' order by 1`)
      ).map((c) => c.column_name as string);
      expect(cols).not.toContain("file_name");
      expect(cols.some((c) => /^(ip|ip_address|client_ip|user_id|uploader\w*|uploaded_by\w*)$/.test(c))).toBe(false);
    });
  });

  test("the new bucket is private and the staff-read policy is the only storage policy added", async () => {
    await withRole("postgres", null, async (run) => {
      const b = await run("select public, file_size_limit from storage.buckets where id = 'report-uploads'");
      expect(b).toEqual([{ public: false, file_size_limit: 10485760 }]);
      const pol = await run(`select policyname, cmd from pg_policies
                              where schemaname = 'storage' and tablename = 'objects' and policyname like 'report uploads%'`);
      expect(pol).toEqual([{ policyname: "report uploads staff read", cmd: "SELECT" }]);
    });
  });

  test("existing staff evidence is untouched: same policies on public.evidence", async () => {
    await withRole("postgres", null, async (run) => {
      const pol = (await run(`select policyname from pg_policies where schemaname = 'public' and tablename = 'evidence' and policyname <> 'mg_aal2_required' order by 1`)).map(
        (p) => p.policyname,
      );
      expect(pol).toEqual(["evidence insert", "evidence read"]);
    });
  });
});

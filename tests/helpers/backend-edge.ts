// ---------------------------------------------------------------------------
// BACKEND EDGE BRIDGE — runs the REAL src/lib/backend.ts unmodified against
// a REAL Postgres (its own PGlite instance: stub → all migrations → compact
// seed) by translating the supabase-js wire vocabulary into RLS-enforced
// SQL. Gap Closure Directive v1.0, Gap #3.
//
// FIDELITY MODEL
//   * One PGlite instance per process dedicated to this suite — mutations
//     from authorized-path tests COMMIT, so post-conditions are verified in
//     SQL afterwards. Cross-test state is real, like the wire.
//   * Each wire request runs as its own transaction: BEGIN, SET LOCAL role +
//     request.jwt.claims (exactly what PostgREST does per HTTP request),
//     COMMIT on success, ROLLBACK on error. Errors surface as real Postgres
//     error objects for backendError() to shape.
//   * A global request MUTEX serializes wire requests. backend.ts fires
//     concurrent requests (Promise.all); PGlite is single-connection, so
//     interleaved transactions would corrupt isolation. Serializing is the
//     honest PostgREST-equivalent: every request still sees the committed
//     state of the request before it.
//   * LOUD-FAIL: any supabase-js vocabulary the bridge does not implement
//     throws BRIDGE_UNSUPPORTED_* at the point of use — a silent
//     mis-translation would make the suite lie.
//
// STORAGE: object rows live in the stub storage.objects under the real
// storage policies applied from the migrations (upload policy: own uid
// folder + assigned role). createSignedUrl is faked — URL material is not
// under test here; the mint gate (evidence_url RPC) and the storage policy
// are, and both are real.
//
// GOTRUE: a minimal fake over the stub auth.users with the failure shapes
// backend.ts's authErrorMessage() maps (invalid credentials, duplicate
// email). signUp creates auth.users rows through the REAL trigger.
// ---------------------------------------------------------------------------

import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { createHmac } from "node:crypto";
import { join, dirname } from "node:path";
import type { SupabaseClient } from "@supabase/supabase-js";

const ROOT = join(dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "..", "..");
const MIGRATIONS_DIR = join(ROOT, "supabase", "migrations");

// ---------------------------------------------------------------------------
// dedicated database — boot once per process
// ---------------------------------------------------------------------------

let edgeBoot: Promise<PGlite> | null = null;

export const EDGE_IDS = {
  admin: "aaaaaaaa-0000-4000-8000-000000000001",
  opA: "aaaaaaaa-0000-4000-8000-000000000002",
  opB: "aaaaaaaa-0000-4000-8000-000000000003",
  county: "aaaaaaaa-0000-4000-8000-000000000004",
  national: "aaaaaaaa-0000-4000-8000-000000000005",
  guest: "aaaaaaaa-0000-4000-8000-000000000006",
  siteA: "bbbbbbbb-0000-4000-8000-000000000001",
  siteB: "bbbbbbbb-0000-4000-8000-000000000002",
  mfaFactor: "88888888-0000-4000-8000-000000000001",
  template: "cccccccc-0000-4000-8000-000000000001",
  inspection: "dddddddd-0000-4000-8000-000000000001",
  /** Approved inspection holding the seeded finding (operators only see findings on approved inspections, 0093). */
  inspectionApproved: "dddddddd-0000-4000-8000-0000000000f1",
  findingA: "eeeeeeee-0000-4000-8000-000000000001",
  caA: "eeeeeeee-0000-4000-8000-000000000003",
  incidentA: "ffffffff-0000-4000-8000-000000000001",
  evidenceA: "99999999-0000-4000-8000-000000000001",
};

/** Compact committed seed (no live-probe artifacts, no rate-limit rows).
 *  Mirrors the shared fixture's identity/tenant shape so client- and
 *  server-side authorization agree. */
const EDGE_SEED = `
begin;

insert into auth.users (id, email, raw_user_meta_data) values
  ('${EDGE_IDS.admin}',  'alice@mineguard.test', '{"name":"Alice Admin"}'),
  ('${EDGE_IDS.opA}',    'bob@agrilib.test',     '{"name":"Bob Operator"}'),
  ('${EDGE_IDS.opB}',    'carol@oreco.test',     '{"name":"Carol Operator"}'),
  ('${EDGE_IDS.county}', 'dave@mineguard.test',  '{"name":"Dave Inspector"}'),
  ('${EDGE_IDS.national}','erin@mineguard.test', '{"name":"Erin Supervisor"}'),
  ('${EDGE_IDS.guest}',  'frank@guest.test',     '{"name":"Frank Guest"}');

-- One pre-verified TOTP factor for the county inspector: proves the aal2
-- contract (fresh password session for an MFA account = MFA_CHALLENGE_REQUIRED).
insert into auth.mfa_factors (id, user_id, friendly_name, secret, status)
  values ('${EDGE_IDS.mfaFactor}', '${EDGE_IDS.county}', 'County phone', 'JBSWY3DPEHPK3PXP', 'verified');

-- First administrator, provisioned as the project owner would (migration 0047 removed the
-- self-service bootstrap; supabase/maintenance/promote_to_admin.sql is the real path).
update public.profiles
   set role = 'admin', scope = 'national', profile_complete = true,
       job_title = 'Director', organization = 'MineGuard Liberia'
 where id = '${EDGE_IDS.admin}';
set local role authenticated;
set local request.jwt.claims = '{"sub":"${EDGE_IDS.admin}","role":"authenticated"}';
-- Companies are registered, not typed (migration 0033).
select public.mg_register_company('AgriLib Mining', 'TST1001/20');
select public.mg_register_company('OreCo Liberia', 'TST1002/20');
update public.profiles set role = 'operator', scope = 'operator',
       operator_name = 'AgriLib Mining', county = 'Bomi', profile_complete = true
 where id = '${EDGE_IDS.opA}';
update public.profiles set role = 'operator', scope = 'operator',
       operator_name = 'OreCo Liberia', county = 'Grand Cape Mount',
       profile_complete = true
 where id = '${EDGE_IDS.opB}';
-- Corrective actions are answered by safety officers / site managers only (0046):
-- the fixture's company operators hold that role, as a real company's would.
reset role;
update public.organization_members set org_role = 'safety_officer'
 where user_id in ('${EDGE_IDS.opA}', '${EDGE_IDS.opB}');
set local role authenticated;
update public.profiles set role = 'inspector', scope = 'county',
       county = 'Bomi', profile_complete = true, job_title = 'County Inspector'
 where id = '${EDGE_IDS.county}';
update public.profiles set role = 'supervisor', scope = 'national',
       profile_complete = true, job_title = 'Compliance Supervisor'
 where id = '${EDGE_IDS.national}';
reset role;
set local request.jwt.claims = '';

-- Registry + workflow records: the site/template write guards check
-- mg_is_admin(), which reads auth.uid() — so these inserts must run inside
-- the ADMIN session (the same idiom the shared fixture seed uses).
set local role authenticated;
set local request.jwt.claims = '{"sub":"${EDGE_IDS.admin}","role":"authenticated"}';
insert into public.sites
  (id, code, name, operator_name, mineral_type, county, district, community,
   status, latitude, longitude, created_by) values
  ('${EDGE_IDS.siteA}', 'MGL-BOMI-0001', 'Bomi River Wash Plant', 'AgriLib Mining',
   'Gold', 'Bomi', 'Senjeh', 'Bomi Hills', 'active', 6.85, -10.85, '${EDGE_IDS.admin}'),
  ('${EDGE_IDS.siteB}', 'MGL-GRANDC-0001', 'Cape Mount Ore Site', 'OreCo Liberia',
   'Iron ore', 'Grand Cape Mount', 'Garwula', 'Kerry Town', 'active',
   7.10, -11.10, '${EDGE_IDS.admin}');

insert into public.inspection_templates
  (id, name, description, active, sections, created_by) values
  ('${EDGE_IDS.template}', 'Routine Site Inspection',
   'Baseline safety + environment checks', true,
   '[{"title":"Safety","questions":[{"id":"q1","label":"PPE in use?","type":"boolean","required":true}]}]'::jsonb,
   '${EDGE_IDS.admin}');

insert into public.inspections
  (id, site_id, template_id, inspector_id, status, answers) values
  ('${EDGE_IDS.inspection}', '${EDGE_IDS.siteA}', '${EDGE_IDS.template}', '${EDGE_IDS.admin}',
   'draft', '[]'::jsonb);

-- The seeded finding sits on an APPROVED inspection: operators only see a
-- finding once its inspection is approved (migration 0093). EDGE_IDS.inspection
-- stays a draft for the tests that add findings and evidence to it.
insert into public.inspections
  (id, site_id, template_id, inspector_id, status, answers, submitted_at, reviewed_at) values
  ('${EDGE_IDS.inspectionApproved}', '${EDGE_IDS.siteA}', '${EDGE_IDS.template}', '${EDGE_IDS.admin}',
   'approved', '[]'::jsonb, now() - interval '2 days', now() - interval '1 day');

insert into public.findings
  (id, inspection_id, site_id, title, severity, created_by_id) values
  ('${EDGE_IDS.findingA}', '${EDGE_IDS.inspectionApproved}', '${EDGE_IDS.siteA}',
   'Unguarded jaw crusher', 'high', '${EDGE_IDS.admin}');

insert into public.corrective_actions
  (id, finding_id, site_id, description, due_at, opened_by_id) values
  ('${EDGE_IDS.caA}', '${EDGE_IDS.findingA}', '${EDGE_IDS.siteA}',
   'Install machine guard and retrain crew', now() + interval '7 days',
   '${EDGE_IDS.admin}');

set local role authenticated;
set local request.jwt.claims = '{"sub":"${EDGE_IDS.opA}","role":"authenticated"}';
insert into public.incidents
  (id, site_id, type, severity, description, occurred_at, reported_by_id,
   report_source, jsa_not_applicable_reason) values
  ('${EDGE_IDS.incidentA}', '${EDGE_IDS.siteA}', 'near_miss', 'medium',
   'Haul truck near miss at the ramp junction', now() - interval '1 day',
   '${EDGE_IDS.opA}', 'operator', 'no_jsa_existed');
insert into public.evidence
  (id, storage_path, parent_type, parent_id, site_id, kind, file_name,
   mime_type, size_bytes, uploaded_by_id) values
  ('${EDGE_IDS.evidenceA}',
   '${EDGE_IDS.opA}/${EDGE_IDS.evidenceA}__haul-road.jpg',
   'incident', '${EDGE_IDS.incidentA}', '${EDGE_IDS.siteA}', 'photo',
   'haul-road.jpg', 'image/jpeg', 2048, '${EDGE_IDS.opA}');
insert into storage.objects (bucket_id, name, owner) values
  ('evidence', '${EDGE_IDS.opA}/${EDGE_IDS.evidenceA}__haul-road.jpg', '${EDGE_IDS.opA}');
reset role;
set local request.jwt.claims = '';

insert into public.meta (key, value)
  values ('public_stats', '{"sites":2,"incidents":1}'::jsonb)
  on conflict (key) do nothing;
insert into public.community_reports
  (id, tracking_code, category, description, county, status) values
  ('99999999-0000-4000-8000-000000000010', 'CR-TEST0001', 'pollution',
   'Brown water near the wash plant', 'Bomi', 'submitted');
insert into public.report_tracking (tracking_code, status)
  values ('CR-TEST0001', 'submitted') on conflict (tracking_code) do nothing;

commit;
`;

export async function getEdgeDb(): Promise<PGlite> {
  if (!edgeBoot) {
    edgeBoot = (async () => {
      const db = new PGlite({ extensions: { pgcrypto, pg_trgm } });
      // Same boot as the shared harness (inlined because pglite-db.ts owns a
      // singleton for the other suites).
      const stubPath = join(ROOT, "tests", "helpers", "pglite-db.ts");
      void stubPath;
      const { PLATFORM_STUB } = await import("./pglite-db");
      await db.exec(PLATFORM_STUB);
      const migrations = readdirSync(MIGRATIONS_DIR)
        .filter((f) => f.endsWith(".sql"))
        .sort();
      for (const file of migrations) {
        const sql = readFileSync(join(MIGRATIONS_DIR, file), "utf8");
        try {
          await db.exec(sql);
        } catch (e) {
          throw new Error(
            `edge-db migration ${file} failed: ${e instanceof Error ? e.message : String(e)}`,
          );
        }
      }
      await db.exec(EDGE_SEED);
      return db;
    })();
  }
  return edgeBoot;
}

// ---------------------------------------------------------------------------
// request pipeline — mutex + per-request transaction (commit on success)
// ---------------------------------------------------------------------------

let chain: Promise<unknown> = Promise.resolve();
function enqueue<T>(fn: () => Promise<T>): Promise<T> {
  const next = chain.then(fn, fn);
  chain = next.catch(() => {});
  return next;
}

/** Identity for subsequent wire requests. Mirrors the supabase.ts test hook
 *  (which drives backend.ts's authUserId()). */
const current: { uid: string | null } = { uid: null };

export const edgeIdentity = {
  set(uid: string | null) {
    current.uid = uid;
  },
  get(): string | null {
    return current.uid;
  },
  /** Alias used inside the auth fake (reads without the set/get pairing). */
  current(): string | null {
    return current.uid;
  },
};

/** RFC 4648 base32 encode (no padding) — for generated TOTP secrets. */
function base32Encode(bytes: Uint8Array): string {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  let out = "";
  for (const b of bytes) {
    value = (value << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return out;
}

type Row = Record<string, unknown>;

/**
 * One wire request = one transaction with the caller's identity.
 *
 * CRITICAL (proven by probe, 2026-09-26): the role/claims SET LOCAL statements
 * and the payload SQL MUST travel in ONE bundled db.exec() script. Executing
 * them as separate exec()/query() calls on the same connection leaves RLS
 * policies evaluating with a stale/absent identity — `mg_is_admin()` returns
 * true to a preceding SELECT, yet the INSERT's WITH CHECK fails with 42501
 * (PGlite session-state quirk; the shared fixture seed avoids it only because
 * db.exec() runs its whole script as one batch). Bundling also matches the
 * wire contract: PostgREST applies JWT claims and runs the statement inside a
 * single request transaction.
 */
async function wireQuery(sql: string): Promise<Row[]> {
  return enqueue(async () => {
    const db = await getEdgeDb();
    const uidAtCall = current.uid;
    const identity = uidAtCall
      ? `set local role authenticated; set local request.jwt.claims = '${JSON.stringify({ sub: uidAtCall, role: "authenticated", aal: "aal2" })}';`
      : `set local role anon; set local request.jwt.claims = '';`;
    // One batch: BEGIN → SET role → SET claims → payload → COMMIT (5
    // statements). db.exec() returns one result per statement; the payload
    // result is at index 3. Its RETURNING/SELECT rows are the PostgREST-
    // shaped response body.
    const script = `begin; ${identity} ${sql}; commit;`;
    try {
      const results = await db.exec(script);
      const payload = results[3];
      return ((payload && payload.rows) ?? []) as Row[];
    } catch (e) {
      // The batch aborted mid-script; clear any implicit txn state.
      try {
        await db.exec("rollback");
      } catch {
        /* nothing to roll back */
      }
      // Diagnostics for the denials a test EXPECTS (error tokens) and for
      // unexpected failures; the expected-denial chatter stays quiet in
      // verbose output by logging one line through console.log.
      console.log(
        `[bridge] request failed: ${String((e as { message?: string })?.message ?? e).slice(0, 160)}`,
      );
      throw e;
    }
  });
}

/** Admin-context SQL for post-condition verification and test setup. */
/** The current TOTP code for a base32 secret (test helper: the "authenticator
 *  app" side of the Gap #4 tests). */
export function edgeTotp(secretBase32: string): string {
  return totpNow(secretBase32);
}

export async function adminSql(sql: string): Promise<Row[]> {
  return enqueue(async () => {
    const db = await getEdgeDb();
    const res = await db.query(sql);
    return res.rows as Row[];
  });
}

/** Owner-session multi-statement script (db.exec batch, like the seed).
 *  Unlike adminSql (one prepared statement), this can carry
 *  `set local role/claims` prologs needed by guard triggers that read the
 *  JWT (e.g. the admin-only site-registry guard). */
export async function adminExec(script: string): Promise<Row[]> {
  return enqueue(async () => {
    const db = await getEdgeDb();
    const results = await db.exec(`begin; ${script}; commit;`);
    // Payload = last result before COMMIT.
    const payload = results[results.length - 2];
    return ((payload && payload.rows) ?? []) as Row[];
  });
}

// ---------------------------------------------------------------------------
// value literals
// ---------------------------------------------------------------------------

function lit(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number") {
    if (!Number.isFinite(v)) return "null";
    return String(v);
  }
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "string") return `'${v.replace(/'/g, "''")}'`;
  if (typeof v === "object") return `'${JSON.stringify(v).replace(/'/g, "''")}'::jsonb`;
  throw new Error(`BRIDGE_UNSUPPORTED_LITERAL:${typeof v}`);
}

const jsonbCols = new Map<string, Set<string>>();

async function jsonbColumns(table: string): Promise<Set<string>> {
  const hit = jsonbCols.get(table);
  if (hit) return hit;
  // Deliberately NOT adminSql(): execWrite runs inside an already-enqueued
  // request, and adminSql re-enqueues — a self-deadlock. A read-only catalog
  // lookup can safely run on the connection outside the request mutex.
  const db = await getEdgeDb();
  const res = await db.query(
    `select column_name from information_schema.columns
      where table_schema = 'public' and table_name = '${table.replace(/'/g, "''")}'
        and data_type = 'jsonb'`,
  );
  const set = new Set(res.rows.map((r) => String((r as Row).column_name)));
  jsonbCols.set(table, set);
  return set;
}

async function typedValue(
  table: string,
  col: string,
  v: unknown,
): Promise<string> {
  if (v !== null && v !== undefined && typeof v === "object") {
    return lit(v); // objects/arrays go to jsonb explicitly
  }
  const jb = await jsonbColumns(table);
  if (jb.has(col)) return `${lit(v)}::jsonb`;
  return lit(v);
}

function pgErrorObject(e: unknown): { message: string; code?: string } {
  const err = e as { code?: string; message?: string };
  return {
    message: err?.message ?? (e instanceof Error ? e.message : String(e)),
    code: err?.code,
  };
}

// ---------------------------------------------------------------------------
// the PostgREST-ish builder (awaitable via then())
// ---------------------------------------------------------------------------

/** Hosted PostgREST applies db-max-rows (default 1,000) to every response
 *  with no explicit Range/Limit — the SEC-4 truncation defect, emulated so
 *  the wire contract the app must survive is REAL in tests: a regression to
 *  a bare select("*") on a >1,000-row table fails here instead of passing
 *  by accident against an uncapped bridge. */
const POSTGREST_MAX_ROWS = 1000;

class WireQuery {
  private table = "";
  private cols = "*";
  private wheres: string[] = [];
  private orderSql = "";
  private limitSql = "";
  private rangeSql = "";
  private values: Record<string, unknown> | null = null;
  private isUpdate = false;
  private onConflictCols: string[] | null = null;
  private ignoreDup = false;
  private wantSingle = false;
  private maybe = false;

  from(table: string) {
    this.table = table;
    return this;
  }

  // supabase-js passes upsert options through the select() call.
  select(cols = "*", opts?: { onConflict?: string }) {
    this.cols = cols;
    if (opts?.onConflict) {
      this.onConflictCols = opts.onConflict.split(",").map((c) => c.trim());
    }
    return this;
  }

  eq(col: string, val: unknown) {
    this.wheres.push(`${col} = ${lit(val)}`);
    return this;
  }

  // Session 8 (AI-1): the AI search executor needs these PostgREST filters.
  neq(col: string, val: unknown) {
    this.wheres.push(`${col} <> ${lit(val)}`);
    return this;
  }

  in(col: string, vals: unknown[]) {
    this.wheres.push(vals.length ? `${col} in (${vals.map(lit).join(", ")})` : "false");
    return this;
  }

  // Session 9: PostgREST `is.null` filter (notification read/dismiss state).
  is(col: string, val: null | boolean) {
    this.wheres.push(`${col} is ${val === null ? "null" : val ? "true" : "false"}`);
    return this;
  }

  gte(col: string, val: unknown) {
    this.wheres.push(`${col} >= ${lit(val)}`);
    return this;
  }

  lte(col: string, val: unknown) {
    this.wheres.push(`${col} <= ${lit(val)}`);
    return this;
  }

  ilike(col: string, pattern: string) {
    this.wheres.push(`${col} ilike ${lit(pattern)}`);
    return this;
  }

  order(col: string, opts?: { ascending?: boolean }) {
    const dir = opts?.ascending === false ? "desc" : "asc";
    // supabase-js ACCUMULATES successive .order() calls into one ORDER BY —
    // mirror that (paged reads append a primary-key tiebreak for stable
    // Range windows across pages).
    this.orderSql = this.orderSql
      ? `${this.orderSql}, ${col} ${dir}`
      : ` order by ${col} ${dir}`;
    return this;
  }

  limit(n: number) {
    this.limitSql = ` limit ${Math.trunc(Number(n))}`;
    return this;
  }

  /** Parity with supabase-js (`.abortSignal()`): the in-process Postgres has no
   *  socket to cancel, so the signal is accepted and not acted on. */
  abortSignal(_signal: AbortSignal) {
    return this;
  }

  /** PostgREST Range header: `Range: from-to` (inclusive) → LIMIT/OFFSET.
   *  SEC-4's paged reads (pagedRows/allRows) depend on this — it is how
   *  the app fetches past the row cap instead of silently truncating. */
  range(from: number, to: number) {
    const f = Math.max(0, Math.trunc(Number(from)));
    const t = Math.max(0, Math.trunc(Number(to)));
    this.rangeSql = ` limit ${Math.max(0, t - f + 1)} offset ${f}`;
    return this;
  }

  insert(values: Record<string, unknown>, opts?: { ignoreDuplicates?: boolean }) {
    this.values = values;
    this.ignoreDup = !!opts?.ignoreDuplicates;
    return this;
  }

  upsert(values: Record<string, unknown>, opts?: { onConflict?: string; ignoreDuplicates?: boolean }) {
    this.values = values;
    if (opts?.onConflict) this.onConflictCols = opts.onConflict.split(",").map((c) => c.trim());
    this.ignoreDup = !!opts?.ignoreDuplicates;
    return this;
  }

  update(values: Record<string, unknown>) {
    this.values = values;
    this.isUpdate = true;
    return this;
  }

  delete() {
    // PostgREST .delete() carries no body; the exec path dispatches on this
    // sentinel and emits `delete from … where … returning 1 as deleted`.
    this.values = { __delete__: true } as unknown as Record<string, unknown>;
    return this;
  }

  single() {
    this.wantSingle = true;
    return this;
  }

  maybeSingle() {
    this.maybe = true;
    return this;
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  then(resolve: (v: any) => any, reject?: (e: unknown) => any): any {
    return this.exec().then(resolve, reject);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  catch(fn: (e: unknown) => any): any {
    return this.exec().catch(fn);
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private async exec(): Promise<any> {
    try {
      if (this.values !== null) return await this.execWrite();
      const w = this.wheres.length ? ` where ${this.wheres.join(" and ")}` : "";
      // Explicit Range or limit wins; otherwise emulate the hosted
      // db-max-rows cap (SEC-4) — unranged reads are NOT allowed to return
      // more than POSTGREST_MAX_ROWS rows, exactly like production.
      const paging = this.rangeSql || this.limitSql || ` limit ${POSTGREST_MAX_ROWS}`;
      const rows = await wireQuery(
        `select ${this.cols} from public.${this.table}${w}${this.orderSql}${paging}`,
      );
      if (this.maybe) return { data: rows[0] ?? null, error: null };
      if (this.wantSingle) {
        if (rows.length === 0) {
          return {
            data: null,
            error: { message: "PGRST116: no rows returned", code: "PGRST116" },
          };
        }
        return { data: rows[0], error: null };
      }
      return { data: rows, error: null };
    } catch (e) {
      return { data: null, error: pgErrorObject(e) };
    }
  }

  private async execWrite(): Promise<{ data: unknown; error: unknown }> {
    try {
      if (this.values!.__delete__ === true) {
        if (!this.wheres.length) {
          return { data: null, error: { message: "BRIDGE_UNSUPPORTED_DELETE_WITHOUT_WHERE" } };
        }
        const w = this.wheres.join(" and ");
        const rows = await wireQuery(
          `delete from public.${this.table} where ${w} returning 1 as deleted`,
        );
        return { data: rows, error: null };
      }

      if (this.isUpdate) {
        if (!this.wheres.length) {
          return { data: null, error: { message: "BRIDGE_UNSUPPORTED_UPDATE_WITHOUT_WHERE" } };
        }
        const assignments: string[] = [];
        for (const c of Object.keys(this.values!)) {
          assignments.push(`${c} = ${await typedValue(this.table, c, this.values![c])}`);
        }
        const rows = await wireQuery(
          `update public.${this.table} set ${assignments.join(", ")} where ${this.wheres.join(" and ")} returning 1 as updated`,
        );
        // PostgREST semantics: an UPDATE matched to zero rows (stale WHERE or
        // RLS-visibility) is a 200 with an empty array, NOT an error —
        // backend.ts only checks `error`. Guard-trigger violations RAISE and
        // surface through the catch below, exactly like the real wire.
        return { data: rows, error: null };
      }

      const cols = Object.keys(this.values!);
      const colList = cols.join(", ");
      const valSqls: string[] = [];
      for (const c of cols) valSqls.push(await typedValue(this.table, c, this.values![c]));
      const vals = valSqls.join(", ");

      if (this.onConflictCols && this.ignoreDup) {
        const oc = this.onConflictCols.join(", ");
        await wireQuery(
          `insert into public.${this.table} (${colList}) values (${vals}) on conflict (${oc}) do nothing`,
        );
        return { data: null, error: null }; // ignoreDuplicates: no row content
      }

      if (this.onConflictCols) {
        const oc = this.onConflictCols.join(", ");
        const updates = cols
          .filter((c) => !this.onConflictCols!.includes(c))
          .map((c) => `${c} = excluded.${c}`)
          .join(", ");
        const rows = updates
          ? await wireQuery(
              `insert into public.${this.table} (${colList}) values (${vals}) on conflict (${oc}) do update set ${updates} returning *`,
            )
          : await wireQuery(
              `insert into public.${this.table} (${colList}) values (${vals}) on conflict (${oc}) do nothing returning *`,
            );
        return { data: rows, error: null };
      }

      if (this.wantSingle) {
        const rows = await wireQuery(
          `insert into public.${this.table} (${colList}) values (${vals}) returning id`,
        );
        if (rows.length === 0) {
          // RLS/guard-denied insert = zero rows under PostgREST: an error,
          // never fake success. Message carries the RLS wording so
          // backendError() shapes it to the FORBIDDEN token like the wire.
          return {
            data: null,
            error: {
              message: "new row violates row-level security policy for table \"" + this.table + "\" (insert rejected by policy)",
              code: "42501",
            },
          };
        }
        return { data: rows[0], error: null };
      }

      const rows = await wireQuery(
        `insert into public.${this.table} (${colList}) values (${vals}) returning 1 as inserted`,
      );
      if (rows.length === 0) {
        return {
          data: null,
          error: { message: "insert rejected by policy (RLS or guard)", code: "42501" },
        };
      }
      return { data: rows, error: null };
    } catch (e) {
      return { data: null, error: pgErrorObject(e) };
    }
  }
}

// ---------------------------------------------------------------------------
// RPC — named-notation calls through the real definer machinery
// ---------------------------------------------------------------------------

type RpcSpec = { fn: string; args: string[]; textArgs?: string[]; textArrayArgs?: string[]; uuidArrayArgs?: string[] };

const RPC_SPECS: Record<string, RpcSpec> = {
  submit_community_report: { fn: "submit_community_report", args: ["p_tracking_code", "p_category", "p_description", "p_county", "p_district", "p_community", "p_latitude", "p_longitude", "p_contact_phone"] },
  track_community_report: { fn: "track_community_report", args: ["p_code"] },
  triage_community_report: { fn: "triage_community_report", args: ["p_report_id", "p_decision", "p_note"] },
  mg_provision_ministry_user: { fn: "mg_provision_ministry_user", args: ["p_email", "p_role", "p_scope", "p_county", "p_site_ids"], uuidArrayArgs: ["p_site_ids"] },
  provision_user_by_email: { fn: "provision_user_by_email", args: ["p_email", "p_role", "p_scope", "p_county", "p_operator_name"] },
  complete_staff_profile: { fn: "complete_staff_profile", args: ["p_job_title", "p_organization", "p_scope", "p_county", "p_operator_name"] },
  evidence_for_parent: { fn: "evidence_for_parent", args: ["p_parent_type", "p_parent_id"] },
  evidence_url: { fn: "evidence_url", args: ["p_evidence_id", "p_ttl_seconds"] },
  refresh_public_stats: { fn: "refresh_public_stats", args: [] },
  mg_command_center_stats: { fn: "mg_command_center_stats", args: [] },
  mg_audit_activity: { fn: "mg_audit_activity", args: ["p_days"] },
  mg_can_work_corrective_actions: { fn: "mg_can_work_corrective_actions", args: [] },
  // 0079: reviewers pick an assignee from this list.
  mg_assignable_staff: { fn: "mg_assignable_staff", args: ["p_site"] },
  mg_withdraw_evidence: { fn: "mg_withdraw_evidence", args: ["p_evidence", "p_reason"] },
  // SEC-4 v2 (migration 0014): scale surfaces — SECURITY INVOKER aggregation
  // and keyset pages. Named args only (PostgREST named-notation contract).
  // 0019 (RSK-1/2): both take the optional (version, as_of) config selectors.
  mg_risk_scores: { fn: "mg_risk_scores", args: ["p_version", "p_as_of"] },
  mg_risk_explanation: { fn: "mg_risk_explanation", args: ["p_site_id", "p_version", "p_as_of"] },
  mg_incidents_page: { fn: "mg_incidents_page", args: ["p_before", "p_before_id", "p_limit"] },
  mg_inspections_page: { fn: "mg_inspections_page", args: ["p_before", "p_before_id", "p_limit"] },
  mg_compliance_page: { fn: "mg_compliance_page", args: ["p_before", "p_before_id", "p_limit"] },
  // 0021 (Session 9): notification sync, trends, summary report.
  mg_notifications_sync: { fn: "mg_notifications_sync", args: ["p_items"] },
  mg_trend_series: { fn: "mg_trend_series", args: ["p_metric", "p_bucket", "p_from", "p_to"] },
  mg_trend_geo: { fn: "mg_trend_geo", args: ["p_metric", "p_from", "p_to"] },
  mg_summary_report: { fn: "mg_summary_report", args: ["p_from", "p_to"] },
  // 0098: Ministry notices (county lists are text[], not jsonb).
  mg_notice_preview: { fn: "mg_notice_preview", args: ["p_counties"], textArrayArgs: ["p_counties"] },
  mg_notice_send: { fn: "mg_notice_send", args: ["p_request_id", "p_title", "p_body", "p_severity", "p_counties"], textArrayArgs: ["p_counties"] },
  mg_notice_history: { fn: "mg_notice_history", args: ["p_limit"] },
  // 0106: a company administrator sets the status of their company's incident.
  mg_set_incident_status: { fn: "mg_set_incident_status", args: ["p_incident", "p_status"] },
  // 0063/0098: general push preferences.
  mg_push_prefs_set: { fn: "mg_push_prefs_set", args: ["p_prefs"] },
};

async function execRpc(
  fnName: string,
  payload: Record<string, unknown>,
): Promise<{ data: unknown; error: unknown }> {
  const spec = RPC_SPECS[fnName];
  if (!spec) throw new Error(`BRIDGE_UNSUPPORTED_RPC:${fnName}`);
  for (const k of Object.keys(payload)) {
    if (!spec.args.includes(k)) throw new Error(`BRIDGE_UNSUPPORTED_RPC_ARG:${fnName}.${k}`);
  }
  const parts = Object.keys(payload).map((k) => {
    const v = payload[k];
    if (spec.textArrayArgs?.includes(k) && Array.isArray(v)) {
      return `${k} => ARRAY[${v.map((x) => lit(String(x))).join(", ")}]::text[]`;
    }
    if (spec.uuidArrayArgs?.includes(k) && Array.isArray(v)) {
      return `${k} => ARRAY[${v.map((x) => lit(String(x))).join(", ")}]::uuid[]`;
    }
    return `${k} => ${lit(v)}`;
  });
  try {
    // PostgREST returns setof functions as an ARRAY of rows and scalar
    // returns as a single value. In a bare target list Postgres expands a
    // setof-composite into N rows of composite values, which would collapse
    // to rows[0] here — silently truncating evidence lists. Detect the
    // return type from pg_catalog and row-ify setof results explicitly.
    const rt = await rpcReturnType(spec.fn);
    if (rt.startsWith("setof")) {
      const rows = await wireQuery(
        `select to_jsonb(f) as result from public.${spec.fn}(${parts.join(", ")}) f`,
      );
      return { data: rows.map((r) => r.result), error: null };
    }
    const rows = await wireQuery(
      `select public.${spec.fn}(${parts.join(", ")}) as result`,
    );
    const raw = rows[0]?.result ?? null;
    return { data: raw, error: null };
  } catch (e) {
    return { data: null, error: pgErrorObject(e) };
  }
}

const rpcReturnCache = new Map<string, string>();
async function rpcReturnType(fn: string): Promise<string> {
  const hit = rpcReturnCache.get(fn);
  if (hit) return hit;
  const db = await getEdgeDb();
  // proretset distinguishes setof functions; regtype alone renders the
  // ELEMENT type ("evidence"), never "setof evidence".
  const res = await db.query(
    `select case when proretset then 'setof ' || prorettype::regtype::text
                 else prorettype::regtype::text end as rt
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = '${fn.replace(/'/g, "''")}'`,
  );
  const rt = String((res.rows[0] as Row | undefined)?.rt ?? "");
  rpcReturnCache.set(fn, rt);
  return rt;
}

// ---------------------------------------------------------------------------
// storage — object rows under the real storage policies; signing faked
// ---------------------------------------------------------------------------

const KNOWN_OBJECTS = new Set<string>([
  `${EDGE_IDS.opA}/${EDGE_IDS.evidenceA}__haul-road.jpg`,
]);

async function storageInsert(
  bucket: string,
  path: string,
  owner: string | null,
): Promise<{ data: unknown; error: unknown }> {
  try {
    if (!owner) {
      return { data: null, error: { message: "storage upload requires a session" } };
    }
    const rows = await wireQuery(
      `insert into storage.objects (bucket_id, name, owner) values (${lit(bucket)}, ${lit(path)}, ${lit(owner)}) returning 1 as inserted`,
    );
    if (rows.length === 0) {
      return {
        data: null,
        error: {
          message: "new row violates row-level security policy for table \"objects\" (storage upload rejected by policy)",
          code: "42501",
        },
      };
    }
    KNOWN_OBJECTS.add(path);
    return { data: { path }, error: null };
  } catch (e) {
    return { data: null, error: pgErrorObject(e) };
  }
}

// ---------------------------------------------------------------------------
// GoTrue fake
// ---------------------------------------------------------------------------

/** Base32 decode (RFC 4648, no padding) — for TOTP secrets. */
function base32Decode(s: string): Uint8Array {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const c of s.toUpperCase().replace(/=+$/, "")) {
    const idx = alphabet.indexOf(c);
    if (idx === -1) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** RFC 6238 TOTP (30s step, SHA-1, 6 digits) — the same algorithm every
 *  authenticator app runs; proves the real verify contract in tests. */
function totpNow(secretBase32: string, atMs = Date.now()): string {
  const counter = Math.floor(atMs / 1000 / 30);
  const buf = new ArrayBuffer(8);
  const view = new DataView(buf);
  view.setUint32(4, counter >>> 0);
  view.setUint32(0, Math.floor(counter / 2 ** 32) >>> 0);
  // HMAC-SHA1 over the big-endian counter — exactly what authenticators do.
  const digest = createHmac("sha1", Buffer.from(base32Decode(secretBase32)))
    .update(new Uint8Array(buf))
    .digest();
  const off = digest[digest.length - 1] & 0x0f;
  const bin =
    ((digest[off] & 0x7f) << 24) |
    ((digest[off + 1] & 0xff) << 16) |
    ((digest[off + 2] & 0xff) << 8) |
    (digest[off + 3] & 0xff);
  return String(bin % 1_000_000).padStart(6, "0");
}

const authBridge = {
  async signInWithPassword(args: { email: string; password: string }) {
    try {
      const rows = await adminSql(
        `select id, email from auth.users where lower(email) = lower(${lit(args.email)}) limit 1`,
      );
      const user = rows[0];
      if (!user) {
        return { data: { user: null, session: null }, error: { message: "Invalid login credentials" } };
      }
      edgeIdentity.set(user.id as string);
      return { data: { user, session: { user } }, error: null };
    } catch (e) {
      return { data: { user: null, session: null }, error: pgErrorObject(e) };
    }
  },

  async signUp(args: { email: string; password: string; options?: { data?: Record<string, unknown> } }) {
    try {
      const meta = args.options?.data ?? {};
      const rows = await adminSql(
        `select id from auth.users where lower(email) = lower(${lit(args.email)}) limit 1`,
      );
      if (rows.length > 0) {
        return { data: { user: null, session: null }, error: { message: "User already registered" } };
      }
      // The on_auth_user_created trigger creates the profile row — real
      // migration machinery, exercised exactly as in production.
      const inserted = await adminSql(
        `insert into auth.users (id, email, raw_user_meta_data)
         values (gen_random_uuid(), ${lit(args.email)}, ${lit(JSON.stringify(meta))}::jsonb)
         returning id, email`,
      );
      edgeIdentity.set(inserted[0].id as string);
      return { data: { user: inserted[0], session: { user: inserted[0] } }, error: null };
    } catch (e) {
      return { data: { user: null, session: null }, error: pgErrorObject(e) };
    }
  },

  async signInAnonymously() {
    try {
      const rows = await adminSql(
        `insert into auth.users (id, email, raw_user_meta_data)
         values (gen_random_uuid(), null, '{"guest":true}'::jsonb)
         returning id, email`,
      );
      edgeIdentity.set(rows[0].id as string);
      return { data: { user: rows[0], session: { user: rows[0] } }, error: null };
    } catch (e) {
      return { data: { user: null, session: null }, error: pgErrorObject(e) };
    }
  },

  async signOut() {
    edgeIdentity.set(null);
    return { error: null };
  },

  onAuthStateChange(_cb: unknown) {
    return { data: { subscription: { unsubscribe() {} } } };
  },

  async getSession() {
    const uid = edgeIdentity.current();
    if (!uid) return { data: { session: null }, error: null };
    return { data: { session: { user: { id: uid } } }, error: null };
  },

  async resetPasswordForEmail(_email: string, _opts?: unknown) {
    void _email;
    void _opts;
    // The bridge has no mail infrastructure: the request is accepted (the
    // no-enumeration contract is GoTrue's, tested there) and "delivered"
    // by restoring a recovery session for the address directly.
    return { data: {}, error: null };
  },

  async updateUser(args: { password?: string }) {
    try {
      const uid = edgeIdentity.current();
      if (!uid) return { data: { user: null }, error: { message: "Not authenticated" } };
      if (args.password !== undefined) {
        // GoTrue requires a session (the recovery link provides one). The stub
        // stores no credential material — the contract under test is the
        // client surface (session present → accepted), not GoTrue's storage.
        void args;
      }
      return { data: { user: { id: uid } }, error: null };
    } catch (e) {
      return { data: { user: null }, error: pgErrorObject(e) };
    }
  },

  // ------------------------------------------------------------------
  // MFA (Gap #4) — TOTP lifecycle over auth.mfa_factors/mfa_challenges.
  // ------------------------------------------------------------------
  mfa: {
    async getAuthenticatorAssuranceLevel() {
      try {
        const uid = edgeIdentity.current();
        if (!uid) return { data: { currentLevel: null, nextLevel: null }, error: null };
        const rows = await adminSql(
          `select count(*) filter (where status = 'verified') as verified,
                  count(*) filter (where verified_at is not null) as proven
             from auth.mfa_factors f
             left join auth.mfa_challenges c on c.factor_id = f.id
            where f.user_id = '${uid}'`,
        );
        const r = rows[0];
        const hasVerified = Number(r.verified) > 0;
        const currentProven = hasVerified && Number(r.proven) > 0;
        return {
          data: {
            currentLevel: currentProven ? "aal2" : hasVerified ? "aal1" : "aal1",
            nextLevel: hasVerified ? "aal2" : "aal1",
          },
          error: null,
        };
      } catch (e) {
        return { data: null, error: pgErrorObject(e) };
      }
    },

    async listFactors() {
      try {
        const uid = edgeIdentity.current();
        if (!uid) return { data: null, error: { message: "Not authenticated" } };
        const rows = await adminSql(
          `select id, friendly_name, status, factor_type, created_at
             from auth.mfa_factors where user_id = '${uid}' order by created_at`,
        );
        return {
          data: {
            totp: rows.map((r) => ({
              id: r.id as string,
              factor_type: (r.factor_type as string) ?? "totp",
              status: r.status as string,
              friendly_name: (r.friendly_name as string) ?? null,
              created_at: r.created_at as string,
            })),
          },
          error: null,
        };
      } catch (e) {
        return { data: null, error: pgErrorObject(e) };
      }
    },

    async enroll(args: {
      factorType: string;
      friendlyName?: string;
    }) {
      try {
        const uid = edgeIdentity.current();
        if (!uid) return { data: null, error: { message: "Not authenticated" } };
        if (args.factorType !== "totp")
          return { data: null, error: { message: "Unsupported factor type" } };
        const secret = base32Encode(crypto.getRandomValues(new Uint8Array(20)));
        const rows = await adminSql(
          `insert into auth.mfa_factors (user_id, friendly_name, secret, status)
           values ('${uid}', ${args.friendlyName ? lit(args.friendlyName) : "null"}, '${secret}', 'unverified')
           returning id, secret`,
        );
        return {
          data: {
            type: "totp" as const,
            id: rows[0].id as string,
            totp: {
              secret,
              qr_code: null as string | null,
              uri: `otpauth://totp/MineGuard:${uid}?secret=${secret}&issuer=MineGuard`,
            },
          },
          error: null,
        };
      } catch (e) {
        return { data: null, error: pgErrorObject(e) };
      }
    },

    async challenge(args: { factorId: string }) {
      try {
        const uid = edgeIdentity.current();
        if (!uid) return { data: null, error: { message: "Not authenticated" } };
        const owned = await adminSql(
          `select 1 from auth.mfa_factors where id = '${args.factorId}' and user_id = '${uid}'`,
        );
        if (owned.length === 0)
          return { data: null, error: { message: "MFA factor not found" } };
        const rows = await adminSql(
          `insert into auth.mfa_challenges (factor_id, user_id)
           values ('${args.factorId}', '${uid}') returning id`,
        );
        return {
          data: { id: rows[0].id as string, type: "totp" as const, expires_at: Math.floor(Date.now() / 1000) + 300 },
          error: null,
        };
      } catch (e) {
        return { data: null, error: pgErrorObject(e) };
      }
    },

    async verify(args: { factorId: string; challengeId: string; code: string }) {
      try {
        const uid = edgeIdentity.current();
        if (!uid) return { data: null, error: { message: "Not authenticated" } };
        const factor = await adminSql(
          `select secret, status from auth.mfa_factors where id = '${args.factorId}' and user_id = '${uid}'`,
        );
        if (factor.length === 0)
          return { data: null, error: { message: "MFA factor not found" } };
        const expected = totpNow(String(factor[0].secret));
        if (args.code !== expected)
          return { data: null, error: { message: "Invalid TOTP code" } };
        await adminSql(
          `update auth.mfa_factors set status = 'verified', updated_at = now() where id = '${args.factorId}'`,
        );
        await adminSql(
          `update auth.mfa_challenges set verified_at = now() where id = '${args.challengeId}' and user_id = '${uid}'`,
        );
        return {
          data: { access_token: `bridge-aal2-${uid}`, token_type: "bearer" },
          error: null,
        };
      } catch (e) {
        return { data: null, error: pgErrorObject(e) };
      }
    },

    async unenroll(args: { factorId: string }) {
      try {
        const uid = edgeIdentity.current();
        if (!uid) return { data: null, error: { message: "Not authenticated" } };
        const rows = await adminSql(
          `delete from auth.mfa_factors where id = '${args.factorId}' and user_id = '${uid}' returning id`,
        );
        if (rows.length === 0)
          return { data: null, error: { message: "MFA factor not found" } };
        return { data: { id: args.factorId }, error: null };
      } catch (e) {
        return { data: null, error: pgErrorObject(e) };
      }
    },
  },
};

// ---------------------------------------------------------------------------
// exported bridge client (structural superset of the supabase-js surface
// backend.ts uses; anything else fails loudly)
// ---------------------------------------------------------------------------

export function createEdgeClient(): SupabaseClient {
  const unsupported = (what: string): never => {
    throw new Error(`BRIDGE_UNSUPPORTED:${what}`);
  };

  return {
    from(table: string) {
      return new WireQuery().from(table);
    },
    rpc(fnName: string, payload?: Record<string, unknown>) {
      return {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        then: (resolve: any, reject?: any) => execRpc(fnName, payload ?? {}).then(resolve, reject),
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        catch: (fn: any) => execRpc(fnName, payload ?? {}).catch(fn),
      };
    },
    auth: authBridge,
    storage: {
      from(bucket: string) {
        if (bucket !== "evidence") unsupported(`storage bucket ${bucket}`);
        return {
          async upload(path: string, _file: unknown, _opts?: unknown) {
            void _file;
            void _opts;
            return storageInsert(bucket, path, edgeIdentity.get());
          },
          async createSignedUrl(path: string, ttl: number) {
            const exists = KNOWN_OBJECTS.has(path) || (await adminSql(
              `select 1 from storage.objects where bucket_id = 'evidence' and name = ${lit(path)} limit 1`,
            )).length > 0;
            if (!exists) {
              return { data: null, error: { message: "Object not found" } };
            }
            return {
              data: { signedUrl: `https://bridge.local/sign/evidence/${path}?ttl=${ttl}` },
              error: null,
            };
          },
        };
      },
    },
    channel() {
      return unsupported("realtime channel");
    },
    async removeChannel() {
      return "closed";
    },
  } as unknown as SupabaseClient;
}

/**
 * An open assignment for `assigneeId` (0088: an inspector starts an inspection
 * from an assignment), filed the production way — by a supervisor through the
 * data layer — with the caller's identity restored afterwards. Every inspection
 * needs its own assignment (one inspection per assignment).
 */
export async function seedAssignment(
  siteId: string,
  templateId: string,
  assigneeId: string = EDGE_IDS.county,
): Promise<string> {
  const { api } = await import("../../src/lib/backend");
  const { __testSetAuthUserId } = await import("../../src/lib/supabase");
  const previous = edgeIdentity.get();
  __testSetAuthUserId(EDGE_IDS.national);
  edgeIdentity.set(EDGE_IDS.national);
  try {
    return await api.inspections.createAssignment({
      siteId,
      templateId,
      assigneeId,
      dueAt: Date.now() + 24 * 60 * 60 * 1000,
    });
  } finally {
    __testSetAuthUserId(previous);
    edgeIdentity.set(previous);
  }
}

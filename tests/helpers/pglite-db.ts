// ---------------------------------------------------------------------------
// PGlite test harness — a REAL Postgres (WASM, in-process) that applies
// supabase/migrations/*.sql in order from a completely empty database.
//
// Supabase platform objects the migrations depend on (auth schema, storage
// schema, the anon/authenticated/service_role roles, the realtime publication)
// are stubbed here to match Supabase's hosted behaviour: auth.uid()/auth.role()
// read the `request.jwt.claims` GUC exactly like PostgREST sets it, and
// storage.objects has RLS enabled with no policies of its own — the only
// storage policies that exist are the ones our migrations create.
//
// Every role-scoped test runs inside a transaction that is always rolled
// back, so the shared database stays pristine across tests and files.
// ---------------------------------------------------------------------------

import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "..", "..");
const MIGRATIONS_DIR = join(ROOT, "supabase", "migrations");

/** Every .sql file under supabase/migrations, in name order — i.e. exactly
 *  what a fresh deployer would run, top to bottom. Auto-discovered so a new
 *  migration is covered by the suite the moment it lands in the repo. */
export const MIGRATIONS = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort();

export const PLATFORM_STUB = `
-- test-only: upload a file, then record it, as the calling user (0122 refuses a photo record without its file)
create schema if not exists testkit;
create or replace function testkit.add_jsa_photo(p_jsa uuid) returns void language plpgsql as $tk$
declare v_path text := auth.uid()::text || '/' || gen_random_uuid()::text || '__p1.jpg';
begin
  insert into storage.objects (bucket_id, name, owner) values ('jsa-photos', v_path, auth.uid());
  insert into public.jsa_photos (jsa_id, storage_path, file_name, mime_type, size_bytes) values (p_jsa, v_path, 'p1.jpg', 'image/jpeg', 2048);
end $tk$;
grant usage on schema testkit to public;

-- ---- roles Supabase provisions by default ---------------------------------
do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    create role service_role nologin bypassrls;
  end if;
end $$;

-- ---- auth schema ----------------------------------------------------------
create schema auth;

create table auth.users (
  id                 uuid primary key default gen_random_uuid(),
  email              text,
  raw_user_meta_data jsonb not null default '{}'::jsonb,
  email_confirmed_at timestamptz default now(),
  created_at         timestamptz not null default now()
);

-- PostgREST puts the JWT claims into this GUC; our stub reads it the same way.
create or replace function auth.uid() returns uuid
language sql stable as $$
  select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
$$;

create or replace function auth.role() returns text
language sql stable as $$
  select coalesce(
    nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role',
    'anon')
$$;

create or replace function auth.jwt() returns jsonb
language sql stable as $$
  select coalesce(nullif(current_setting('request.jwt.claims', true), '')::jsonb,
                  '{}'::jsonb)
$$;

-- GoTrue MFA stub (Gap #4): the two tables the client-side MFA lifecycle
-- needs. Secrets are stored in PLAINTEXT here — the real GoTrue encrypts
-- them; this stub exists to prove the CLIENT contract, not GoTrue's.
create table auth.mfa_factors (
  id            uuid primary key default gen_random_uuid(),
  user_id       uuid not null references auth.users(id) on delete cascade,
  friendly_name text,
  factor_type   text not null default 'totp',
  secret        text not null,
  status        text not null default 'unverified' check (status in ('unverified','verified')),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create table auth.mfa_challenges (
  id            uuid primary key default gen_random_uuid(),
  factor_id     uuid not null references auth.mfa_factors(id) on delete cascade,
  user_id       uuid not null references auth.users(id) on delete cascade,
  verified_at   timestamptz,
  created_at    timestamptz not null default now()
);

grant usage on schema auth to anon, authenticated;
grant execute on all functions in schema auth to anon, authenticated;

-- ---- storage schema -------------------------------------------------------
create schema storage;

create table storage.buckets (
  id              text primary key,
  name            text,
  public          boolean not null default false,
  file_size_limit bigint,
  allowed_mime_types text[]
);

create table storage.objects (
  id         uuid primary key default gen_random_uuid(),
  bucket_id  text not null references storage.buckets(id),
  name       text not null,
  owner      uuid,
  created_at timestamptz not null default now()
);

-- Hosted Supabase has RLS ON for storage.objects; the only policies that may
-- exist are the ones our own migrations create.
alter table storage.objects enable row level security;

create or replace function storage.foldername(name text) returns text[]
language sql immutable as $$
  select (string_to_array(name, '/'))[1 : cardinality(string_to_array(name, '/')) - 1]
$$;

grant usage on schema storage to anon, authenticated;
grant execute on all functions in schema storage to anon, authenticated;
grant select, insert, update, delete on storage.buckets, storage.objects
  to anon, authenticated;

-- ---- realtime publication -------------------------------------------------
do $$ begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    create publication supabase_realtime;
  end if;
end $$;
`;

let dbPromise: Promise<PGlite> | null = null;

/** Every function in `public` that the clean migration chain defines (own functions only, not extensions'). */
const PUBLIC_FUNCTIONS_SQL = `
  select p.oid::regprocedure::text as sig
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind in ('f', 'p')
     and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`;
let baselineFunctions: Set<string> | null = null;

/** Who may EXECUTE each of those functions. A function with no ACL still has Postgres' default grant to PUBLIC. */
const FUNCTION_GRANTS_SQL = `
  select p.oid::regprocedure::text as sig,
         coalesce((select string_agg(case when a.grantee = 0 then 'public' else quote_ident(r.rolname) end, ', ' order by a.grantee)
                     from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                     left join pg_roles r on r.oid = a.grantee
                    where a.privilege_type = 'EXECUTE' and (a.grantee = 0 or r.rolname in ('anon', 'authenticated', 'service_role'))), '') as grantees
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.prokind in ('f', 'p')
     and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')`;
let baselineGrants: Map<string, string> | null = null;
type GrantRow = { sig: string; grantees: string };

/** Boots the database once per test process: stub → migrations in order. */
export function getDb(): Promise<PGlite> {
  if (!dbPromise) {
    dbPromise = (async () => {
      const db = new PGlite({ extensions: { pgcrypto, pg_trgm } });
      await db.exec(PLATFORM_STUB);
      for (const file of MIGRATIONS) {
        const sql = readFileSync(
          join(ROOT, "supabase", "migrations", file),
          "utf8",
        );
        try {
          await db.exec(sql);
        } catch (e) {
          throw new Error(
            `migration ${file} failed on a clean database: ${
              e instanceof Error ? e.message : String(e)
            }`,
          );
        }
      }
      baselineFunctions = new Set(((await db.query(PUBLIC_FUNCTIONS_SQL)).rows as { sig: string }[]).map((r) => r.sig));
      baselineGrants = new Map(((await db.query(FUNCTION_GRANTS_SQL)).rows as GrantRow[]).map((r) => [r.sig, r.grantees]));
      return db;
    })();
  }
  return dbPromise;
}

/**
 * Test files share ONE database per process, and many of them replay older migrations into it (to re-assert an object they rely
 * on). Replaying an old migration can bring back a function SIGNATURE that a later migration dropped — e.g. 0054 recreates
 * mg_assign_member_site(uuid, uuid), which 0080 dropped — and a function created that way carries Postgres' default EXECUTE for
 * PUBLIC, so `security_posture.sql` then finds anon able to run it and every test that asserts a clean posture fails, depending on
 * which file the runner happened to schedule first (a clean build passes; a build after a replay does not). A real deployment
 * applies each migration once, in order, so this never exists in production.
 *
 * This drops every function in `public` that the clean chain does not define, restoring the state a real deployment has.
 * Returns the signatures it removed (empty when nothing had leaked).
 */
export async function restoreBaselineFunctions(db?: PGlite): Promise<string[]> {
  const d = db ?? (await getDb());
  if (!baselineFunctions) return [];
  const stray = ((await d.query(PUBLIC_FUNCTIONS_SQL)).rows as { sig: string }[]).map((r) => r.sig).filter((sig) => !baselineFunctions!.has(sig));
  const dropped: string[] = [];
  for (const sig of stray) {
    try {
      await d.exec(`drop function ${sig}`); // no CASCADE: a stray overload nothing depends on is dropped, anything else is left alone
      dropped.push(sig);
    } catch { /* something depends on it: not a leaked overload, leave it */ }
  }
  return dropped;
}

/**
 * Puts EXECUTE grants back to what the clean chain produces. Re-running an old migration (0002, 0011, ...) re-opens or strips
 * grants on functions created after it, and every later test file sees that. It matters most for functions reached through a
 * policy: since 0121 a read of storage.objects evaluates mg_can_review_jsa(), so losing that one grant breaks every bucket.
 */
export async function restoreBaselineGrants(db?: PGlite): Promise<void> {
  const d = db ?? (await getDb());
  if (!baselineGrants) return;
  for (const { sig, grantees } of (await d.query(FUNCTION_GRANTS_SQL)).rows as GrantRow[]) {
    const want = baselineGrants.get(sig);
    if (want === undefined || want === grantees) continue;
    await d.exec(`revoke all on function ${sig} from public, anon, authenticated, service_role`);
    if (want) await d.exec(`grant execute on function ${sig} to ${want}`);
  }
}

/** Replays migration files on the shared database, then removes resurrected function signatures and restores grants. */
export async function replayMigrations(files: string[], db?: PGlite): Promise<void> {
  const d = db ?? (await getDb());
  for (const file of files) await d.exec(readFileSync(join(MIGRATIONS_DIR, file), "utf8"));
  await restoreBaselineFunctions(d);
  await restoreBaselineGrants(d);
}

export type Row = Record<string, unknown>;
export type Runner = (sql: string, params?: unknown[]) => Promise<Row[]>;

function lit(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return `'${String(v).replace(/'/g, "''")}'`;
}

async function runIn(db: PGlite, sql: string, params?: unknown[]): Promise<Row[]> {
  // Every statement runs inside its own SAVEPOINT: tests are allowed to
  // catch an expected RLS/guard denial and keep going, and without this the
  // aborted transaction would poison every later statement in the block
  // ("current transaction is aborted").
  //
  // Transaction/session-control statements (BEGIN/COMMIT/ROLLBACK/SAVEPOINT,
  // SET/RESET, …) pass through untouched: wrapping them in a savepoint would
  // either fail outright or corrupt the transaction state that `withRole`
  // deliberately manages itself (e.g. a test's own `rollback` in `finally`).
  const head = sql
    .trim()
    .replace(/;+\s*$/, "")
    .split(/\s/)[0]
    ?.toUpperCase();
  if (
    head &&
    [
      "BEGIN",
      "COMMIT",
      "END",
      "ROLLBACK",
      "SAVEPOINT",
      "RELEASE",
      "SET",
      "RESET",
      "PREPARE",
      "DEALLOCATE",
    ].includes(head)
  ) {
    await db.exec(sql);
    return [];
  }

  await db.exec("savepoint mg_sp");
  try {
    const res = await db.query(sql, params);
    await db.exec("release savepoint mg_sp");
    return res.rows as Row[];
  } catch (e) {
    await db.exec("rollback to savepoint mg_sp").catch(() => {});
    throw e;
  }
}

/**
 * Execute `fn` while the session impersonates a Postgres role with the given
 * JWT claims (null claims = no session), then ALWAYS roll back. Errors thrown
 * by SQL surface as exceptions from `fn`; the transaction is cleaned up first.
 */
export async function withRole<T>(
  role: "anon" | "authenticated" | "postgres",
  claims: Record<string, unknown> | null,
  fn: (run: Runner) => Promise<T>,
): Promise<T> {
  const db = await getDb();
  await db.exec("begin");
  try {
    if (role !== "postgres") await db.exec(`set local role ${role}`);
    await db.exec(
      `set local request.jwt.claims = ${lit(claims ? JSON.stringify(claims) : "")}`,
    );
    const out = await fn((sql, params) => runIn(db, sql, params));
    await db.exec("rollback");
    return out;
  } catch (e) {
    try {
      await db.exec("rollback");
    } catch {
      /* already aborted */
    }
    throw e;
  }
}

/** Convenience: an authenticated (but possibly role-less) session. */
export function asUser<T>(
  userId: string,
  fn: (run: Runner) => Promise<T>,
): Promise<T> {
  return withRole("authenticated", { sub: userId, role: "authenticated" }, fn);
}

/**
 * Affected-row count for `INSERT/UPDATE/DELETE … RETURNING 1`. A write that
 * RLS or a guard trigger rejects touches ZERO rows — `db.query` then returns
 * an empty rows array, which is a legitimate denial signal (not a crash), so
 * it maps to 0. `withRole`'s always-rollback still applies.
 */
export async function affectedRows(
  run: Runner,
  sql: string,
): Promise<number> {
  const rows = await run(sql);
  return rows.length;
}

// ---------------------------------------------------------------------------
// FIXTURE — one shared, deterministic dataset per test process.
// ---------------------------------------------------------------------------

export const IDS = {
  admin: "aaaaaaaa-0000-4000-8000-000000000001",
  opA: "aaaaaaaa-0000-4000-8000-000000000002",
  opB: "aaaaaaaa-0000-4000-8000-000000000003",
  county: "aaaaaaaa-0000-4000-8000-000000000004",
  national: "aaaaaaaa-0000-4000-8000-000000000005",
  guest: "aaaaaaaa-0000-4000-8000-000000000006",
  siteA: "bbbbbbbb-0000-4000-8000-000000000001",
  siteB: "bbbbbbbb-0000-4000-8000-000000000002",
  template: "cccccccc-0000-4000-8000-000000000001",
  inspection: "dddddddd-0000-4000-8000-000000000001",
  /** Approved inspection holding the seeded findings (operators only see findings on approved inspections, 0093). */
  inspectionApproved: "dddddddd-0000-4000-8000-0000000000f1",
  findingA: "eeeeeeee-0000-4000-8000-000000000001",
  findingB: "eeeeeeee-0000-4000-8000-000000000002",
  caA: "eeeeeeee-0000-4000-8000-000000000003",
  incidentA: "ffffffff-0000-4000-8000-000000000001",
  obsB: "ffffffff-0000-4000-8000-000000000002",
  evidenceA: "99999999-0000-4000-8000-000000000001",
};

const adminClaims = JSON.stringify({ sub: IDS.admin, role: "authenticated" });

export const SEED_SQL = `
begin;

-- 1. Accounts. The on_auth_user_created trigger creates every profile row.
insert into auth.users (id, email, raw_user_meta_data) values
  ('${IDS.admin}',  'alice@mineguard.test', '{"name":"Alice Admin"}'),
  ('${IDS.opA}',    'bob@agrilib.test',     '{"name":"Bob Operator"}'),
  ('${IDS.opB}',    'carol@oreco.test',     '{"name":"Carol Operator"}'),
  ('${IDS.county}', 'dave@mineguard.test',  '{"name":"Dave Inspector"}'),
  ('${IDS.national}','erin@mineguard.test', '{"name":"Erin Supervisor"}'),
  ('${IDS.guest}',  'frank@guest.test',     '{"name":"Frank Guest"}');

-- 2. First administrator, provisioned the ONLY way production allows since migration
--    0047: by the project owner as a non-API role (supabase/maintenance/promote_to_admin.sql).
--    There is no self-service bootstrap through the authenticated role any more.
update public.profiles
   set role = 'admin', scope = 'national', profile_complete = true,
       job_title = 'Director', organization = 'MineGuard Liberia'
 where id = '${IDS.admin}';
reset role;
set local request.jwt.claims = '';

-- 3. The admin provisions everyone else (admin-writes-other-profiles path).
set local role authenticated;
set local request.jwt.claims = '${adminClaims}';
-- Companies are REGISTERED (migration 0033: a signed-in session can no longer type
-- a company into existence) — exactly what the Ministry does in Companies.
select public.mg_register_company('AgriLib Mining', 'TST1001/20');
select public.mg_register_company('OreCo Liberia', 'TST1002/20');
-- scope='operator' (migration 0010): operator tenancy is organization-
-- based; 'site' now means staff with explicit site_assignments.
update public.profiles set role = 'operator', scope = 'operator',
       operator_name = 'AgriLib Mining', county = 'Bomi', profile_complete = true
 where id = '${IDS.opA}';
update public.profiles set role = 'operator', scope = 'operator',
       operator_name = 'OreCo Liberia', county = 'Grand Cape Mount',
       profile_complete = true
 where id = '${IDS.opB}';
-- Corrective actions are answered by safety officers / site managers only (0046):
-- the fixture's company operators hold that role, as a real company's would.
reset role;
update public.organization_members set org_role = 'safety_officer'
 where user_id in ('${IDS.opA}', '${IDS.opB}');
set local role authenticated;
update public.profiles set role = 'inspector', scope = 'county',
       county = 'Bomi', profile_complete = true, job_title = 'County Inspector'
 where id = '${IDS.county}';
update public.profiles set role = 'supervisor', scope = 'national',
       profile_complete = true, job_title = 'Compliance Supervisor'
 where id = '${IDS.national}';
-- ${IDS.guest} deliberately stays role-less (unassigned "guest" account).

-- 4. Registry + workflow records (admin context: sites/templates guards).
insert into public.sites
  (id, code, name, operator_name, mineral_type, county, district, community,
   status, latitude, longitude, created_by) values
  ('${IDS.siteA}', 'MGL-BOMI-0001', 'Bomi River Wash Plant', 'AgriLib Mining',
   'Gold', 'Bomi', 'Senjeh', 'Bomi Hills', 'active', 6.85, -10.85, '${IDS.admin}'),
  ('${IDS.siteB}', 'MGL-GRANDC-0001', 'Cape Mount Ore Site', 'OreCo Liberia',
   'Iron ore', 'Grand Cape Mount', 'Garwula', 'Kerry Town', 'active',
   7.10, -11.10, '${IDS.admin}');

insert into public.inspection_templates
  (id, name, description, active, sections, created_by) values
  ('${IDS.template}', 'Routine Site Inspection',
   'Baseline safety + environment checks', true,
   '[{"title":"Safety","questions":[{"id":"q1","label":"PPE in use?","type":"boolean","required":true}]}]'::jsonb,
   '${IDS.admin}');

insert into public.inspections
  (id, site_id, template_id, inspector_id, status, answers) values
  ('${IDS.inspection}', '${IDS.siteA}', '${IDS.template}', '${IDS.admin}',
   'draft', '[]'::jsonb);

-- The two seeded findings sit on an APPROVED inspection: operators only see a
-- finding once its inspection is approved (migration 0093), and this is what an
-- operator's own findings look like in production. IDS.inspection stays a draft.
insert into public.inspections
  (id, site_id, template_id, inspector_id, status, answers, submitted_at, reviewed_at) values
  ('${IDS.inspectionApproved}', '${IDS.siteA}', '${IDS.template}', '${IDS.admin}',
   'approved', '[]'::jsonb, now() - interval '2 days', now() - interval '1 day');

insert into public.findings
  (id, inspection_id, site_id, title, severity, created_by_id) values
  ('${IDS.findingA}', '${IDS.inspectionApproved}', '${IDS.siteA}',
   'Unguarded jaw crusher', 'high', '${IDS.admin}'),
  ('${IDS.findingB}', '${IDS.inspectionApproved}', '${IDS.siteB}',
   'Tailings pond overtopping risk', 'critical', '${IDS.admin}');

insert into public.corrective_actions
  (id, finding_id, site_id, description, due_at, opened_by_id) values
  ('${IDS.caA}', '${IDS.findingA}', '${IDS.siteA}',
   'Install machine guard and retrain crew', now() + interval '7 days',
   '${IDS.admin}');
reset role;
set local request.jwt.claims = '';

-- 5. Operator files an incident at his own site (RLS insert path).
set local role authenticated;
set local request.jwt.claims = '{"sub":"${IDS.opA}","role":"authenticated"}';
-- (migration 0121: a person reporting an incident must say which JSA applied, or why none did)
insert into public.incidents
  (id, site_id, type, severity, description, occurred_at, reported_by_id,
   report_source, jsa_not_applicable_reason) values
  ('${IDS.incidentA}', '${IDS.siteA}', 'near_miss', 'medium',
   'Haul truck near miss at the ramp junction', now() - interval '1 day',
   '${IDS.opA}', 'operator', 'no_jsa_existed');

-- The operator also attaches the evidence for that incident: the evidence
-- INSERT policy requires uploaded_by_id = auth.uid(), so it must be written
-- in HIS session, not the admin's.
insert into public.evidence
  (id, storage_path, parent_type, parent_id, site_id, kind, file_name,
   mime_type, size_bytes, uploaded_by_id) values
  ('${IDS.evidenceA}',
   '${IDS.opA}/${IDS.evidenceA}__haul-road.jpg',
   'incident', '${IDS.incidentA}', '${IDS.siteA}', 'photo', 'haul-road.jpg',
   'image/jpeg', 2048, '${IDS.opA}');
reset role;
set local request.jwt.claims = '';

-- 6. Observation at site B (admin session).
set local role authenticated;
set local request.jwt.claims = '${adminClaims}';
insert into public.environmental_observations
  (id, site_id, category, verification, description, observed_at,
   reported_by_id) values
  ('${IDS.obsB}', '${IDS.siteB}', 'water_pollution', 'alleged',
   'Orange discharge entering the stream below the plant',
   now() - interval '2 days', '${IDS.admin}');
reset role;
set local request.jwt.claims = '';

-- 7. The matching storage object, uploaded into the operator's own namespace
--    (storage INSERT policy: uid folder + assigned role).
set local role authenticated;
set local request.jwt.claims = '{"sub":"${IDS.opA}","role":"authenticated"}';
insert into storage.objects (bucket_id, name, owner) values
  ('evidence', '${IDS.opA}/${IDS.evidenceA}__haul-road.jpg', '${IDS.opA}');
reset role;
set local request.jwt.claims = '';

-- 8. World-readable mirrors + audit row (superuser context, RLS bypassed).
insert into public.meta (key, value)
  values ('public_stats', '{"sites":2,"incidents":1}'::jsonb)
  on conflict (key) do nothing;

insert into public.community_reports
  (id, tracking_code, category, description, county, status) values
  ('99999999-0000-4000-8000-000000000010', 'CR-TEST0001', 'pollution',
   'Brown water near the wash plant', 'Bomi', 'submitted');

insert into public.report_tracking (tracking_code, status)
  values ('CR-TEST0001', 'submitted') on conflict (tracking_code) do nothing;

insert into public.rate_limits (bucket, count)
  values ('community_report:global', 0)
  on conflict (bucket) do nothing;

insert into public.audit_log
  (actor_id, actor_label, action, entity_type, entity_id, summary) values
  ('${IDS.admin}', 'Alice Admin', 'site.create', 'site', '${IDS.siteA}',
   'seeded fixture site');

commit;
`;

let fixturePromise: Promise<typeof IDS> | null = null;

/** Seeds the shared fixture exactly once per process. */
export function getFixture(): Promise<typeof IDS> {
  if (!fixturePromise) {
    fixturePromise = (async () => {
      const db = await getDb();
      try {
        await db.exec(SEED_SQL);
      } catch (e) {
        // Leave no half-open transaction behind, or every later test would
        // fail with "current transaction is aborted".
        await db.exec("rollback").catch(() => {});
        throw e;
      }
      return IDS;
    })();
  }
  return fixturePromise;
}


/**
 * Migration 0121: a JSA needs at least three photos to be submitted. This adds three through the same row-level security a real
 * preparer uses, so run it in the PREPARER's session (draft JSA, prepared_by = auth.uid()) just before mg_jsa_submit. $1 = the JSA id.
 */
export const ADD_JSA_PHOTOS_SQL = `select testkit.add_jsa_photo($1)`;

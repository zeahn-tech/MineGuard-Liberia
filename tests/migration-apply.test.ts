// ---------------------------------------------------------------------------
// MIGRATION APPLICATION TESTS — the mechanical check the forensic re-audit
// (docs/11 §0.2) demanded: run every file under supabase/migrations/ against
// a COMPLETELY EMPTY database, in order, and fail if any statement errors.
//
// The original 0002 referenced types/signatures that did not exist in 0001
// (`report_status`, `evidence_parent_type`, enum params, a two-argument
// mg_can_access_site in the storage policy) and had no transaction, so a
// clean apply would have halted halfway and silently skipped the storage
// section. Applying the files through getDb() IS that verification: the
// helper throws with the offending migration name if anything fails.
// ---------------------------------------------------------------------------

import { afterAll, beforeAll, describe, expect, test, afterEach } from "bun:test";
import {
  getDb,
  getFixture,
  MIGRATIONS,
  restoreBaselineGrants,
  withRole,
  type Runner,
} from "./helpers/pglite-db";
import { readFileSync } from "node:fs";
import { join } from "node:path";

beforeAll(() => getFixture());

// This file re-applies 0011 (the deny-by-default function surface), which strips EXECUTE from every function created
// AFTER it. 0104's storage policies call mg_help_is_developer(), so a later `select` on storage.objects as
// `authenticated` would fail on the shared database (0104's and 0121's storage policies call functions). Re-apply the
// migrations below, then restore every grant to the clean-chain state; production never replays 0011, so this is test
// plumbing only.
afterAll(async () => {
  const db = await getDb();
  for (const m of ["0104_developer_help_requests.sql", "0105_help_request_ticket_fields.sql", "0116_enforce_aal2_for_mfa_accounts.sql"]) {
    await db.exec(readFileSync(join(ROOT, "supabase", "migrations", m), "utf8"));
  }
  await restoreBaselineGrants(db);
});

// This file re-applies older migrations on the ONE database shared with every
// other test file (idempotency checks), which clobbers later hardening. Restore
// the final state of the newest migration after every test so assertions — and
// the other files that run afterwards — always see the real end state.
afterEach(async () => {
  const db = await getDb();
  for (const m of [
    "0023_security_audit_hardening.sql",
    "0024_self_service_tenant_lockdown.sql",
    "0025_company_status_membership_invitations.sql",
    "0026_company_workforce.sql",
    "0027_site_scoped_access.sql",
    "0028_account_names_invitation_cleanup.sql", "0029_onboarding_officer_bulk_import.sql", "0030_registrar_role_value.sql", "0031_company_registrar.sql", "0032_government_roles_hold_no_company.sql", "0033_companies_are_registered_not_typed.sql", "0034_company_notifications.sql", "0035_profile_settings_photo_deletion.sql", "0036_site_scoped_update_policies.sql", "0037_company_profile_and_site_requests.sql", "0038_company_activity_history.sql", "0039_oversight_and_admin_user_removal.sql", "0040_emergency_alerts.sql", "0041_emergency_authority_corrections.sql", "0048_close_admin_bootstrap.sql", "0049_public_user_identity.sql", "0050_public_reports_feedback.sql", "0052_public_content.sql", "0065_site_code_hardening.sql", "0066_county_reject_digits.sql", "0067_grace_period_control.sql", "0068_atomic_site_approval.sql", "0069_request_note_not_on_site.sql", "0080_site_assignment_reason_move_notify.sql", "0084_revoke_client_privileges_template_assignment_tables.sql", "0093_operator_findings_approved_only.sql", "0100_worker_site_code_read.sql", "0101_ministry_role_assignment_hardening.sql", "0111_licence_expiry.sql", "0112_export_schedules.sql",
    "0113_export_in_app_delivery.sql",
    "0116_enforce_aal2_for_mfa_accounts.sql",
    "0117_push_adoption_by_account_type.sql",
  ]) {
    await db.exec(readFileSync(join(ROOT, "supabase", "migrations", m), "utf8"));
  }
});

const ROOT = join(import.meta.dir, "..");

async function one(run: Runner, sql: string): Promise<Record<string, unknown>> {
  const rows = await run(sql);
  return rows[0];
}

function scalar(row: Record<string, unknown> | undefined): unknown {
  if (!row) return undefined;
  return Object.values(row)[0];
}

describe("migrations apply to a clean database", () => {
  test("every .sql file is discovered in order", () => {
    expect(MIGRATIONS.length).toBeGreaterThanOrEqual(4);
    expect(MIGRATIONS).toEqual([...MIGRATIONS].sort());
    expect(MIGRATIONS[0]).toBe("0001_initial_schema.sql");
    // The session's own migrations must all be present in the repo listing.
    expect(MIGRATIONS).toContain("0002_grants_and_storage.sql");
    expect(MIGRATIONS).toContain("0003_profiles_read_hardening.sql");
    expect(MIGRATIONS).toContain("0005_per_source_report_rate_limit.sql");
    expect(MIGRATIONS).toContain("0009_audit_integrity.sql");
    expect(MIGRATIONS).toContain("0010_organizations_scopes_permissions.sql");
    expect(MIGRATIONS).toContain("0011_function_execute_surface.sql");
  });

  test("0001 core objects exist (tables, RLS, triggers, RPCs)", async () => {
    await withRole("postgres", null, async (run) => {
      const tables = await one(
        run,
        `select count(*) from information_schema.tables
          where table_schema = 'public' and table_type = 'BASE TABLE'`,
      );
      // 14 domain tables + evidence_url_audit (0006) + 0010's four
      // (organizations, admin_areas, site_assignments, permissions) + 0015's
      // two GIS boundary tables (admin_boundaries, site_boundaries) + 0019's
      // risk_config_versions + 0020's ai_request_log + 0021's notifications.
      // …+ 0025's organization_members and organization_invitations.
      expect(Number(scalar(tables))).toBe(83); // 0126 adds four test_data_* tables (RLS on, no client grants: definer-only); 0121 adds jsa_photos; 0112 adds export_schedules; 0104 adds help_requests; 0098 adds ministry_notices; 0094 adds nav_seen; 0085 adds platform_developers; 0079 adds inspection_assignments; 0078 adds inspection_template_versions; 0077 adds report_attachments + report_attachment_url_audit; 0075 adds service_ratings + content_helpful_daily; 0065 adds county_codes + site_code_counters + platform_settings; 0063 adds push_preferences + general_push_outbox + general_push_deliveries; 0054 adds organization_member_blocks; …0051 adds public_content + public_content_events; 0051 adds three ministry_voice_* tables; 0049 adds public_feedback; 0048 adds account_restriction_events; 0037 adds site_registration_requests; 0040 adds six emergency tables; 0043 adds job_safety_analyses; 0044 adds emergency_contacts; 0046 adds four worker_voice_* tables

      const rls = await one(
        run,
        `select count(*) from pg_tables
          where schemaname = 'public' and rowsecurity = true`,
      );
      // every table above has RLS, including 0015's two boundary tables and
      // 0019's risk_config_versions + 0020's ai_request_log + 0021's notifications
      // …and 0025's two RPC-only tables.
      expect(Number(scalar(rls))).toBe(83); // 0126: four test_data_* tables; 0121 adds jsa_photos; 0112: export_schedules (RLS on, no policy, no client grant: definer-only); 0104: help_requests (RLS on, no policy, no client grant: definer-only); 0098: ministry_notices (RLS on, no policy, no client grant: definer-only); 0094: nav_seen (RLS, own rows only); 0085: platform_developers (RLS on, no policy, no client grant: definer-only); 0079: inspection_assignments (RLS: assignee or reviewer-in-scope); 0078: inspection_template_versions (RLS, staff read, definer-written); 0077: report_attachments (RLS, staff read) + report_attachment_url_audit (RLS, no policy, no client grant); 0075: service_ratings + content_helpful_daily (RLS on, no policy, no client grant: definer-only); 0065: county_codes + site_code_counters + platform_settings (RLS on, no policy, no client grant: definer-only); 0063: push_preferences + general_push_outbox + general_push_deliveries (RLS on, no client grants; reachable only through definer functions); 0054: organization_member_blocks (RLS, administrator-read); 0051: public_content + public_content_events (RLS); 0051: three ministry_voice_* tables (RLS; reports/events reviewer-read, identity closed); 0049: public_feedback (RLS, reviewer read); 0048: account_restriction_events (RLS, admin read); 0040: six emergency tables, all RLS-closed; 0043: job_safety_analyses; 0044: emergency_contacts; 0046: four worker_voice_* tables, all RLS-closed

      const guards = await one(
        run,
        `select count(*) from pg_trigger
          where tgname like '%_guard' and not tgisinternal`,
      );
      expect(Number(scalar(guards))).toBeGreaterThanOrEqual(9);
    });
  });

  test("0002 is idempotent — it can be re-run without error", async () => {
    const db = await getDb();
    const sql = readFileSync(
      join(ROOT, "supabase", "migrations", "0002_grants_and_storage.sql"),
      "utf8",
    );
    // db.exec resolves to the per-statement results (BEGIN/GRANT/…), so the
    // invariant is simply: re-running never errors, and the policy surface is
    // unchanged afterwards (no duplicate/overwritten policies).
    await db.exec(sql);
    await db.exec(sql);
    // 0002 is the historical GRANTS file: re-running it re-opens the client
    // surface (SELECT/INSERT/UPDATE/DELETE to anon + authenticated, and the
    // permissive default privileges — including EXECUTE on every function,
    // which revives mg_resolve_organization for anon). This suite shares ONE
    // database with every other test file, so re-apply 0009 (SEC-3 hardening),
    // 0010 (the tenant/permission work) and 0011 (the deny-by-default
    // function surface — 0002's blanket EXECUTE grants must not survive it)
    // to restore the hardened state before any later test observes it.
    await db.exec(
      readFileSync(
        join(ROOT, "supabase", "migrations", "0009_audit_integrity.sql"),
        "utf8",
      ),
    );
    await db.exec(
      readFileSync(
        join(ROOT, "supabase", "migrations", "0010_organizations_scopes_permissions.sql"),
        "utf8",
      ),
    );
    await db.exec(
      readFileSync(
        join(ROOT, "supabase", "migrations", "0011_function_execute_surface.sql"),
        "utf8",
      ),
    );
    const storage = await db.query<{ n: string }>(
      `select count(*)::text as n from pg_policies
        where schemaname = 'storage' and tablename = 'objects'`,
    );
    // 3 evidence policies + 4 avatar policies (0035) + 1 staff-read policy for the report-uploads bucket (0077)
    // + 3 help-screenshots policies (0104: own-folder insert, developer read, developer delete)
    // + 1 restrictive second-factor policy (0116: mg_aal2_required)
    expect(Number(storage.rows[0]?.n)).toBe(15); // + 3 jsa-photos policies (0121)
  });

  test("0003 is idempotent — it can be re-run without error", async () => {
    const db = await getDb();
    const sql = readFileSync(
      join(ROOT, "supabase", "migrations", "0003_profiles_read_hardening.sql"),
      "utf8",
    );
    await db.exec(sql);
    await db.exec(sql);
    const profiles = await db.query<{ n: string }>(
      `select count(*)::text as n from pg_policies
        where schemaname = 'public' and tablename = 'profiles'
          and policyname <> 'mg_aal2_required'`, // 0116's restrictive second-factor policy is pinned in its own test
    );
    expect(Number(profiles.rows[0]?.n)).toBe(3);
  });

  test("0005 is idempotent — it can be re-run without error", async () => {
    const db = await getDb();
    const sql = readFileSync(
      join(ROOT, "supabase", "migrations", "0005_per_source_report_rate_limit.sql"),
      "utf8",
    );
    await db.exec(sql);
    await db.exec(sql);
    const fns = await db.query<{ n: string }>(
      `select count(*)::text as n from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname in ('submit_community_report', 'mg_client_ip')`,
    );
    // create or replace (not create) ⇒ re-running must never duplicate.
    expect(Number(fns.rows[0]?.n)).toBe(2);
  });

  test("0005 keeps the RPC signature that 0002 grants and the client calls", async () => {
    // Gap Closure Directive acceptance: same public contract. The identity
    // signature in pg_proc must still equal the one 0002's EXECUTE grant
    // names and src/lib/backend.ts invokes — otherwise a fresh install would
    // break the public reporting endpoint while looking green.
    const db = await getDb();
    const sig = await db.query<{ identity: string }>(
      `select pg_get_function_identity_arguments(p.oid) as identity
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'submit_community_report'`,
    );
    expect(sig.rows[0]?.identity).toBe(
      "p_tracking_code text, p_category text, p_description text, p_county text, p_district text, p_community text, p_latitude double precision, p_longitude double precision, p_contact_phone text",
    );
  });

  test("0005's limiter helper is stable and NOT security definer", async () => {
    // mg_client_ip reads a session GUC; it must not need (or carry) definer
    // privileges, and it must be marked stable so the planner can treat it
    // as constant within a statement.
    const db = await getDb();
    const rows = await db.query<{
      provolatile: string;
      prosecdef: boolean;
    }>(
      `select provolatile, prosecdef from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'mg_client_ip'`,
    );
    expect(rows.rows[0]?.provolatile).toBe("s");
    expect(rows.rows[0]?.prosecdef).toBe(false);
  });

  test("0006 is idempotent and keeps the mint-gate signature", async () => {
    const db = await getDb();
    const sql = readFileSync(
      join(ROOT, "supabase", "migrations", "0006_evidence_url_revocation.sql"),
      "utf8",
    );
    await db.exec(sql);
    await db.exec(sql);
    const fns = await db.query<{ n: string }>(
      `select count(*)::text as n from pg_proc p
         join pg_namespace n2 on n2.oid = p.pronamespace
        where n2.nspname = 'public'
          and p.proname = 'evidence_url'
          and pg_get_function_identity_arguments(p.oid) =
              'p_evidence_id uuid, p_ttl_seconds integer'`,
    );
    // create or replace ⇒ re-running must never duplicate the signature.
    expect(Number(fns.rows[0]?.n)).toBe(1);
    // The audit table exists with RLS enabled and no policies (definer-only).
    const audit = await db.query<{ rls: boolean; policies: string }>(
      `select c.relrowsecurity as rls,
              (select count(*)::text from pg_policies pol
                where pol.schemaname = 'public'
                  and pol.tablename = 'evidence_url_audit'
                  and pol.policyname <> 'mg_aal2_required') as policies
         from pg_class c
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname = 'evidence_url_audit'`,
    );
    expect(audit.rows[0]?.rls).toBe(true);
    expect(audit.rows[0]?.policies).toBe("0");
  });

  test("0002 wraps itself in a single transaction", () => {
    const sql = readFileSync(
      join(ROOT, "supabase", "migrations", "0002_grants_and_storage.sql"),
      "utf8",
    );
    // Assert against executable SQL only: the header comment legitimately
    // NARRATES the historical defect signatures, and a raw-text not.toContain
    // would false-positive on that documentation.
    const code = sql
      .split("\n")
      .filter((l) => !l.trim().startsWith("--"))
      .join("\n");
    expect(/^\s*begin\s*;/im.test(code)).toBe(true);
    expect(/^\s*commit\s*;/im.test(code)).toBe(true);
    // The signatures granted must match 0001's definitions exactly.
    expect(code).toContain(
      "public.provision_user_by_email(text, text, text, text, text)",
    );
    expect(code).toContain("public.triage_community_report(uuid, text, text)");
    expect(code).toContain("public.evidence_for_parent(text, uuid)");
    expect(code).toContain(
      "public.submit_community_report(text, text, text, text, text, text, double precision, double precision, text)",
    );
    // The defect signatures must NOT reappear in executable SQL.
    expect(code).not.toContain("public.report_status");
    expect(code).not.toContain("public.evidence_parent_type");
    expect(code).not.toContain("public.user_role,");
    expect(code).not.toContain("mg_can_access_site(e.county, e.operator_name)");
  });

  test("evidence bucket exists with the 25MB cap", async () => {
    await withRole("postgres", null, async (run) => {
      const b = await one(
        run,
        "select id, public, file_size_limit from storage.buckets where id = 'evidence'",
      );
      expect(b).toBeDefined();
      expect(b!.public).toBe(false);
      expect(Number(b!.file_size_limit)).toBe(26214400);
    });
  });

  test("exactly the intended storage policies exist (no stale variants)", async () => {
    await withRole("postgres", null, async (run) => {
      const rows = await run(
        `select policyname from pg_policies
          where schemaname = 'storage' and tablename = 'objects'
          order by policyname`,
      );
      const names = rows.map((r) => r.policyname);
      // 0001 and 0002 converge on the same three names; the historical
      // 0002-only names ("…own namespace", "…storage read") must be gone.
      // …plus 0035's four owner-only avatar policies.
      expect(names).toEqual([
        "avatars delete own",
        "avatars insert own",
        "avatars read own",
        "avatars update own",
        "evidence owner update",
        "evidence read scoped",
        "evidence upload own folder",
        // 0104: help screenshots (own-folder insert; developers read and delete)
        "help screenshots developer delete",
        "help screenshots developer read",
        "help screenshots insert own",
        "jsa photos delete own", // 0121
        "jsa photos read scoped",
        "jsa photos upload own folder",
        "mg_aal2_required", // 0116: restrictive second-factor policy
        // 0077: staff may read reporter files that have a row; no client role may write the bucket
        "report uploads staff read",
      ]);
    });
  });
});

describe("no self-service first administrator (migration 0047 closed the bootstrap)", () => {
  test("an authenticated account can NOT claim admin even while no role exists", async () => {
    // Before 0047 the profile guard allowed this (first-run bootstrap). With open public
    // registration it must be refused; the owner provisions the first admin out of band
    // (supabase/maintenance/promote_to_admin.sql, a non-API role).
    await withRole("postgres", null, async (run) => {
      await run(`insert into auth.users (id, email) values
          ('dddddddd-0000-4000-8000-00000000aaaa', 'bootstrap@mineguard.test')`);
      // Simulate the zero-administrator state inside this transaction only.
      await run("update public.profiles set role = null, scope = null");
      await run("set local role authenticated");
      await run(
        `set local request.jwt.claims = '{"sub":"dddddddd-0000-4000-8000-00000000aaaa","role":"authenticated"}'`,
      );
      let message = "";
      try {
        await run(
          `update public.profiles set role = 'admin', scope = 'national', profile_complete = true
            where id = 'dddddddd-0000-4000-8000-00000000aaaa'`,
        );
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      }
      expect(message).toContain("FORBIDDEN_ROLE_CHANGE");
    });
  });

  test("a non-admin still cannot self-assign a role afterwards", async () => {
    await withRole("postgres", null, async (run) => {
      await run("set local role authenticated");
      await run(
        `set local request.jwt.claims = '{"sub":"${(await getFixture()).guest}","role":"authenticated"}'`,
      );
      let message = "";
      try {
        await run(
          `update public.profiles set role = 'admin'
            where id = '${(await getFixture()).guest}'`,
        );
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      }
      expect(message).toContain("FORBIDDEN_ROLE_CHANGE");
    });
  });
});

describe("RLS policy hygiene (§0.1 regression suite)", () => {
  test("anon is DENIED profiles even before RLS is evaluated", async () => {
    // 0003 revokes anon's table privileges outright: this must be a hard
    // 42501, not merely an empty result set.
    await withRole("anon", null, async (run) => {
      let message = "";
      try {
        await run("select * from public.profiles");
      } catch (e) {
        message = e instanceof Error ? e.message : String(e);
      }
      expect(message).toContain("permission denied for table profiles");
    });
  });

  test("reintroducing the 0001 defect IS detected by that assertion", async () => {
    // Sensitivity proof (remediation-prompt verification gate): re-grant anon
    // + recreate the permissive 0001 policy inside a transaction, and the
    // same read that must fail above now returns the whole directory — i.e.
    // the assertion is genuinely sensitive to the defect, and rolling back
    // restores the hardened state.
    await withRole("postgres", null, async (run) => {
      await run("grant select on public.profiles to anon");
      await run(
        `create policy "profiles read" on public.profiles for select using (true)`,
      );
      await run("set local role anon");
      await run("set local request.jwt.claims = ''");
      const rows = await run("select id, email from public.profiles");
      expect(rows.length).toBeGreaterThan(0); // defect visible ⇒ tests fail
    });

    // …and after rollback the directory is closed again.
    await withRole("anon", null, async (run) => {
      let denied = false;
      try {
        await run("select * from public.profiles");
      } catch (e) {
        denied = (e instanceof Error ? e.message : String(e)).includes(
          "permission denied",
        );
      }
      expect(denied).toBe(true);
    });
  });

  test("world-readable surface: no table-level anon read; report_tracking and meta are NOT listable (0023 audit F4; 0051 retired live stats)", async () => {
    await withRole("anon", null, async (run) => {
      for (const t of ["report_tracking", "meta"]) {
        let denied = "";
        try {
          await run(`select count(*) from public.${t}`);
        } catch (e) {
          denied = String((e as Error).message);
        }
        expect(denied, t).toMatch(/permission denied/i);
      }
    });
  });

  test("admin-only RPCs must never succeed for anon", async () => {
    await withRole("anon", null, async (run) => {
      for (const stmt of [
        `select public.provision_user_by_email('x@y.z', 'inspector', 'national')`,
        `select public.triage_community_report(gen_random_uuid(), 'verified')`,
        `select public.complete_staff_profile('t', 'o')`,
      ]) {
        let message = "";
        try {
          await run(stmt);
        } catch (e) {
          message = e instanceof Error ? e.message : String(e);
        }
        // Which layer refuses is lineage-dependent: Postgres grants EXECUTE
        // to PUBLIC by default, so before 0002's revokes bite, anon reaches
        // the definer body and is stopped by its internal admin check
        // (FORBIDDEN). After the revokes apply, the privilege layer refuses
        // (permission denied). What must NEVER happen is a successful call —
        // i.e. an empty error message.
        expect(message).toMatch(/FORBIDDEN|permission denied/i);
      }
    });
  });

  test("authenticated users can execute the documented RPC surface", async () => {
    const f = await getFixture();
    await withRole(
      "authenticated",
      { sub: f.opA, role: "authenticated" },
      async (run) => {
        const rows = await run(
          `select e.id from public.evidence_for_parent('incident', '${f.incidentA}') e`,
        );
        expect(rows.length).toBe(1);
        expect(rows[0].id).toBe(f.evidenceA);
      },
    );
  });
});

describe("0009 audit & integrity foundation (SEC-1/2/3)", () => {
  test("0009 is idempotent — it can be re-run without error", async () => {
    const db = await getDb();
    const sql = readFileSync(
      join(ROOT, "supabase", "migrations", "0009_audit_integrity.sql"),
      "utf8",
    );
    await db.exec(sql);
    await db.exec(sql);
    // Re-running must not duplicate triggers or revive dropped policies.
    const trig = await db.query<{ touch: string; audit: string }>(
      `select
         (select count(*)::text from pg_trigger
           where tgname like '%\\_touch' and not tgisinternal) as touch,
         (select count(*)::text from pg_trigger
           where tgname like '%\\_audit' and not tgisinternal) as audit`,
    );
    // 10 domain tables + organizations (0010's integrity stamps).
    // 0025 adds organization_members + organization_invitations.
    expect(Number(trig.rows[0]?.touch)).toBe(27); // 0104: help_requests (touch only, not audited); 0075: service_ratings (touch only, deliberately not audited); 0054: organization_member_blocks; 0051: public_content; 0049: public_feedback; 0029: organization_imports; 0037: site_registration_requests; 0040: five emergency tables; 0043: job_safety_analyses; 0044: emergency_contacts; 0046: four worker_voice_* tables, all RLS-closed
    // …and organizations + site_assignments join the audit trail: exactly one
    // row per mutation, one trigger per table. 0015 adds the two boundary
    // tables (admin_boundaries, site_boundaries) to the trail; 0019 adds
    // risk_config_versions (one audit row per published version).
    expect(Number(trig.rows[0]?.audit)).toBe(32); // 0098: ministry_notices; 0085: platform_developers; 0079: inspection_assignments; 0054: organization_member_blocks; 0051: public_content; 0049: public_feedback; 0040: five emergency tables (push_subscriptions deliberately not audited); 0043: job_safety_analyses; 0044: emergency_contacts; 0046: four worker_voice_* tables, all RLS-closed
    // "audit append" (0001) stays gone; only the staff-read policy remains.
    const pol = await db.query<{ n: string }>(
      `select count(*)::text as n from pg_policies
        where schemaname = 'public' and tablename = 'audit_log'
          and policyname <> 'mg_aal2_required'`, // 0116's restrictive second-factor policy is pinned in its own test
    );
    expect(Number(pol.rows[0]?.n)).toBe(1);
    // Re-running 0009 DROPS and recreates triage_community_report — a fresh
    // function materializes the platform-default PUBLIC grant, undoing
    // 0011's surface for that signature. Re-apply 0011 so the pinned GAP-0
    // block (and every later suite) observes the hardened surface.
    await db.exec(
      readFileSync(
        join(ROOT, "supabase", "migrations", "0011_function_execute_surface.sql"),
        "utf8",
      ),
    );
    // 0008's admin DELETE policy stays dropped — archive is the lifecycle.
    const tpl = await db.query<{ n: string }>(
      `select count(*)::text as n from pg_policies
        where schemaname = 'public' and tablename = 'inspection_templates'
          and policyname ilike '%delete%'`,
    );
    expect(Number(tpl.rows[0]?.n)).toBe(0);
  });

  test("SEC-1: audit_log grants are read-only for clients", async () => {
    const db = await getDb();
    const audit = await db.query<{ p: string | null }>(
      `select string_agg(privilege_type, ',' order by privilege_type) as p
         from information_schema.table_privileges
        where table_schema = 'public' and table_name = 'audit_log'
          and grantee in ('anon', 'authenticated')`,
    );
    // authenticated keeps SELECT ("audit staff read" is the row filter);
    // anon holds nothing; neither holds any write privilege.
    expect(audit.rows[0]?.p).toBe("SELECT");
  });

  test("SEC-3: no DELETE for any client role; anon trimmed to the mirrors", async () => {
    const db = await getDb();
    const rows = (
      await db.query<{
        t: string;
        a_del: boolean;
        a_ins: boolean;
        n_sel: boolean;
        n_ins: boolean;
      }>(
        `select c.relname::text as t,
                has_table_privilege('authenticated', c.oid::regclass, 'DELETE') as a_del,
                has_table_privilege('authenticated', c.oid::regclass, 'INSERT') as a_ins,
                has_table_privilege('anon', c.oid::regclass, 'SELECT') as n_sel,
                has_table_privilege('anon', c.oid::regclass, 'INSERT') as n_ins
           from pg_class c
           join pg_namespace n on n.oid = c.relnamespace
          where n.nspname = 'public' and c.relkind = 'r'
          order by c.relname`,
      )
    ).rows;
    expect(rows.length).toBeGreaterThanOrEqual(15);
    for (const r of rows) {
      expect(r.a_del, `authenticated must not hold DELETE on ${r.t}`).toBe(false);
      // audit_log (0009) and 0025's RPC-only membership/invitation tables are
      // read-only for clients: every write goes through a definer RPC.
      const READ_ONLY = new Set([
        "audit_log", "organization_members", "organization_invitations",
        "organization_imports", "organization_import_rows", "site_registration_requests",
        // 0065: definer-only reference/counter tables (no client grant at all)
        "county_codes", "site_code_counters", "platform_settings",
        // 0040: emergency alerts are written only through self-authorizing RPCs
        "emergency_alerts", "emergency_alert_revisions", "emergency_alert_acks",
        "emergency_alert_views", "emergency_alert_deliveries", "push_subscriptions",
        "account_restriction_events", // 0048: administrator read-only history
        "public_feedback", // 0049: reviewer read-only; every write goes through an RPC
        "public_content", // 0051: column-granted published reads only; writes through RPCs
        "public_content_events", // 0051: no client access at all
        "inspection_template_versions", // 0084: read-only for clients; the definer trigger writes the rows
        "export_schedules", // 0112: no client grant at all; the owner's own schedules go through definer RPCs
      ]);
      expect(r.a_ins, `authenticated INSERT on ${r.t}`).toBe(!READ_ONLY.has(r.t));
      expect(r.n_ins, `anon must not hold INSERT on ${r.t}`).toBe(false);
      // 0023 (audit F4): report_tracking is no longer anon-readable. 0051 retired the last
      // table-level anon read (meta / live public_stats); public_content is column-granted.
      const anonReadable = false;
      expect(r.n_sel, `anon SELECT surface on ${r.t}`).toBe(anonReadable);
    }
  });

  test("SEC-2: integrity columns, audit diff column, archive column", async () => {
    const db = await getDb();
    const cols = await db.query<{ n: string }>(
      `select count(*)::text as n from information_schema.columns
        where table_schema = 'public'
          and table_name in ('profiles','sites','inspection_templates','inspections',
                             'findings','corrective_actions','incidents',
                             'environmental_observations','community_reports','evidence')
          and column_name in ('updated_at','updated_by','row_version')`,
    );
    expect(Number(cols.rows[0]?.n)).toBe(30); // 10 domain tables × 3 columns

    const extra = await db.query<{ n: string }>(
      `select count(*)::text as n from information_schema.columns
        where table_schema = 'public'
          and ((table_name = 'audit_log' and column_name = 'details')
            or (table_name = 'inspection_templates' and column_name = 'archived_at'))`,
    );
    expect(Number(extra.rows[0]?.n)).toBe(2);

    const rv = await db.query<{ column_default: string; is_nullable: string }>(
      `select column_default, is_nullable from information_schema.columns
        where table_schema = 'public' and table_name = 'sites'
          and column_name = 'row_version'`,
    );
    expect(String(rv.rows[0]?.column_default)).toContain("1");
    expect(rv.rows[0]?.is_nullable).toBe("NO");
  });

  test("SEC-1/2: trigger functions are SECURITY DEFINER; triage writes no manual audit row", async () => {
    const db = await getDb();
    const fns = await db.query<{ proname: string; prosecdef: boolean }>(
      `select p.proname, p.prosecdef
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public'
          and p.proname in ('mg_audit_row', 'mg_touch_row')
        order by p.proname`,
    );
    expect(fns.rows.length).toBe(2);
    // mg_audit_row MUST be definer (clients hold no audit INSERT privilege);
    // mg_touch_row is definer for search_path/consistency parity.
    expect(fns.rows.every((r) => r.prosecdef)).toBe(true);

    const triage = await db.query<{ def: string; identity: string }>(
      `select pg_get_functiondef(p.oid) as def,
              pg_get_function_identity_arguments(p.oid) as identity
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'triage_community_report'`,
    );
    // Public contract unchanged (0002's EXECUTE grant names this signature),
    // but the hand-rolled audit INSERT is gone — triggers own the trail.
    expect(triage.rows[0]?.identity).toBe(
      "p_report_id uuid, p_decision text, p_note text",
    );
    expect(triage.rows[0]?.def).not.toContain("insert into public.audit_log");

    const guard = await db.query<{ def: string }>(
      `select pg_get_functiondef(p.oid) as def
         from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'mg_guard_template_write'`,
    );
    expect(guard.rows[0]?.def).toContain("ARCHIVE_ONLY");
  });

  test("default privileges: future tables start closed", async () => {
    // 0002's default privileges handed anon+authenticated SELECT/INSERT/
    // UPDATE/DELETE to every future table. 0009 rewrote them: authenticated
    // gets SELECT/INSERT/UPDATE (RLS still the row boundary), anon gets
    // nothing — verified on a freshly created table's inherited ACL.
    await withRole("postgres", null, async (run) => {
      await run("create table public._mg0009_acl_probe (id int)");
      const rows = await run(
        `select has_table_privilege('anon', 'public._mg0009_acl_probe', 'SELECT') as n_sel,
                has_table_privilege('anon', 'public._mg0009_acl_probe', 'INSERT') as n_ins,
                has_table_privilege('authenticated', 'public._mg0009_acl_probe', 'SELECT') as a_sel,
                has_table_privilege('authenticated', 'public._mg0009_acl_probe', 'INSERT') as a_ins,
                has_table_privilege('authenticated', 'public._mg0009_acl_probe', 'DELETE') as a_del`,
      );
      expect(rows[0].n_sel).toBe(false);
      expect(rows[0].n_ins).toBe(false);
      expect(rows[0].a_sel).toBe(true);
      expect(rows[0].a_ins).toBe(true);
      expect(rows[0].a_del).toBe(false);
      await run("drop table public._mg0009_acl_probe");
    });
  });
});

// ---------------------------------------------------------------------------
// SEC-5 / SITE-1 — migration 0010 (organizations, geography, permission
// matrix). Its header promises idempotency "verified by
// tests/migration-apply.test.ts"; this block is that verification.
// ---------------------------------------------------------------------------
describe("0010 organizations, scopes & permissions (SEC-5/SITE-1)", () => {
  async function snapshot(): Promise<{ orgs: string; areas: string; perms: string }> {
    const db = await getDb();
    const r = await db.query<{ orgs: string; areas: string; perms: string }>(
      `select (select count(*)::text from public.organizations) as orgs,
              (select count(*)::text from public.admin_areas) as areas,
              (select count(*)::text from public.permissions) as perms`,
    );
    return r.rows[0];
  }

  test("0010 is idempotent — re-runs mint nothing new", async () => {
    const db = await getDb();
    const sql = readFileSync(
      join(ROOT, "supabase", "migrations", "0010_organizations_scopes_permissions.sql"),
      "utf8",
    );
    // An earlier re-run inside this file (the 0002 idempotency test) may
    // still be the one that bound rows a committed suite left behind — the
    // backfill is data-driven. From here on every re-run must be a no-op:
    // no duplicate organizations, admin areas, or matrix rows.
    await db.exec(sql);
    const first = await snapshot();
    await db.exec(sql);
    expect(await snapshot()).toEqual(first);
    // The matrix seeds exactly once (11 admin — 0019 adds risk.config.write —
    // + 4 supervisor + 3 inspector + 1 operator, then 0031 adds admin's
    // workforce.oversee and the registrar's single organizations.write) — the
    // unique constraint is the backstop, the count is the drift alarm.
    expect(Number(first.perms)).toBe(38); // 0111: licence_expiry.write for admin, registrar and supervisor; 0098: notices.broadcast for admin; 0067: platform_settings.write for admin and registrar; 0051: content.author/review for admin+supervisor, content.publish for admin; 0040: emergency.read for admin, supervisor and inspector (no role holds emergency.manage — owner decision); 0043: jsa.read for the same three
    // The scope enum stands at its six values: the rename-and-repoint
    // sequence skips straight through on re-run (no seven-value creep, no
    // resurrection of the three-value predecessor).
    const enumVals = await db.query<{ n: string }>(
      `select count(*)::text as n
         from pg_enum e
         join pg_type t on t.oid = e.enumtypid
        where t.typname = 'user_scope'`,
    );
    expect(Number(enumVals.rows[0]?.n)).toBe(6);
  });

  test("the 0010 policy surface is recreated, not duplicated", async () => {
    const db = await getDb();
    const pol = await db.query<{ t: string; n: string }>(
      `select tablename::text as t, count(*)::text as n
         from pg_policies
        where schemaname = 'public'
          and tablename in ('admin_areas','organizations','permissions','site_assignments')
          and policyname <> 'mg_aal2_required' -- 0116's restrictive second-factor policy is pinned in its own test
        group by tablename
        order by tablename`,
    );
    // drop-if-exists + create: exactly one policy per operation —
    // read/insert/update on the three guarded tables, read-only matrix.
    expect(pol.rows.map((r) => [r.t, Number(r.n)])).toEqual([
      ["admin_areas", 3],
      ["organizations", 3],
      ["permissions", 1],
      // 0027 adds one extra read policy (company managers read their company's assignments).
      ["site_assignments", 4],
    ]);
  });
});

// ---------------------------------------------------------------------------
// GAP-0 — migration 0011 (deny-by-default function execute surface).
// docs/04 Gap 0: privileged surfaces must be guarantees, not intent. Before
// 0011 the intent (0009/0010's per-function revokes) was defeated by the
// built-in PUBLIC grant — anon executed triage_community_report and
// mg_resolve_organization despite explicit revokes. These tests pin the
// surface so the guarantee survives every future migration.
// ---------------------------------------------------------------------------
describe("GAP-0: function execute surface (0011)", () => {
  /** Our own functions — extension members (pgcrypto/pg_trgm planner
   *  support) are a platform surface, not ours, and are excluded. */
  const OUR_FNS = `
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and not exists (
            select 1 from pg_depend d
             where d.classid = 'pg_proc'::regclass and d.objid = p.oid
               and d.deptype = 'e')`;
  const SIG = `p.proname || '(' || pg_catalog.oidvectortypes(p.proargtypes) || ')'`;

  /** The complete, documented anon surface: the two public flows. This set
   *  includes any PUBLIC-fallback grant (has_function_privilege accounts
   *  for it), so a recreated function with the platform-default =X fails
   *  here too. */
  const ANON_SURFACE = [
    // 0116: PostgREST runs the pre-request hook as the request's own role, so anon must be able to execute it. It returns at
    // once for any role other than `authenticated` and reads nothing.
    "mg_pre_request()",
    "refresh_public_stats()",
    "submit_community_report(text, text, text, text, text, text, double precision, double precision, text)",
    "track_community_report(text)",
  ];

  /** The complete authenticated surface: the client RPC surface + the
   *  authorization helpers policies/invoker guards evaluate as the caller. */
  const AUTH_SURFACE = [
    "complete_staff_profile(text, text, text, text, text)",
    "evidence_for_parent(text, uuid)",
    "evidence_url(uuid, integer)",
    // 0116: second-factor rule and PostgREST pre-request hook (policies and the hook evaluate them as the caller)
    "mg_aal2_satisfied()",
    "mg_accept_invitation(uuid)",
    // 0035 (profile settings, photo, deletion): each acts only on the caller
    "mg_account_deletion_blockers()",
    // 0039: administrator removal of users + the Ministry oversight summary (each self-authorizes)
    "mg_admin_account_deletion_blockers(uuid)",
    "mg_admin_prepare_account_deletion(uuid, text)",
    "mg_admin_user_directory(text, integer, integer)",
    // 0068: the Ministry approves a site request in ONE transaction (self-authorizes: sites.insert)
    "mg_approve_site_request(uuid, jsonb, text)",
    // 0027 (Phase D): site-scoped personnel
    "mg_assign_member_site(uuid, uuid, text)",
    "mg_can_access_site(uuid)",
    "mg_can_access_site_row(uuid, text, text, text, uuid)",
    // 0026 (Phase C): company workforce administration (each self-authorizes)
    "mg_can_manage_company(uuid)",
    // 0029 (Phase E): onboarding officer + bulk import (each self-authorizes)
    "mg_can_manage_emergency(uuid)",
    "mg_can_onboard_company(uuid)",
    "mg_can_view_emergency(uuid)",
    "mg_cancel_membership_request()",
    // 0037: company profile + site registration requests (each self-authorizes)
    "mg_cancel_site_request(uuid)",
    "mg_command_center_stats()",
    // 0038: curated activity history for companies / site managers (self-authorizes)
    "mg_company_activity(uuid, uuid, integer, timestamp with time zone, uuid)",
    // 0031 (registrar): the company directory (self-authorizes on organizations.write)
    "mg_company_directory()",
    // 0067: a company administrator reads their own company's licence status (self-authorizes: active company administrator only)
    "mg_company_licence_status()",
    "mg_company_oversight()",
    // 0065: registrar preview (hard errors, format warning, near-match duplicates) — self-authorizes on organizations.write
    "mg_company_registration_check(text, text)",
    "mg_company_workforce(uuid)",
    // 0014's five scale surfaces — SECURITY INVOKER row sources 0011 must
    // keep granted when it re-runs (see 0011 header, bullet E).
    "mg_compliance_page(timestamp with time zone, uuid, integer)",
    // 0051 (Public User Phase D): approved public content — each re-checks its permission
    "mg_content_can_view()",
    "mg_content_get(uuid)",
    "mg_content_list(text, text, integer)",
    "mg_content_revise(uuid)",
    "mg_content_save(uuid, text, text, text, text, text, text, jsonb, timestamp with time zone, timestamp with time zone, text, text)",
    "mg_content_transition(uuid, text, text, jsonb)",
    // 0025 (Phase B): company lifecycle + invitations (each self-authorizes)
    "mg_create_company_admin_invitation(uuid, text)",
    "mg_create_org_invitation(uuid, text, text)",
    "mg_decide_membership_request(uuid, boolean, text)",
    "mg_decide_site_request(uuid, text, text, uuid)",
    "mg_emergency_ack(uuid, integer, text, timestamp with time zone)",
    "mg_emergency_activate(uuid, text, integer)",
    "mg_emergency_close(uuid, text, text, text, integer)",
    "mg_emergency_create(uuid, text, text, text, text, text, text, text, text)",
    "mg_emergency_dashboard(uuid)",
    "mg_emergency_dispatch_allowed(uuid)",
    "mg_emergency_manageable_sites()",
    "mg_emergency_mark_displayed(uuid, integer)",
    "mg_emergency_update(uuid, integer, text, text, text, text, text, text, text, text, text)",
    // 0049 (Public User Phase C): feedback queue for reviewers
    // 0112: scheduled exports by email (the owner's own schedules only; the server-side three are service_role)
    "mg_export_download(uuid)",                      // 0113: the owner's own in-app schedules only; audited and rate-limited
    "mg_export_schedule_delete(uuid)",
    "mg_export_schedule_save(text, text, integer, integer, text)",   // 0113 adds the delivery channel
    "mg_export_schedule_set_enabled(uuid, boolean)",
    "mg_export_schedules_mine()",
    "mg_feedback_queue(text, integer)",
    // 0093: policy helper for operator finding visibility (own auth.uid() check, returns one boolean)
    "mg_finding_inspection_approved(uuid)",
    "mg_has_permission(text)",
    "mg_import_apply(uuid, jsonb)",
    "mg_import_check(uuid, jsonb)",
    "mg_import_start(uuid, uuid, text, integer)",
    "mg_import_status(uuid)",
    "mg_import_unsent(uuid, integer)",
    "mg_incidents_page(timestamp with time zone, uuid, integer)",
    "mg_inspections_page(timestamp with time zone, uuid, integer)",
    "mg_is_admin()",
    // 0048 (Public User Phase B): identity helpers + administrator restriction of public accounts
    "mg_is_anonymous()",
    "mg_is_public_user()",
    "mg_is_reviewer()",
    "mg_is_staff()",
    "mg_is_verified_public_user()",
    // 0111: licence expiry register + entry (permission licence_expiry.write, enforced inside the functions)
    "mg_licence_expiry_list()",
    // 0067: Ministry-only grace period control (permission platform_settings.write, enforced inside the functions)
    "mg_licence_grace_status()",
    // 0065: the date the licence grace period ends (NULL = off) — signed-in callers only
    "mg_licence_grace_until()",
    // 0080: site moves, impact facts for the warning dialog (each self-authorizes)
    "mg_member_site_impact(uuid, uuid)",
    "mg_move_member_site(uuid, uuid, uuid, text)",
    "mg_my_access_class()",
    // 0049: an account's own reports and feedback
    "mg_my_community_reports()",
    "mg_my_emergency_alerts()",
    "mg_my_feedback()",
    "mg_my_membership()",
    "mg_my_pending_invitations()",
    // 0021 (Session 9): notification sync
    "mg_my_push_status()",
    "mg_notifications_sync(jsonb)",
    "mg_operator_name()",
    "mg_pre_request()",
    "mg_prepare_account_deletion()",
    "mg_prepare_invitation_send(uuid)",
    "mg_profile()",
    // 0101: Ministry role + scope + sites in one transaction (self-authorizes: administrator only)
    "mg_provision_ministry_user(text, text, text, text, uuid[])",
    // 0117: push reach by account type (self-authorizes: administrator only; counts only)
    "mg_push_adoption_by_type()",
    "mg_register_company(text, text)",
    "mg_register_push_subscription(text, text, text, text)",
    "mg_release_invitation_send(uuid)",
    "mg_request_membership(uuid)",
    "mg_request_site(uuid, text, text, text, text, text, double precision, double precision, text)",
    "mg_respond_feedback(uuid, text, text, text)",
    "mg_revoke_invitation(uuid)",
    "mg_revoke_member(uuid)",
    // 0019: risk config reader/builder + the (version, as_of) readers that
    // replaced the 0014 zero-config signatures.
    "mg_risk_build(jsonb, jsonb, integer)",
    "mg_risk_config_at(timestamp with time zone)",
    "mg_risk_explanation(uuid, integer, timestamp with time zone)",
    "mg_risk_scores(integer, timestamp with time zone)",
    "mg_role()",
    "mg_search_companies(text)",
    "mg_set_account_restriction(uuid, boolean, text)",
    // 0065: registrar adds / corrects a company licence number — self-authorizes on organizations.write
    "mg_set_company_licence(uuid, text, text)",
    "mg_set_company_status(uuid, text, text)",
    // 0067: change or switch off the platform-wide grace date (reason required, audited, admins notified)
    "mg_set_licence_expiry(uuid, date, text)",
    "mg_set_licence_grace_until(date, text)",
    "mg_set_member_role(uuid, text)",
    "mg_set_my_avatar(boolean)",
    "mg_site_roster(uuid)",
    // 0021 (Session 9): summary report + trend source/geo/series (invoker)
    "mg_summary_report(date, date)",
    "mg_trend_events(text)",
    "mg_trend_geo(text, date, date)",
    "mg_trend_series(text, text, date, date)",
    "mg_unassign_member_site(uuid, uuid, text, boolean)",
    "mg_unregister_push_subscription(text)",
    "mg_update_company_profile(uuid, text, text, text, text, text)",
    "mg_update_my_profile(text, text)",
    // 0015 (GIS): pure definer validator the boundary CHECK constraints call.
    "mg_valid_geojson_polygon(jsonb)",
    // 0065: pure invoker-rights licence-number validator (no table access) — used by the licence guard trigger
    "mg_validate_licence(text)",
    // 0100: an assigned worker reads their own site's live company code (self-authorizes: active member assigned to the site)
    "mg_wv_member_site_code(uuid)",
    "provision_user_by_email(text, text, text, text, text)",
    "refresh_public_stats()",
    "submit_community_report(text, text, text, text, text, text, double precision, double precision, text)",
    "submit_my_community_report(text, text, text, text, text, double precision, double precision, text)",
    "submit_public_feedback(text, text, text)",
    "track_community_report(text)",
    "triage_community_report(uuid, text, text)",
  ];

  /** Executed first in this block: it re-applies 0011 (cleaning any surface
   *  drift earlier re-runs introduced) before the pins observe it. */
  test("0011 is idempotent — re-runs leave the surface unchanged", async () => {
    const db = await getDb();
    const sql = readFileSync(
      join(ROOT, "supabase", "migrations", "0011_function_execute_surface.sql"),
      "utf8",
    );
    const snap = async () =>
      (
        await db.query<{ f: string; pub: boolean; anon: boolean; auth: boolean }>(
          `select ${SIG} as f,
                  case when p.proacl is null then true
                       else exists (select 1 from aclexplode(p.proacl) a
                                     where a.grantee = 0 and a.privilege_type = 'EXECUTE')
                  end as pub,
                  has_function_privilege('anon', p.oid, 'EXECUTE') as anon,
                  has_function_privilege('authenticated', p.oid, 'EXECUTE') as auth
             ${OUR_FNS}
             order by 1`,
        )
      ).rows;
    await db.exec(sql);
    const first = await snap();
    await db.exec(sql);
    expect(await snap()).toEqual(first);
  });

  test("anon executes exactly the two public flows", async () => {
    const db = await getDb();
    const rows = (
      await db.query<{ f: string }>(
        `select ${SIG} as f
           ${OUR_FNS}
             and has_function_privilege('anon', p.oid, 'EXECUTE')
           order by 1`,
      )
    ).rows.map((r) => r.f);
    expect(rows).toEqual(ANON_SURFACE);
    // Machinery is unreachable for anon in particular: 0010's intent is now
    // a guarantee.
    expect(rows.join()).not.toContain("mg_resolve_organization");
    expect(rows.join()).not.toContain("triage_community_report");
  });

  test("no function retains a PUBLIC execute grant (the =X fallback)", async () => {
    const db = await getDb();
    const rows = (
      await db.query<{ f: string }>(
        `select ${SIG} as f
           ${OUR_FNS}
             and (p.proacl is null
                  or exists (select 1 from aclexplode(p.proacl) a
                              where a.grantee = 0 and a.privilege_type = 'EXECUTE'))
           order by 1`,
      )
    ).rows.map((r) => r.f);
    // A freshly created function materializes the built-in PUBLIC grant on
    // this PostgreSQL (default privileges cannot express its removal), so
    // this pin is what forces every future migration to revoke it explicitly.
    expect(rows).toEqual([]);
  });

  test("authenticated executes exactly the pinned allowlist", async () => {
    const db = await getDb();
    const rows = (
      await db.query<{ f: string }>(
        `select ${SIG} as f
           ${OUR_FNS}
             and has_function_privilege('authenticated', p.oid, 'EXECUTE')
           order by 1`,
      )
    ).rows.map((r) => r.f);
    expect(rows).toEqual(AUTH_SURFACE);
  });

  test("future functions start closed for client roles (default privileges)", async () => {
    const db = await getDb();
    const defs = await db.query<{ acl: string }>(
      `select defaclacl::text as acl
         from pg_default_acl
        where defaclnamespace = 'public'::regnamespace
          and defaclobjtype = 'f'`,
    );
    // 0002 granted execute on every future function to anon+authenticated;
    // 0011 reverses it. An absent row means "no default grants" (the PUBLIC
    // builtin is separate and covered by the pin above).
    for (const r of defs.rows) {
      expect(r.acl).not.toContain("anon=");
      expect(r.acl).not.toContain("authenticated=");
    }
  });

  test("every client-reachable definer function self-authorizes (Gap 0's core)", async () => {
    const db = await getDb();
    const rows = (
      await db.query<{ name: string; args: string; def: string }>(
        `select p.proname as name,
                pg_get_function_identity_arguments(p.oid) as args,
                pg_get_functiondef(p.oid) as def
           ${OUR_FNS}
             and p.prosecdef
             and pg_get_function_result(p.oid) <> 'trigger'
             and (has_function_privilege('anon', p.oid, 'EXECUTE')
                  or has_function_privilege('authenticated', p.oid, 'EXECUTE'))
           order by 1`,
      )
    ).rows;
    // The reachable set must actually be non-trivial, or this assertion is
    // vacuous.
    expect(rows.length).toBeGreaterThanOrEqual(15);
    const PUBLIC_FLOWS = new Set(["submit_community_report", "refresh_public_stats", "track_community_report"]);
    const HELPERS = new Set([
      "mg_aal2_satisfied", // 0116: the second-factor rule; answers only about the caller's own session
      "mg_pre_request", // 0116: PostgREST pre-request hook; refuses an aal1 session of an MFA account, reads nothing else
      "mg_any_profile_role",
      "mg_is_anonymous",
      "mg_is_public_user",
      "mg_is_verified_public_user",
      "mg_can_access_site",
      "mg_can_access_site_row",
      "mg_has_permission",
      "mg_is_admin",
      "mg_is_reviewer",
      "mg_is_staff",
      "mg_operator_name",
      "mg_profile",
      "mg_role",
      "mg_valid_geojson_polygon",
    ]);
    const AUTH_PATTERN =
      /mg_is_admin\(|mg_is_staff\(|mg_is_reviewer\(|mg_has_permission\(|mg_profile\(\)|mg_any_profile_role\(|auth\.uid\(|mg_can_access_site\(/;
    for (const r of rows) {
      const ok =
        PUBLIC_FLOWS.has(r.name) || HELPERS.has(r.name) || AUTH_PATTERN.test(r.def);
      expect(
        ok,
        `client-reachable definer ${r.name}(${r.args}) must carry an internal ` +
          `authorization check or be a reviewed helper/public flow`,
      ).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// SESSION 4 — migration 0013 (offline reliability): two new evidence parents,
// the sha256 integrity column, site-less (community-report) evidence, and the
// widened evidence read/insert/storage policies + RPC scope branches.
// ---------------------------------------------------------------------------
describe("0013 evidence parents & integrity (Session 4)", () => {
  const SQL_0013 = join(
    ROOT,
    "supabase",
    "migrations",
    "0013_offline_reliability.sql",
  );
  const CR = "99999999-0000-4000-8000-000000000010"; // seeded community report

  async function snapshot() {
    const db = await getDb();
    const enumLabels = (
      await db.query<{ l: string }>(
        `select e.enumlabel l from pg_enum e
           join pg_type t on t.oid = e.enumtypid
          where t.typname = 'evidence_parent'
          order by e.enumsortorder`,
      )
    ).rows.map((r) => r.l);
    const cols = (
      await db.query<{ c: string; n: string }>(
        `select column_name c, is_nullable n from information_schema.columns
          where table_schema = 'public' and table_name = 'evidence'
          order by column_name`,
      )
    ).rows;
    const constraint = (
      await db.query<{ d: string }>(
        `select pg_get_constraintdef(oid) d from pg_constraint
          where conname = 'evidence_sha256_fmt'`,
      )
    ).rows[0]?.d;
    const evidencePolicies = (
      await db.query<{ n: string; q: string; w: string }>(
        `select policyname n, coalesce(qual, '') q, coalesce(with_check, '') w
           from pg_policies
          where schemaname = 'public' and tablename = 'evidence'
            and policyname <> 'mg_aal2_required' -- 0116's restrictive second-factor policy is pinned in its own test
          order by policyname`,
      )
    ).rows;
    const storagePolicies = (
      await db.query<{ n: string; q: string; w: string }>(
        `select policyname n, coalesce(qual, '') q, coalesce(with_check, '') w
           from pg_policies
          where schemaname = 'storage' and tablename = 'objects'
            and policyname like 'evidence%'
          order by policyname`,
      )
    ).rows;
    const fns = (
      await db.query<{ n: string; d: string }>(
        `select proname n, pg_get_functiondef(oid) d from pg_proc
          where proname in ('evidence_for_parent', 'evidence_url')
          order by proname`,
      )
    ).rows;
    const privs = (
      await db.query<{ n: string; a: boolean; an: boolean }>(
        `select p.proname n,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') as a,
                has_function_privilege('anon', p.oid, 'EXECUTE') as an
           from pg_proc p
          where p.proname in ('evidence_for_parent', 'evidence_url')
          order by p.proname`,
      )
    ).rows;
    return { enumLabels, cols, constraint, evidencePolicies, storagePolicies, fns, privs };
  }

  test("0013 is idempotent — re-runs change nothing", async () => {
    const db = await getDb();
    const sql = readFileSync(SQL_0013, "utf8");
    // Normalize first: this file's earlier idempotency chains re-apply 0002,
    // which recreates the storage read policy from 0002's (pre-0013) text —
    // a test-order artifact of the re-run chains (the live lineage applies
    // each migration exactly once, in order). One 0013 apply restores the
    // branch; from here on every re-run must be a no-op.
    await db.exec(sql);
    const first = await snapshot();
    await db.exec(sql);
    expect(await snapshot()).toEqual(first);

    const before = first;
    // Exactly the five parents, in definition order (0001's three, then the
    // two appended by 0013 — no label creep, no reordering).
    expect(before.enumLabels).toEqual([
      "inspection",
      "incident",
      "observation",
      "community_report",
      "corrective_action",
    ]);
    // Site-less evidence: site_id nullable, sha256 present + format-pinned.
    expect(before.cols.find((c) => c.c === "site_id")?.n).toBe("YES");
    expect(before.cols.find((c) => c.c === "sha256")?.c).toBe("sha256");
    expect(before.constraint).toContain("~");
    // Policy NAMES pinned elsewhere in this file stay exactly as they were;
    // the 0013 branch lives inside the existing quals (mg_is_staff).
    expect(before.evidencePolicies.map((p) => p.n)).toEqual([
      "evidence insert",
      "evidence read",
    ]);
    // The staff branch lives in qual (SELECT) or with_check (INSERT).
    expect(
      before.evidencePolicies.every((p) =>
        (p.q + p.w).includes("mg_is_staff"),
      ),
    ).toBe(true);
    expect(before.storagePolicies.map((p) => p.n)).toEqual([
      "evidence owner update",
      "evidence read scoped",
      "evidence upload own folder",
    ]);
    expect(
      before.storagePolicies.find((p) => p.n === "evidence read scoped")?.q,
    ).toContain("mg_is_staff");
    // Both recreated functions carry the staff branch AND keep 0011's grant
    // shape: authenticated only — never anon, never PUBLIC.
    expect(before.fns.map((f) => f.d).join("\n")).toContain("mg_is_staff");
    expect(before.privs).toEqual([
      { n: "evidence_for_parent", a: true, an: false },
      { n: "evidence_url", a: true, an: false },
    ]);
  });

  test("site-less evidence: staff-only across RLS, the list RPC, and the stamp guard", async () => {
    const f = await getFixture();
    const EV = "99999999-0000-4000-8000-0000000000fe";
    try {
      // Staff (admin) may insert a site-less community-report attachment;
      // the null-site stamp guard leaves the 'Unknown' defaults intact.
      await withRole(
        "authenticated",
        { sub: f.admin, role: "authenticated" },
        async (run) => {
          const rows = await run(
            `insert into public.evidence
               (id, storage_path, parent_type, parent_id, site_id, kind,
                file_name, mime_type, size_bytes, uploaded_by_id)
             values ('${EV}', 'triage/${EV}__note.jpg', 'community_report',
                     '${CR}', null, 'photo', 'note.jpg', 'image/jpeg', 10,
                     '${f.admin}')
             returning id`,
          );
          expect(rows).toHaveLength(1);
          const stamp = await run(
            `select county, operator_name from public.evidence where id = '${EV}'`,
          );
          expect(stamp[0].county).toBe("Unknown");
          expect(stamp[0].operator_name).toBe("Unknown");
          // The scoped list RPC returns it for staff.
          const list = await run(
            `select id from public.evidence_for_parent('community_report', '${CR}')`,
          );
          expect(list).toHaveLength(1);
        },
      );

      // An operator (not staff) can neither insert nor see site-less rows.
      await withRole(
        "authenticated",
        { sub: f.opA, role: "authenticated" },
        async (run) => {
          await expect(
            run(
              `insert into public.evidence
                 (id, storage_path, parent_type, parent_id, site_id, kind,
                  file_name, mime_type, size_bytes, uploaded_by_id)
               values ('99999999-0000-4000-8000-0000000000fd',
                       'x/99999999-0000-4000-8000-0000000000fd__no.jpg',
                       'community_report', '${CR}', null, 'photo', 'no.jpg',
                       'image/jpeg', 10, '${f.opA}')
               returning id`,
            ),
          ).rejects.toThrow(/row-level security/);
          const list = await run(
            `select id from public.evidence_for_parent('community_report', '${CR}')`,
          );
          expect(list).toHaveLength(0);
          const direct = await run(
            `select id from public.evidence where id = '${EV}'`,
          );
          expect(direct).toHaveLength(0); // RLS hides it from direct reads too
        },
      );
    } finally {
      await withRole("postgres", null, async (run) => {
        await run(`delete from public.audit_log where entity_id like '${EV}%'`);
        await run(`delete from public.evidence where id = '${EV}'`);
      });
    }
  });
});

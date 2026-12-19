// ---------------------------------------------------------------------------
// 0116 — the second factor is enforced by the DATABASE, not only by the screens.
// An account with a VERIFIED authenticator may use the data API only with an aal2 session; everyone else
// (no factor, unverified factor, guest, anon, service role) is untouched. Real Postgres via PGlite.
// ---------------------------------------------------------------------------
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, getFixture, restoreBaselineFunctions, withRole, type Runner } from "./helpers/pglite-db";

let f: Awaited<ReturnType<typeof getFixture>>;
const ROOT = join(import.meta.dir, "..");

beforeAll(async () => {
  f = await getFixture();
});

type Aal = "aal1" | "aal2" | undefined;

/** One request as PostgREST would run it: role + claims set, optional factor seeded first. */
async function asRequest<T>(
  uid: string,
  opts: { factor?: "verified" | "unverified"; aal?: Aal; role?: string },
  fn: (run: Runner) => Promise<T>,
): Promise<T> {
  return withRole("postgres", null, async (run) => {
    if (opts.factor) {
      await run(
        `insert into auth.mfa_factors (user_id, secret, status) values ('${uid}', 'JBSWY3DPEHPK3PXP', '${opts.factor}')`,
      );
    }
    await run("set local role authenticated");
    const claims: Record<string, unknown> = { sub: uid, role: opts.role ?? "authenticated" };
    if (opts.aal) claims.aal = opts.aal;
    await run(`select set_config('request.jwt.claims', '${JSON.stringify(claims)}', true)`);
    return fn(run);
  });
}

const profileCount = async (run: Runner, uid: string) =>
  Number((await run(`select count(*)::int as n from public.profiles where id = '${uid}'`))[0].n);

async function failure(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  return "";
}

describe("mg_aal2_satisfied", () => {
  test("an account without a verified authenticator is never held back (any aal)", async () => {
    await asRequest(f.opA, {}, async (run) => {
      expect((await run("select public.mg_aal2_satisfied() as ok"))[0].ok).toBe(true);
    });
    await asRequest(f.opA, { aal: "aal1" }, async (run) => {
      expect((await run("select public.mg_aal2_satisfied() as ok"))[0].ok).toBe(true);
    });
  });

  test("an UNVERIFIED factor does not turn enforcement on", async () => {
    await asRequest(f.opA, { factor: "unverified", aal: "aal1" }, async (run) => {
      expect((await run("select public.mg_aal2_satisfied() as ok"))[0].ok).toBe(true);
    });
  });

  test("a verified factor: aal1 (password only) is refused, aal2 and a missing aal claim fall as stated", async () => {
    await asRequest(f.opA, { factor: "verified", aal: "aal1" }, async (run) => {
      expect((await run("select public.mg_aal2_satisfied() as ok"))[0].ok).toBe(false);
    });
    // A token with no aal claim is treated as aal1 (GoTrue always sets it; absence must not open the door).
    await asRequest(f.opA, { factor: "verified" }, async (run) => {
      expect((await run("select public.mg_aal2_satisfied() as ok"))[0].ok).toBe(false);
    });
    await asRequest(f.opA, { factor: "verified", aal: "aal2" }, async (run) => {
      expect((await run("select public.mg_aal2_satisfied() as ok"))[0].ok).toBe(true);
    });
  });

  test("anon cannot call the rule directly (it is for signed-in sessions only)", async () => {
    await withRole("anon", null, async (run) => {
      expect(await failure(run("select public.mg_aal2_satisfied()"))).toContain("permission denied");
    });
  });
});

describe("table access (restrictive policy mg_aal2_required)", () => {
  test("without a verified factor the person reads their own profile as before", async () => {
    await asRequest(f.opA, { aal: "aal1" }, async (run) => {
      expect(await profileCount(run, f.opA)).toBe(1);
    });
  });

  test("with a verified factor: aal1 sees nothing and cannot write; aal2 sees and writes as before", async () => {
    await asRequest(f.opA, { factor: "verified", aal: "aal1" }, async (run) => {
      expect(await profileCount(run, f.opA)).toBe(0);
      const upd = await run(`update public.profiles set name = name where id = '${f.opA}' returning 1`);
      expect(upd.length).toBe(0);
    });
    await asRequest(f.opA, { factor: "verified", aal: "aal2" }, async (run) => {
      expect(await profileCount(run, f.opA)).toBe(1);
    });
  });

  test("a signed-in guest (anonymous session, no factor) is unaffected", async () => {
    await asRequest(f.guest, { aal: "aal1" }, async (run) => {
      expect((await run("select public.mg_aal2_satisfied() as ok"))[0].ok).toBe(true);
    });
  });

  test("every public table and storage.objects carry the restrictive policy", async () => {
    const db = await getDb();
    const missing = await db.query<{ relname: string }>(
      `select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relkind in ('r','p') and not c.relispartition
          and not exists (select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
                            and p.policyname = 'mg_aal2_required' and p.permissive = 'RESTRICTIVE')`,
    );
    expect(missing.rows).toEqual([]);
    const storage = await db.query(
      `select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
          and policyname = 'mg_aal2_required' and permissive = 'RESTRICTIVE'`,
    );
    expect(storage.rows.length).toBe(1);
  });
});

describe("mg_pre_request (the gate for RPCs, which bypass row-level security)", () => {
  test("an aal1 session of an MFA account is refused with PT403 / insufficient_aal", async () => {
    const msg = await asRequest(f.opA, { factor: "verified", aal: "aal1" }, (run) => failure(run("select public.mg_pre_request()")));
    expect(msg).toContain("insufficient_aal");
  });

  test("it passes: aal2, no factor, unverified factor, anon, service role", async () => {
    await asRequest(f.opA, { factor: "verified", aal: "aal2" }, (run) => run("select public.mg_pre_request()"));
    await asRequest(f.opA, { aal: "aal1" }, (run) => run("select public.mg_pre_request()"));
    await asRequest(f.opA, { factor: "unverified", aal: "aal1" }, (run) => run("select public.mg_pre_request()"));
    await withRole("anon", null, (run) => run("select public.mg_pre_request()"));
    // service role carries a verified-factor user id in some flows; the role itself is never gated
    await withRole("postgres", { sub: f.opA, role: "service_role", aal: "aal1" }, async (run) => {
      await run(`insert into auth.mfa_factors (user_id, secret, status) values ('${f.opA}', 'x', 'verified')`);
      await run("select public.mg_pre_request()");
    });
  });

  test("a developer without a factor keeps full access; with a factor they need aal2 like anyone", async () => {
    const dev = f.admin; // the fixture administrator stands in for the developer account here
    await asRequest(dev, { aal: "aal1" }, (run) => run("select public.mg_pre_request()"));
    const msg = await asRequest(dev, { factor: "verified", aal: "aal1" }, (run) => failure(run("select public.mg_pre_request()")));
    expect(msg).toContain("insufficient_aal");
    await asRequest(dev, { factor: "verified", aal: "aal2" }, (run) => run("select public.mg_pre_request()"));
  });

  test("a fault inside the check lets the request through (fail open)", async () => {
    await asRequest(f.opA, { aal: "aal1" }, async (run) => {
      // claims that cannot be parsed make auth.jwt() throw inside the hook's check
      await run("select set_config('request.jwt.claims', '{\"role\":\"authenticated\",\"sub\":\"not-a-uuid\"}', true)");
      await run("select public.mg_pre_request()");
    });
  });
});

describe("deployment safety", () => {
  test("the security posture check passes with the new policies and function", async () => {
    const db = await getDb();
    await restoreBaselineFunctions(db);
    await db.exec(readFileSync(join(ROOT, "supabase", "checks", "security_posture.sql"), "utf8"));
  });

  test("posture check fails when a table is missing the policy", async () => {
    const db = await getDb();
    await restoreBaselineFunctions(db);
    await db.exec("begin");
    try {
      await db.exec("drop policy mg_aal2_required on public.profiles");
      const msg = await failure(db.exec(readFileSync(join(ROOT, "supabase", "checks", "security_posture.sql"), "utf8")));
      expect(msg).toContain("no second-factor (aal2) policy on: profiles");
    } finally {
      await db.exec("rollback");
    }
  });

  test("the rollback script removes the policies and is idempotent", async () => {
    const db = await getDb();
    const sql = readFileSync(join(ROOT, "supabase", "maintenance", "disable_aal2_enforcement.sql"), "utf8");
    await db.exec("begin");
    try {
      await db.exec(sql);
      await db.exec(sql);
      const left = await db.query("select 1 from pg_policies where policyname = 'mg_aal2_required'");
      expect(left.rows.length).toBe(0);
    } finally {
      await db.exec("rollback");
    }
  });
});

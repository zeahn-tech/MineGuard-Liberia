// ---------------------------------------------------------------------------
// Migration 0071 — mg_company_benchmark: anonymous national medians for company analytics.
// Every case runs in a rolled-back transaction on the shared PGlite database.
// ---------------------------------------------------------------------------
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, getFixture, withRole, type Runner } from "./helpers/pglite-db";

let f: Awaited<ReturnType<typeof getFixture>>;
const ROOT = join(import.meta.dir, "..");
const ME = "bbbbbbbb-0000-4000-8000-000000000001";
const STRANGER = "bbbbbbbb-0000-4000-8000-000000000002";

beforeAll(async () => {
  f = await getFixture();
  // other suites re-apply older migrations on the shared database; make sure 0071 is in its final state
  const db = await getDb();
  await db.exec(readFileSync(join(ROOT, "supabase", "migrations", "0071_company_benchmark.sql"), "utf8"));
});

const as = (run: Runner, uid: string) =>
  run(`select set_config('request.jwt.claims', '{"sub":"${uid}","role":"authenticated"}', true)`);
async function fails(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return String((e as Error).message);
  }
  return "";
}

/** One approved company with one site per entry of `incidents`; each entry lists the incidents to file at that site. */
let codeSeq = 7000; // site codes must look like MGL-BOMI-0001; start high to stay clear of the fixture sites
type Inc = { type?: string; injured?: number; daysAgo?: number };
async function company(run: Runner, name: string, sites: Inc[][], status = "approved") {
  const org = (await run(`insert into public.organizations (name, status) values ('${name}', '${status}') returning id`))[0].id as string;
  let n = 0;
  for (const incidents of sites) {
    n += 1;
    codeSeq += 1;
    const site = (
      await run(
        `insert into public.sites (code, name, operator_name, county, created_by) values ('MGL-BOMI-${String(codeSeq).padStart(4, "0")}', '${name} site ${n}', '${name}', 'Bomi', '${f.admin}') returning id`,
      )
    )[0].id as string;
    for (const i of incidents) {
      await run(
        `insert into public.incidents (site_id, type, severity, description, occurred_at, reported_by_id, injured)
         values ('${site}', '${i.type ?? "injury"}', 'low', 'test incident', now() - interval '${i.daysAgo ?? 1} days', '${f.admin}', ${i.injured ?? 0})`,
      );
    }
  }
  return org;
}

/** Runs fn as an active member of `memberOf`, with every pre-existing company taken out of the comparison. */
async function world<T>(build: (run: Runner) => Promise<string>, fn: (run: Runner) => Promise<T>) {
  return withRole("postgres", null, async (run) => {
    await run("update public.organizations set status = 'suspended'");
    await run(`insert into auth.users (id, email) values ('${ME}','me@bench.test'), ('${STRANGER}','stranger@bench.test')`);
    const mine = await build(run);
    await run(`insert into public.organization_members (organization_id, user_id, org_role, status) values ('${mine}', '${ME}', 'company_admin', 'active')`);
    await run("set local role authenticated");
    await as(run, ME);
    return fn(run);
  });
}
type Bench = { available: boolean; reason?: string; period_days: number; min_companies?: number; you: Record<string, number | null>; national_median: Record<string, number | null> };
const bench = async (run: Runner, days = 90) => (await run(`select public.mg_company_benchmark(${days}) as b`))[0].b as Bench;

const SIX = async (run: Runner) => {
  // incidents per site 0,1,2,3,4,5 -> median 2.5; near-miss share only for companies that have incidents
  await company(run, "Bench0", [[]]);
  const mine = await company(run, "Bench1", [[{ type: "near_miss" }]]);
  await company(run, "Bench2", [[{ type: "near_miss" }, { injured: 2 }]]);
  await company(run, "Bench3", [[{}, {}, { type: "near_miss" }]]);
  await company(run, "Bench4", [[{}, {}, {}, { type: "near_miss" }]]);
  await company(run, "Bench5", [[{}, {}, {}, {}, { type: "near_miss" }]]);
  return mine;
};

describe("mg_company_benchmark", () => {
  test("six companies: returns the caller's own figures and the national medians", async () => {
    await world(SIX, async (run) => {
      const b = await bench(run);
      expect(b.available).toBe(true);
      expect(b.you).toEqual({ incidents_per_site: 1, injured_per_site: 0, near_miss_share: 100 });
      expect(b.national_median.incidents_per_site).toBe(2.5);
      expect(b.national_median.injured_per_site).toBe(0);
      // shares for the five companies with incidents: 100, 50, 33.3, 25, 20 -> median 33.3
      expect(b.national_median.near_miss_share).toBe(33.3);
    });
  });

  test("returns nothing that could identify a company, a site or a person, and no cohort size", async () => {
    await world(SIX, async (run) => {
      const b = await bench(run);
      expect(Object.keys(b).sort()).toEqual(["available", "min_companies", "national_median", "period_days", "you"]);
      expect(Object.keys(b.you).sort()).toEqual(["incidents_per_site", "injured_per_site", "near_miss_share"]);
      expect(JSON.stringify(b)).not.toMatch(/Bench\d|[0-9a-f]{8}-[0-9a-f]{4}-/i); // no names, no ids
    });
  });

  test("fewer than five companies: nothing is shared", async () => {
    await world(
      async (run) => {
        await company(run, "Solo1", [[{}]]);
        await company(run, "Solo2", [[{}]]);
        await company(run, "Solo3", [[{}]]);
        return company(run, "Solo4", [[{}]]);
      },
      async (run) => {
        expect(await bench(run)).toEqual({ available: false, reason: "cohort_too_small", min_companies: 5, period_days: 90 });
      },
    );
  });

  test("companies that are not approved never count towards the five", async () => {
    await world(
      async (run) => {
        await company(run, "Ok1", [[{}]]);
        await company(run, "Ok2", [[{}]]);
        await company(run, "Ok3", [[{}]]);
        await company(run, "Pend1", [[{}]], "pending_review");
        await company(run, "Susp1", [[{}]], "suspended");
        return company(run, "Ok4", [[{}]]);
      },
      async (run) => {
        expect((await bench(run)).reason).toBe("cohort_too_small");
      },
    );
  });

  test("near-miss median is withheld unless five companies have incidents of their own", async () => {
    await world(
      async (run) => {
        await company(run, "Q1", [[]]);
        await company(run, "Q2", [[]]);
        await company(run, "Q3", [[]]);
        await company(run, "Q4", [[{ type: "near_miss" }]]);
        return company(run, "Q5", [[{}]]);
      },
      async (run) => {
        const b = await bench(run);
        expect(b.available).toBe(true);
        expect(b.national_median.near_miss_share).toBeNull();
        expect(b.you.near_miss_share).toBe(0);
      },
    );
  });

  test("only incidents inside the requested window count, and the window is clamped to 7-730 days", async () => {
    await world(
      async (run) => {
        await company(run, "W1", [[]]);
        await company(run, "W2", [[]]);
        await company(run, "W3", [[]]);
        await company(run, "W4", [[]]);
        return company(run, "W5", [[{ daysAgo: 5 }, { daysAgo: 200 }]]);
      },
      async (run) => {
        expect((await bench(run, 30)).you.incidents_per_site).toBe(1);
        expect((await bench(run, 365)).you.incidents_per_site).toBe(2);
        expect((await bench(run, 1)).period_days).toBe(7);
        expect((await bench(run, 99999)).period_days).toBe(730);
      },
    );
  });

  test("a signed-in user who belongs to no company is refused", async () => {
    await world(SIX, async (run) => {
      await as(run, STRANGER);
      expect(await fails(run("select public.mg_company_benchmark(90)"))).toMatch(/FORBIDDEN/);
    });
  });

  test("anonymous and public callers cannot execute it", async () => {
    await world(SIX, async (run) => {
      await run("set local role anon");
      expect(await fails(run("select public.mg_company_benchmark(90)"))).toMatch(/permission denied/i);
    });
  });

  test("it is read-only: running it leaves every table as it was", async () => {
    await world(SIX, async (run) => {
      const count = async () => JSON.stringify(await run("select (select count(*) from public.incidents) i, (select count(*) from public.sites) s, (select count(*) from public.organizations) o"));
      const before = await count();
      await bench(run);
      expect(await count()).toBe(before);
    });
  });
});

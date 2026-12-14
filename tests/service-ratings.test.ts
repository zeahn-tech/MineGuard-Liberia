// ---------------------------------------------------------------------------
// Migration 0075 — service ratings and "was this helpful?" votes.
// Real Postgres (PGlite) with the production migrations; every session rolls back.
// ---------------------------------------------------------------------------
import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getDb, getFixture, withRole, type Runner } from "./helpers/pglite-db";

const ROOT = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

let f: Awaited<ReturnType<typeof getFixture>>;
beforeAll(async () => {
  f = await getFixture();
  // other files re-apply older migrations on the shared DB: assert the real end state
  const db = await getDb();
  for (const m of ["0048_close_admin_bootstrap.sql", "0049_public_user_identity.sql", "0050_public_reports_feedback.sql", "0075_service_ratings.sql"]) {
    await db.exec(read(`supabase/migrations/${m}`));
  }
}, 120000);

const PUB = "dddd0075-0000-4000-8000-000000000001"; // verified public user
const PUB2 = "dddd0075-0000-4000-8000-000000000002"; // another verified public user
const UNV = "dddd0075-0000-4000-8000-000000000003"; // e-mail not confirmed
const ANON = "dddd0075-0000-4000-8000-000000000004"; // anonymous guest
const RST = "dddd0075-0000-4000-8000-000000000005"; // restricted public account
const MEM = "dddd0075-0000-4000-8000-000000000006"; // active company member

async function denied(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return String((e as Error).message);
  }
  return "";
}
async function world(run: Runner) {
  await run(`insert into auth.users (id, email, email_confirmed_at) values
    ('${PUB}', 'pub@example.org', now()), ('${PUB2}', 'pub2@example.org', now()),
    ('${UNV}', 'unv@example.org', null), ('${ANON}', null, null),
    ('${RST}', 'rst@example.org', now()), ('${MEM}', 'mem@example.org', now())`);
  const org = (await run("select id from public.organizations order by name limit 1"))[0].id;
  await run(`insert into public.organization_members (organization_id, user_id, org_role, status)
             values ('${org}', '${MEM}', 'worker', 'active')`);
  await run(`update public.profiles set restricted_at = now() where id = '${RST}'`);
}
const as = (run: Runner, uid: string, anonymous = false) =>
  run("set local role authenticated").then(() =>
    run(`select set_config('request.jwt.claims', '${JSON.stringify({ sub: uid, role: "authenticated", is_anonymous: anonymous })}', true)`),
  );
const back = (run: Runner) => run("reset role");
const q = (s: string) => s.replace(/'/g, "''");
type Summary = {
  min_group: number;
  kinds: Record<string, { count: number; average: number | null; distribution: Record<string, number> | null; previous_average: number | null; suppressed: boolean }>;
  comments: Array<Record<string, unknown>>;
  helpful: Array<Record<string, unknown>>;
};
const LONG = "The washing plant upstream is discharging brown water into the creek every evening.";

const rate = (run: Runner, kind: string, target: string | null, score: number, comment: string | null = null) =>
  run(`select public.mg_submit_rating('${kind}', ${target ? `'${target}'::uuid` : "null::uuid"}, ${score}, ${comment === null ? "null" : `'${q(comment)}'`}) as r`).then((r) => r[0].r as { id: string; created: boolean });

/** An answered feedback message owned by `uid`. */
async function answeredFeedback(run: Runner, uid: string, n = 1) {
  const id = (
    await run(`insert into public.public_feedback (submitter_id, kind, subject, message, fingerprint, status, response, responded_at)
      values ('${uid}', 'feedback', 'Subject ${n}', 'A perfectly reasonable message ${n}', 'fp-r-${uid}-${n}', 'answered', 'Thank you, we have noted this.', now())
      returning id`)
  )[0].id as string;
  return id;
}
/** A report with the given status, owned by `uid` (or anonymous when null); returns id and code. */
async function report(run: Runner, uid: string | null, status = "verified") {
  if (uid) await as(run, uid);
  const r = (await run(
    uid
      ? `select public.submit_my_community_report('safety_concern', '${q(LONG + " " + Math.random())}', 'Bomi', 'Zorzor', 'Gbarnga') as r`
      : `select public.submit_community_report(null, 'safety_concern', '${q(LONG + " " + Math.random())}', 'Bomi', 'Zorzor', 'Gbarnga') as r`,
  ))[0].r as { id: string; trackingCode: string };
  await back(run);
  if (status !== "submitted") {
    await as(run, f.admin);
    await run(`update public.community_reports set status = 'under_review' where id = '${r.id}'`);
    if (status !== "under_review") await run(`update public.community_reports set status = '${status}' where id = '${r.id}'`);
    await back(run);
  }
  return r;
}

describe("0075: rating the Ministry's answer to feedback", () => {
  test("the verified account that received an answer rates it, and can change the rating (still one row)", async () => {
    await withRole("postgres", null, async (run) => {
      await world(run);
      const fb = await answeredFeedback(run, PUB);
      await as(run, PUB);
      const first = await rate(run, "feedback_response", fb, 4, "Clear and quick.");
      expect(first.created).toBe(true);
      const again = await rate(run, "feedback_response", fb, 2, "Changed my mind.");
      expect(again.created).toBe(false);
      expect(again.id).toBe(first.id);
      const mine = await run("select kind, target_id, score, comment from public.mg_my_ratings()");
      expect(mine).toEqual([{ kind: "feedback_response", target_id: fb, score: 2, comment: "Changed my mind." }]);
      await back(run);
      expect((await run("select count(*)::int as n from public.service_ratings"))[0].n).toBe(1);
    });
  });

  test("only the owner, only once answered, only a real item", async () => {
    await withRole("postgres", null, async (run) => {
      await world(run);
      const fb = await answeredFeedback(run, PUB);
      const open = (
        await run(`insert into public.public_feedback (submitter_id, kind, subject, message, fingerprint)
          values ('${PUB}', 'feedback', 'Not answered', 'No answer has been written yet here', 'fp-open') returning id`)
      )[0].id as string;
      await as(run, PUB2);
      expect(await denied(rate(run, "feedback_response", fb, 5))).toContain("NOT_FOUND");
      await back(run);
      await as(run, PUB);
      expect(await denied(rate(run, "feedback_response", open, 5))).toContain("NOT_FOUND");
      expect(await denied(rate(run, "feedback_response", "00000000-0000-4000-8000-0000000000aa", 5))).toContain("NOT_FOUND");
      expect(await denied(rate(run, "feedback_response", null, 5))).toContain("INVALID_INPUT");
    });
  });

  test("unverified, guest, staff, company member and restricted accounts cannot rate a response", async () => {
    await withRole("postgres", null, async (run) => {
      await world(run);
      const fb = await answeredFeedback(run, PUB);
      for (const [uid, anon] of [[UNV, false], [ANON, true], [f.admin, false], [MEM, false], [RST, false]] as const) {
        await back(run);
        await as(run, uid, anon);
        expect(await denied(rate(run, "feedback_response", fb, 3)), uid).toMatch(/FORBIDDEN/);
      }
      await back(run);
      expect((await run("select count(*)::int as n from public.service_ratings"))[0].n).toBe(0);
    });
    await withRole("anon", null, async (run) => {
      expect(await denied(rate(run, "feedback_response", "00000000-0000-4000-8000-0000000000aa", 3))).toMatch(/permission denied/i);
    });
  });
});

describe("0075: rating how a report was handled", () => {
  test("the owner rates a finished report, not one still in triage", async () => {
    await withRole("postgres", null, async (run) => {
      await world(run);
      const done = await report(run, PUB, "dismissed");
      const pending = await report(run, PUB, "under_review");
      await as(run, PUB);
      expect((await rate(run, "report_outcome", done.id, 3)).created).toBe(true);
      expect(await denied(rate(run, "report_outcome", pending.id, 3))).toContain("NOT_FOUND");
      await back(run);
      await as(run, PUB2);
      expect(await denied(rate(run, "report_outcome", done.id, 1))).toContain("NOT_FOUND");
    });
  });

  test("an anonymous reporter rates with the tracking code: once per report, ownerless reports only, finished only", async () => {
    await withRole("postgres", null, async (run) => {
      await world(run);
      const anon = await report(run, null, "verified");
      const stillOpen = await report(run, null, "under_review");
      const owned = await report(run, PUB, "verified");
      await run("set local role anon");
      const rateCode = (code: string, score: number, c = "null") => run(`select public.rate_report_by_code('${code}', ${score}, ${c}) as r`);
      await rateCode(` ${anon.trackingCode.toLowerCase()} `, 5, "'Fast'");
      await rateCode(anon.trackingCode, 4); // changes the same row
      expect(await denied(rateCode(stillOpen.trackingCode, 5))).toContain("NOT_AVAILABLE");
      expect(await denied(rateCode(owned.trackingCode, 5))).toContain("NOT_AVAILABLE");
      expect(await denied(rateCode("CR-0000-0000-0000-0000-0000", 5))).toContain("NOT_AVAILABLE");
      expect(await denied(rateCode("x", 5))).toContain("NOT_AVAILABLE");
      expect(await denied(rateCode(anon.trackingCode, 6))).toContain("INVALID_INPUT");
      await back(run);
      const rows = await run(`select rater_id, kind, score from public.service_ratings`);
      expect(rows).toEqual([{ rater_id: null, kind: "report_outcome", score: 4 }]);
    });
  });
});

describe("0075: rating the platform", () => {
  test("every signed-in, non-anonymous, active account can rate the platform once (public, company, staff)", async () => {
    await withRole("postgres", null, async (run) => {
      await world(run);
      for (const uid of [PUB, UNV, MEM, f.admin, f.county]) {
        await back(run);
        await as(run, uid);
        expect((await rate(run, "app", null, 5, "Works well")).created, uid).toBe(true);
        expect((await rate(run, "app", null, 4)).created, uid).toBe(false);
      }
      await back(run);
      expect((await run("select count(*)::int as n from public.service_ratings where kind = 'app'"))[0].n).toBe(5);
    });
  });

  test("not for guests, restricted accounts or the anon role; no target allowed", async () => {
    await withRole("postgres", null, async (run) => {
      await world(run);
      await as(run, ANON, true);
      expect(await denied(rate(run, "app", null, 5))).toContain("FORBIDDEN");
      await back(run);
      await as(run, RST);
      expect(await denied(rate(run, "app", null, 5))).toContain("FORBIDDEN");
      await back(run);
      await as(run, PUB);
      expect(await denied(rate(run, "app", "00000000-0000-4000-8000-0000000000aa", 5))).toContain("INVALID_INPUT");
    });
    await withRole("anon", null, async (run) => {
      expect(await denied(rate(run, "app", null, 5))).toMatch(/permission denied/i);
    });
  });
});

describe("0075: input rules, limits and closed tables", () => {
  test("score, comment and link rules", async () => {
    await withRole("postgres", null, async (run) => {
      await world(run);
      await as(run, PUB);
      expect(await denied(rate(run, "app", null, 0))).toMatch(/1 to 5/);
      expect(await denied(rate(run, "app", null, 6))).toMatch(/1 to 5/);
      expect(await denied(rate(run, "app", null, 3, "x".repeat(501)))).toMatch(/500/);
      expect(await denied(rate(run, "app", null, 3, "see https://a.example https://b.example https://c.example"))).toMatch(/links/);
      expect(await denied(rate(run, "company", null, 3))).toMatch(/unknown/);
      await rate(run, "app", null, 3, "   "); // blank comment is stored as no comment
      expect((await run("select comment from public.mg_my_ratings()"))[0].comment).toBeNull();
    });
  });

  test("per-person hourly limit", async () => {
    await withRole("postgres", null, async (run) => {
      await world(run);
      await as(run, PUB);
      for (let i = 0; i < 20; i++) await rate(run, "app", null, (i % 5) + 1);
      expect(await denied(rate(run, "app", null, 3))).toContain("RATE_LIMITED");
    });
  });

  test("the tables are closed: no persona reads or writes them directly", async () => {
    await withRole("postgres", null, async (run) => {
      await world(run);
      await as(run, PUB);
      await rate(run, "app", null, 5);
      for (const t of ["service_ratings", "content_helpful_daily"]) {
        expect(await denied(run(`select count(*) from public.${t}`)), t).toMatch(/permission denied/i);
        expect(await denied(run(`delete from public.${t}`)), t).toMatch(/permission denied/i);
      }
      expect(await denied(run("insert into public.service_ratings (rater_id, kind, score) values (auth.uid(), 'app', 5)"))).toMatch(/permission denied/i);
    });
  });

  test("a rating write is stamped with the session as actor and adds nothing to the audit trail (so deletion is unaffected)", async () => {
    await withRole("postgres", null, async (run) => {
      await world(run);
      await as(run, PUB);
      await rate(run, "app", null, 5);
      await rate(run, "app", null, 4);
      await back(run);
      const row = (await run("select updated_by, row_version from public.service_ratings"))[0];
      expect(row).toEqual({ updated_by: PUB, row_version: 2 });
      expect((await run("select count(*)::int as n from public.audit_log where entity_type = 'service_ratings'"))[0].n).toBe(0);
    });
  });

  test("deleting the account removes its ratings and nothing blocks the deletion routine", async () => {
    await withRole("postgres", null, async (run) => {
      await world(run);
      await as(run, PUB2);
      await rate(run, "app", null, 4);
      await back(run);
      await run(`delete from auth.users where id = '${PUB2}'`);
      expect((await run("select count(*)::int as n from public.service_ratings"))[0].n).toBe(0);
    });
  });
});

describe("0075: was this helpful?", () => {
  test("anonymous visitors vote on allow-listed pages; counters only, nothing personal stored", async () => {
    await withRole("postgres", null, async (run) => {
      await run("set local role anon");
      await run("select public.record_page_helpful('help', true)");
      await run("select public.record_page_helpful('help', false)");
      await run("select public.record_page_helpful('Safety', true)");
      expect(await denied(run("select public.record_page_helpful('admin', true)"))).toContain("INVALID_INPUT");
      expect(await denied(run("select public.record_page_helpful('help', null)"))).toContain("INVALID_INPUT");
      await run("reset role");
      expect(await run("select page, helpful, not_helpful from public.content_helpful_daily order by page")).toEqual([
        { page: "help", helpful: 1, not_helpful: 1 },
        { page: "safety", helpful: 1, not_helpful: 0 },
      ]);
      const cols = (await run("select column_name from information_schema.columns where table_name = 'content_helpful_daily' order by 1")).map((c) => c.column_name);
      expect(cols).toEqual(["day", "helpful", "not_helpful", "page"]);
    });
  });
});

describe("0075: the Ministry summary", () => {
  const seed = async (run: Runner, n: number, base = 4) => {
    // n distinct signed-in accounts each rate the platform (inserted directly: the suite is about the summary)
    for (let i = 0; i < n; i++) {
      const uid = `dddd0075-1111-4000-8000-${String(i).padStart(12, "0")}`;
      await run(`insert into auth.users (id, email, email_confirmed_at) values ('${uid}', 's${i}@example.org', now())`);
      await run(`insert into public.service_ratings (rater_id, kind, score, comment) values ('${uid}', 'app', ${((base + i) % 5) + 1}, ${i < 3 ? `'comment ${i}'` : "null"})`);
    }
  };

  test("reviewers only", async () => {
    await withRole("postgres", null, async (run) => {
      await world(run);
      for (const uid of [PUB, MEM, ANON, f.opA, f.county]) {
        await back(run);
        await as(run, uid, uid === ANON);
        expect(await denied(run("select public.mg_ratings_summary(90)")), uid).toContain("FORBIDDEN");
      }
      await back(run);
      await as(run, f.admin);
      const s = (await run("select public.mg_ratings_summary(90) as s"))[0].s as Summary;
      expect(s.min_group).toBe(5);
      expect(Object.keys(s.kinds).sort()).toEqual(["app", "feedback_response", "report_outcome"]);
    });
  });

  test("a group of fewer than 5 shows its count only: no average, distribution or comments", async () => {
    await withRole("postgres", null, async (run) => {
      await world(run);
      await seed(run, 4);
      await as(run, f.admin);
      const s = (await run("select public.mg_ratings_summary(90) as s"))[0].s as Summary;
      expect(s.kinds.app).toEqual({ count: 4, average: null, distribution: null, previous_average: null, suppressed: true });
      expect(s.comments).toEqual([]);
    });
  });

  test("5 or more: average, distribution, recent comments without any identity", async () => {
    await withRole("postgres", null, async (run) => {
      await world(run);
      await seed(run, 5);
      await run("insert into public.content_helpful_daily (page, helpful, not_helpful) values ('help', 7, 2)");
      await as(run, f.admin);
      const s = (await run("select public.mg_ratings_summary(90) as s"))[0].s as Summary;
      expect(s.kinds.app.count).toBe(5);
      expect(s.kinds.app.suppressed).toBe(false);
      expect(Object.keys(s.kinds.app.distribution).sort()).toEqual(["1", "2", "3", "4", "5"]);
      expect(Object.values(s.kinds.app.distribution as Record<string, number>).reduce((a, b) => a + b, 0)).toBe(5);
      expect(s.kinds.app.average).toBeGreaterThanOrEqual(1);
      expect(s.comments.length).toBe(3);
      for (const c of s.comments) expect(Object.keys(c).sort()).toEqual(["at", "comment", "kind", "score"]);
      expect(s.helpful).toEqual([{ page: "help", helpful: 7, not_helpful: 2 }]);
    });
  });
});

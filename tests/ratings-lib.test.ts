// Pure helpers behind the ratings screens (src/lib/ratings.ts).
import { describe, expect, test } from "bun:test";
import {
  COMMENT_MAX,
  changeSincePrevious,
  commentProblem,
  findMyRating,
  hasVotedToday,
  helpfulShare,
  isFeedbackRatable,
  isReportRatable,
  mapMyRatings,
  mapRatingsSummary,
  markVotedToday,
  scoreProblem,
  serverSentence,
  type KeyValueStore,
  type RatingGroup,
} from "../src/lib/ratings";

describe("what can be rated, and when", () => {
  test("a report is ratable only after triage ended; feedback only once answered", () => {
    for (const s of ["verified", "dismissed", "referred"]) expect(isReportRatable(s)).toBe(true);
    for (const s of ["submitted", "under_review", ""]) expect(isReportRatable(s)).toBe(false);
    expect(isFeedbackRatable("answered", "Thanks, noted.")).toBe(true);
    expect(isFeedbackRatable("closed", "Thanks, noted.")).toBe(true);
    expect(isFeedbackRatable("closed", undefined)).toBe(false);
    expect(isFeedbackRatable("closed", "   ")).toBe(false);
    expect(isFeedbackRatable("in_review", "Draft")).toBe(false);
  });
});

describe("input rules mirror the database", () => {
  test("score", () => {
    expect(scoreProblem(0)).toBeDefined();
    expect(scoreProblem(6)).toBeDefined();
    expect(scoreProblem(2.5)).toBeDefined();
    expect(scoreProblem(null)).toBeDefined();
    for (const n of [1, 2, 3, 4, 5]) expect(scoreProblem(n)).toBeUndefined();
  });
  test("comment length and links", () => {
    expect(commentProblem("")).toBeUndefined();
    expect(commentProblem("x".repeat(COMMENT_MAX))).toBeUndefined();
    expect(commentProblem("x".repeat(COMMENT_MAX + 1))).toMatch(/500/);
    expect(commentProblem("https://a.example and http://b.example")).toBeUndefined();
    expect(commentProblem("https://a.example http://b.example https://c.example")).toMatch(/two web links/);
  });
});

describe("own ratings", () => {
  const mine = mapMyRatings([
    { kind: "app", target_id: null, score: 4, comment: null, updated_at: "2026-12-01T10:00:00Z" },
    { kind: "feedback_response", target_id: "f1", score: 2, comment: "Slow", updated_at: "2026-12-02T10:00:00Z" },
    { kind: "mystery", target_id: null, score: 5, comment: null, updated_at: "2026-12-02T10:00:00Z" },
  ]);
  test("unknown kinds are dropped and fields are mapped", () => {
    expect(mine.length).toBe(2);
    expect(mine[1]).toMatchObject({ kind: "feedback_response", targetId: "f1", score: 2, comment: "Slow" });
    expect(mine[0].comment).toBeUndefined();
  });
  test("findMyRating matches the target; the platform rating has none", () => {
    expect(findMyRating(mine, "app")?.score).toBe(4);
    expect(findMyRating(mine, "feedback_response", "f1")?.score).toBe(2);
    expect(findMyRating(mine, "feedback_response", "f2")).toBeUndefined();
    expect(findMyRating(undefined, "app")).toBeUndefined();
  });
});

describe("Ministry summary mapping", () => {
  const raw = {
    period_days: 90,
    min_group: 5,
    kinds: {
      app: { count: 6, average: 3.83, distribution: { "1": 0, "2": 1, "3": 2, "4": 2, "5": 1 }, previous_average: 3.5, suppressed: false },
      feedback_response: { count: 2, average: null, distribution: null, previous_average: null, suppressed: true },
    },
    comments: [
      { kind: "app", score: 5, comment: "Older", at: "2026-11-01T00:00:00Z" },
      { kind: "app", score: 2, comment: "Newer", at: "2026-12-01T00:00:00Z" },
      { kind: "other", score: 2, comment: "ignored", at: "2026-12-01T00:00:00Z" },
    ],
    helpful: [
      { page: "help", helpful: 3, not_helpful: 1 },
      { page: "admin", helpful: 9, not_helpful: 9 },
    ],
  };
  const s = mapRatingsSummary(raw);
  test("every kind is present in a fixed order, missing kinds are suppressed zero-groups", () => {
    expect(s.groups.map((g) => g.kind)).toEqual(["feedback_response", "report_outcome", "app"]);
    expect(s.groups[1]).toMatchObject({ count: 0, average: null, suppressed: true });
    expect(s.groups[0]).toMatchObject({ count: 2, average: null, distribution: null, suppressed: true });
    expect(s.groups[2]).toMatchObject({ count: 6, average: 3.83, suppressed: false, previousAverage: 3.5 });
  });
  test("comments are newest first and unknown kinds / pages are dropped", () => {
    expect(s.comments.map((c) => c.comment)).toEqual(["Newer", "Older"]);
    expect(s.helpful).toEqual([{ page: "help", helpful: 3, notHelpful: 1 }]);
  });
  test("garbage in gives a safe empty summary", () => {
    const e = mapRatingsSummary(null);
    expect(e.groups.every((g) => g.suppressed && g.count === 0)).toBe(true);
    expect(e.comments).toEqual([]);
    expect(e.minGroup).toBe(5);
  });
  test("change since the previous period", () => {
    const g = (a: number | null, p: number | null): RatingGroup => ({ kind: "app", count: 9, average: a, distribution: null, previousAverage: p, suppressed: false });
    expect(changeSincePrevious(g(4.2, 3.8))).toBe("Up 0.4 since the previous period");
    expect(changeSincePrevious(g(3.1, 3.3))).toBe("Down 0.2 since the previous period");
    expect(changeSincePrevious(g(3.5, 3.5))).toBe("No change since the previous period");
    expect(changeSincePrevious(g(3.5, null))).toBeUndefined();
    expect(changeSincePrevious(g(null, 3.5))).toBeUndefined();
  });
  test("helpful share", () => {
    expect(helpfulShare({ page: "help", helpful: 3, notHelpful: 1 })).toBe(75);
    expect(helpfulShare({ page: "help", helpful: 0, notHelpful: 0 })).toBeNull();
  });
});

describe("one helpful vote per page per day", () => {
  const mem = (): KeyValueStore & { m: Map<string, string> } => {
    const m = new Map<string, string>();
    return { m, getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v) };
  };
  const day1 = Date.parse("2026-12-06T08:00:00Z");
  const day2 = Date.parse("2026-12-07T08:00:00Z");
  test("voting marks today for that page only; tomorrow it resets", () => {
    const s = mem();
    expect(hasVotedToday("help", s, day1)).toBe(false);
    markVotedToday("help", s, day1);
    expect(hasVotedToday("help", s, day1)).toBe(true);
    expect(hasVotedToday("safety", s, day1)).toBe(false);
    expect(hasVotedToday("help", s, day2)).toBe(false);
  });
  test("unavailable or throwing storage never breaks the page", () => {
    const broken: KeyValueStore = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(hasVotedToday("help", broken)).toBe(false);
    expect(() => markVotedToday("help", broken)).not.toThrow();
    expect(hasVotedToday("help", null)).toBe(false);
    expect(() => markVotedToday("help", null)).not.toThrow();
  });
});

describe("server wording", () => {
  test("the machine prefix is removed; other errors use the fallback", () => {
    expect(serverSentence(new Error("RATE_LIMITED: try again later"), "x")).toBe("try again later");
    expect(serverSentence(new Error("NOT_AVAILABLE: this report cannot be rated here."), "x")).toBe("this report cannot be rated here.");
    expect(serverSentence(new Error("Failed to fetch"), "fallback")).toBe("fallback");
    expect(serverSentence("nope", "fallback")).toBe("fallback");
  });
});

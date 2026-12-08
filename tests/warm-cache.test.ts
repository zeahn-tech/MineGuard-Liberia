// warm-cache: a page's first fetch can be started when its tab is touched and handed over once.
import { beforeEach, describe, expect, mock, test } from "bun:test";

mock.module("../src/lib/supabase", () => ({ onAuthStateChangedSupabase: undefined }));

const { warmLoad, takeOrLoad, resetWarmCache } = await import("../src/lib/warm-cache");

beforeEach(() => resetWarmCache());

describe("warm-cache", () => {
  test("a fresh warmed load is handed to the page once, then a later visit loads again", async () => {
    let calls = 0;
    const load = async () => ++calls;
    await warmLoad("k", load);
    expect(await takeOrLoad("k", load)).toBe(1); // handed over, not fetched twice
    expect(calls).toBe(1);
    expect(await takeOrLoad("k", load)).toBe(2); // a later visit always fetches current data
  });

  test("two touches in a row start one request", async () => {
    let calls = 0;
    const load = async () => ++calls;
    await Promise.all([warmLoad("k", load), warmLoad("k", load)]);
    expect(calls).toBe(1);
  });

  test("a failed warm-up is never served: the page loads normally", async () => {
    let calls = 0;
    await warmLoad("k", async () => { calls++; throw new Error("offline"); });
    expect(await takeOrLoad("k", async () => ++calls)).toBe(2);
  });

  test("a warmed load that fails is the page's own error when it takes it before it settles", async () => {
    const p = warmLoad("k", () => Promise.reject(new Error("boom")));
    await expect(takeOrLoad("k", async () => 1)).rejects.toThrow("boom");
    await p;
  });

  test("reset forgets everything (another person signing in)", async () => {
    let calls = 0;
    const load = async () => ++calls;
    await warmLoad("k", load);
    resetWarmCache();
    expect(await takeOrLoad("k", load)).toBe(2);
  });
});

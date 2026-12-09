// Short-lived link helpers shared by the reporter-evidence cards: same behaviour as the evidence cards already have.
import { describe, expect, test } from "bun:test";
import { MAX_MINTS, URL_TTL_MS, friendlyReason, limited, withTimeout } from "../src/lib/signed-link";

describe("signed link helpers", () => {
  test("a link is reused for a little less than the 120 s it lives on the server", () => {
    expect(URL_TTL_MS).toBeLessThan(120_000);
    expect(URL_TTL_MS).toBeGreaterThan(60_000);
  });
  test("withTimeout gives up, and passes real results and errors through", async () => {
    await expect(withTimeout(new Promise(() => {}), 20)).rejects.toThrow("TIMEOUT");
    expect(await withTimeout(Promise.resolve(7), 50)).toBe(7);
    await expect(withTimeout(Promise.reject(new Error("boom")), 50)).rejects.toThrow("boom");
  });
  test("at most 3 link requests run at once, and every one still finishes", async () => {
    let running = 0;
    let peak = 0;
    const work = () =>
      limited(async () => {
        running++;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 10));
        running--;
        return 1;
      });
    const out = await Promise.all(Array.from({ length: 9 }, work));
    expect(out.reduce((a, b) => a + b, 0)).toBe(9);
    expect(peak).toBeLessThanOrEqual(MAX_MINTS);
  });
  test("reasons are in plain language", () => {
    expect(friendlyReason(new Error("TIMEOUT"))).toContain("did not respond");
    expect(friendlyReason(new Error("NOT_FOUND"))).toContain("not found");
    expect(friendlyReason(new Error("ACCESS CHECK: FORBIDDEN: Ministry staff only"))).toContain("staff");
    expect(friendlyReason(new Error("UNAUTHENTICATED: x"))).toContain("signed out");
  });
});

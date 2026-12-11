// Push lifecycle: sign-out keeps a personal device reachable (signed out) and revokes a shared one; account switching never silently re-uses a subscription.
import { describe, expect, test } from "bun:test";
import { mayReuseSubscription, pushSignOutCleanup, PUSH_OWNER_KEY, recordPushOwner, type PushLifecycleDeps } from "../src/lib/push-lifecycle";

type Served = "kept" | "revoked" | "none";
function fake(owner: string | null, hasSub = true, served: Served | "offline" | "hang" = "revoked") {
  const store = new Map<string, string>();
  if (owner) store.set(PUSH_OWNER_KEY, owner);
  const log = { calls: [] as Array<{ endpoint: string; reason: string }>, unsubscribed: 0 };
  const deps: PushLifecycleDeps = {
    getSubscription: async () => (hasSub ? { endpoint: "https://fcm.googleapis.com/fcm/send/x", unsubscribe: async () => { log.unsubscribed++; return true; } } : null),
    signOutOnServer: async (endpoint, reason) => {
      log.calls.push({ endpoint, reason });
      if (served === "offline") throw new Error("offline");
      if (served === "hang") return new Promise<Served>(() => {});
      return served;
    },
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) },
  };
  return { deps, store, log };
}

describe("sign-out", () => {
  test("deliberate sign-out on a SHARED device (server revoked it): the browser subscription is removed and the owner forgotten", async () => {
    const t = fake("user-a", true, "revoked");
    expect(await pushSignOutCleanup({ reason: "deliberate" }, t.deps)).toBe("removed");
    expect(t.log.calls).toEqual([{ endpoint: "https://fcm.googleapis.com/fcm/send/x", reason: "deliberate" }]);
    expect(t.log.unsubscribed).toBe(1);
    expect(t.store.has(PUSH_OWNER_KEY)).toBe(false);
  });
  test("deliberate sign-out on a PERSONAL device (server kept it): the subscription and owner stay, so alerts keep arriving", async () => {
    const t = fake("user-a", true, "kept");
    expect(await pushSignOutCleanup({ reason: "deliberate" }, t.deps)).toBe("kept");
    expect(t.log.unsubscribed).toBe(0);
    expect(t.store.get(PUSH_OWNER_KEY)).toBe("user-a");
  });
  test("an idle timeout always keeps the browser subscription and owner, whatever the server answers", async () => {
    for (const served of ["kept", "revoked", "none", "offline", "hang"] as const) {
      const t = fake("user-a", true, served);
      expect(await pushSignOutCleanup({ reason: "idle", budgetMs: 20 }, t.deps)).toBe("kept");
      expect(t.log.calls[0].reason).toBe("idle");
      expect(t.log.unsubscribed).toBe(0);
      expect(t.store.get(PUSH_OWNER_KEY)).toBe("user-a");
    }
  });
  test("deliberate sign-out with the server unreachable falls back to the safe default: remove the subscription (never throws)", async () => {
    const t = fake("user-a", true, "offline");
    expect(await pushSignOutCleanup({ reason: "deliberate" }, t.deps)).toBe("removed");
    expect(t.log.unsubscribed).toBe(1);
    expect(t.store.has(PUSH_OWNER_KEY)).toBe(false);
  });
  test("a server that never answers does not hold up sign-out beyond the time budget", async () => {
    const t = fake("user-a", true, "hang");
    const started = Date.now();
    expect(await pushSignOutCleanup({ reason: "deliberate", budgetMs: 30 }, t.deps)).toBe("removed");
    expect(Date.now() - started).toBeLessThan(1000);
    expect(t.log.unsubscribed).toBe(1);
  });
  test("a server with no live row for this device (none) on a deliberate sign-out still cleans the browser", async () => {
    const t = fake("user-a", true, "none");
    expect(await pushSignOutCleanup({ reason: "deliberate" }, t.deps)).toBe("removed");
    expect(t.log.unsubscribed).toBe(1);
  });
  test("no subscription: nothing to do; a deliberate sign-out still forgets the owner", async () => {
    const t = fake("user-a", false);
    expect(await pushSignOutCleanup({ reason: "deliberate" }, t.deps)).toBe("none");
    expect(t.log.calls.length).toBe(0);
    expect(t.store.has(PUSH_OWNER_KEY)).toBe(false);
    const idle = fake("user-a", false);
    await pushSignOutCleanup({ reason: "idle" }, idle.deps);
    expect(idle.store.get(PUSH_OWNER_KEY)).toBe("user-a");
  });
});

describe("account switching", () => {
  test("the same account may re-register its own subscription", async () => {
    expect(await mayReuseSubscription("user-a", fake("user-a").deps)).toBe(true);
  });
  test("a different account never re-uses it: the subscription is dropped and the owner forgotten", async () => {
    const t = fake("user-a");
    expect(await mayReuseSubscription("user-b", t.deps)).toBe(false);
    expect(t.log.unsubscribed).toBe(1);
    expect(t.store.has(PUSH_OWNER_KEY)).toBe(false);
  });
  test("a subscription from before this safeguard (no marker) is adopted by the signed-in account", async () => {
    const t = fake(null);
    expect(await mayReuseSubscription("user-a", t.deps)).toBe(true);
    expect(t.store.get(PUSH_OWNER_KEY)).toBe("user-a");
  });
  test("no subscription means nothing to reuse; recordPushOwner tolerates missing storage", async () => {
    expect(await mayReuseSubscription("user-a", fake("user-a", false).deps)).toBe(false);
    expect(() => recordPushOwner("u", null)).not.toThrow();
  });
});

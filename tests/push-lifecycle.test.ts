// Shared-device push lifecycle: sign-out revokes, account switching never silently re-uses a subscription.
import { describe, expect, test } from "bun:test";
import { mayReuseSubscription, pushSignOutCleanup, PUSH_OWNER_KEY, recordPushOwner, type PushLifecycleDeps } from "../src/lib/push-lifecycle";

function fake(owner: string | null, hasSub = true, revokeFails = false) {
  const store = new Map<string, string>();
  if (owner) store.set(PUSH_OWNER_KEY, owner);
  const log = { revoked: [] as string[], unsubscribed: 0 };
  const deps: PushLifecycleDeps = {
    getSubscription: async () => (hasSub ? { endpoint: "https://fcm.googleapis.com/fcm/send/x", unsubscribe: async () => { log.unsubscribed++; return true; } } : null),
    revokeOnServer: async (e) => { if (revokeFails) throw new Error("offline"); log.revoked.push(e); },
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) },
  };
  return { deps, store, log };
}

describe("sign-out", () => {
  test("a deliberate sign-out revokes on the server, removes the browser subscription and forgets the owner", async () => {
    const t = fake("user-a");
    await pushSignOutCleanup({ keepBrowserSubscription: false }, t.deps);
    expect(t.log.revoked).toEqual(["https://fcm.googleapis.com/fcm/send/x"]);
    expect(t.log.unsubscribed).toBe(1);
    expect(t.store.has(PUSH_OWNER_KEY)).toBe(false);
  });
  test("an idle timeout revokes on the server but keeps the browser subscription and owner", async () => {
    const t = fake("user-a");
    await pushSignOutCleanup({ keepBrowserSubscription: true }, t.deps);
    expect(t.log.revoked.length).toBe(1);
    expect(t.log.unsubscribed).toBe(0);
    expect(t.store.get(PUSH_OWNER_KEY)).toBe("user-a");
  });
  test("never throws and still cleans the device when the network is down", async () => {
    const t = fake("user-a", true, true);
    await pushSignOutCleanup({ keepBrowserSubscription: false }, t.deps);
    expect(t.log.unsubscribed).toBe(1);
    expect(t.store.has(PUSH_OWNER_KEY)).toBe(false);
  });
  test("no subscription: nothing to revoke", async () => {
    const t = fake("user-a", false);
    await pushSignOutCleanup({ keepBrowserSubscription: false }, t.deps);
    expect(t.log.revoked.length).toBe(0);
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

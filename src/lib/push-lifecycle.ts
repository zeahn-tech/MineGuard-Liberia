// ---------------------------------------------------------------------------
// Push subscription lifecycle on a shared device (general push, Phase 1).
//
// A browser push subscription belongs to the DEVICE, but the server row belongs to ONE account. Two rules keep a
// signed-out device from receiving the previous person's notifications:
//   1. Sign-out revokes this device's server row while the session is still valid. A deliberate sign-out also removes
//      the browser subscription; an idle timeout keeps it (the same person normally returns) but still revokes the row.
//   2. The browser remembers which account registered the subscription. A DIFFERENT account never silently re-uses it:
//      the subscription is dropped and the new account must turn notifications on itself.
// The marker holds only an opaque user id (no name, no endpoint) and is not a credential.
// ---------------------------------------------------------------------------
export const PUSH_OWNER_KEY = "mg-push-owner";

export interface PushLifecycleDeps {
  getSubscription(): Promise<{ endpoint: string; unsubscribe(): Promise<boolean> } | null>;
  revokeOnServer(endpoint: string): Promise<void>;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
}

function realDeps(revokeOnServer: (endpoint: string) => Promise<void>): PushLifecycleDeps {
  return {
    getSubscription: async () => {
      if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
      const reg = await navigator.serviceWorker.getRegistration();
      return (await reg?.pushManager.getSubscription()) ?? null;
    },
    revokeOnServer,
    storage: typeof localStorage === "undefined" ? null : localStorage,
  };
}

export function recordPushOwner(userId: string, storage: PushLifecycleDeps["storage"] = typeof localStorage === "undefined" ? null : localStorage): void {
  try { storage?.setItem(PUSH_OWNER_KEY, userId); } catch { /* storage unavailable: ownership is then re-checked server-side only */ }
}

/**
 * Call BEFORE the auth session is ended (the revoke RPC needs it). Never throws: sign-out must not be blocked.
 * keepBrowserSubscription = true for an idle timeout.
 */
export async function pushSignOutCleanup(opts: { keepBrowserSubscription: boolean }, deps?: PushLifecycleDeps): Promise<void> {
  try {
    const d = deps ?? realDeps(async (endpoint) => {
      const { supabase } = await import("./supabase");
      await supabase.rpc("mg_unregister_push_subscription", { p_endpoint: endpoint });
    });
    const sub = await d.getSubscription();
    if (!sub) { if (!opts.keepBrowserSubscription) d.storage?.removeItem(PUSH_OWNER_KEY); return; }
    // bounded: a slow or offline network must never hold up sign-out
    await Promise.race([d.revokeOnServer(sub.endpoint).catch(() => {}), new Promise<void>((r) => setTimeout(r, 3000))]);
    if (!opts.keepBrowserSubscription) {
      await sub.unsubscribe().catch(() => false);
      d.storage?.removeItem(PUSH_OWNER_KEY);
    }
  } catch { /* best effort */ }
}

/**
 * Decide whether the browser's existing subscription may be (re-)registered for `userId`.
 * - same account that registered it: yes
 * - no marker (subscribed before this safeguard existed): adopt the signed-in account, so current users keep emergency alerts
 * - a different account: drop the browser subscription and refuse; the new account must opt in explicitly
 */
export async function mayReuseSubscription(userId: string, deps?: PushLifecycleDeps): Promise<boolean> {
  try {
    const d = deps ?? realDeps(async () => {});
    const sub = await d.getSubscription();
    if (!sub) return false;
    const owner = d.storage?.getItem(PUSH_OWNER_KEY) ?? null;
    if (owner == null) { recordPushOwner(userId, d.storage); return true; }
    if (owner === userId) return true;
    await sub.unsubscribe().catch(() => false);
    d.storage?.removeItem(PUSH_OWNER_KEY);
    return false;
  } catch { return false; }
}

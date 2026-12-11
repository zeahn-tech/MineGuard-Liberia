// ---------------------------------------------------------------------------
// Push subscription lifecycle on a shared device.
//
// A browser push subscription belongs to the DEVICE, but the server row belongs to ONE account. Signing out must neither leave
// the previous person's notifications on a shared phone NOR silently cut a field worker off from emergency alerts:
//   1. Idle timeout: the device stays registered (the same person normally returns). The server marks it "signed out", and from
//      then on it receives only content-free messages (emergency alerts without a title, general notices as before).
//   2. Deliberate sign-out: the server decides from the person's own choice for THIS device (migration 0090):
//        personal device -> kept, signed out (same content-free rule); shared device -> revoked, and the browser subscription
//        is removed, exactly as before.
//      If the server cannot be reached in time, the safe default applies: the browser subscription is removed.
//   3. The browser remembers which account registered the subscription. A DIFFERENT account never silently re-uses it:
//      the subscription is dropped and the new account must turn notifications on itself.
// The marker holds only an opaque user id (no name, no endpoint) and is not a credential.
// ---------------------------------------------------------------------------
export const PUSH_OWNER_KEY = "mg-push-owner";

export type PushSignOutReason = "idle" | "deliberate";
/** what the server did with this device: keep it (signed out), revoke it, or it had no live row */
export type PushServerSignOut = "kept" | "revoked" | "none";
/** what the app did with the browser subscription */
export type PushSignOutOutcome = "kept" | "removed" | "none";

export interface PushLifecycleDeps {
  getSubscription(): Promise<{ endpoint: string; unsubscribe(): Promise<boolean> } | null>;
  signOutOnServer(endpoint: string, reason: PushSignOutReason): Promise<PushServerSignOut>;
  storage: Pick<Storage, "getItem" | "setItem" | "removeItem"> | null;
}

function realDeps(signOutOnServer: PushLifecycleDeps["signOutOnServer"]): PushLifecycleDeps {
  return {
    getSubscription: async () => {
      if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
      const reg = await navigator.serviceWorker.getRegistration();
      return (await reg?.pushManager.getSubscription()) ?? null;
    },
    signOutOnServer,
    storage: typeof localStorage === "undefined" ? null : localStorage,
  };
}

export function recordPushOwner(userId: string, storage: PushLifecycleDeps["storage"] = typeof localStorage === "undefined" ? null : localStorage): void {
  try { storage?.setItem(PUSH_OWNER_KEY, userId); } catch { /* storage unavailable: ownership is then re-checked server-side only */ }
}

const SIGN_OUT_BUDGET_MS = 3000;

/**
 * Call BEFORE the auth session is ended (the RPC needs it). Never throws: sign-out must not be blocked.
 * Returns whether the browser subscription was kept (device stays reachable, signed out) or removed.
 */
export async function pushSignOutCleanup(opts: { reason: PushSignOutReason; budgetMs?: number }, deps?: PushLifecycleDeps): Promise<PushSignOutOutcome> {
  try {
    const d = deps ?? realDeps(async (endpoint, reason) => {
      const { supabase } = await import("./supabase");
      const { data, error } = await supabase.rpc("mg_push_sign_out", { p_endpoint: endpoint, p_reason: reason });
      if (error) throw error;
      return data === "kept" || data === "revoked" ? data : "none";
    });
    const sub = await d.getSubscription();
    if (!sub) { if (opts.reason === "deliberate") d.storage?.removeItem(PUSH_OWNER_KEY); return "none"; }
    // bounded: a slow or offline network must never hold up sign-out
    let timer: ReturnType<typeof setTimeout> | undefined;
    const served = await Promise.race([
      d.signOutOnServer(sub.endpoint, opts.reason).catch((): "unknown" => "unknown"),
      new Promise<"unknown">((r) => { timer = setTimeout(() => r("unknown"), opts.budgetMs ?? SIGN_OUT_BUDGET_MS); }),
    ]);
    if (timer) clearTimeout(timer);
    // idle: always keep the browser subscription (nothing to decide). deliberate: keep only when the server kept the device.
    if (opts.reason === "idle" || served === "kept") return "kept";
    await sub.unsubscribe().catch(() => false);
    d.storage?.removeItem(PUSH_OWNER_KEY);
    return "removed";
  } catch { return "none"; }
}

/**
 * Decide whether the browser's existing subscription may be (re-)registered for `userId`.
 * - same account that registered it: yes
 * - no marker (subscribed before this safeguard existed): adopt the signed-in account, so current users keep emergency alerts
 * - a different account: drop the browser subscription and refuse; the new account must opt in explicitly
 */
export async function mayReuseSubscription(userId: string, deps?: PushLifecycleDeps): Promise<boolean> {
  try {
    const d = deps ?? realDeps(async () => "none");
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

// ---------------------------------------------------------------------------
// After-sign-in offer: "turn on notifications for this account".
// The browser may already allow notifications for this site (a previous account, or this one before a sign-out removed the
// subscription) while THIS account has none. We offer a one-tap turn-on. Rules: never when the person deliberately turned push
// off, never when the browser blocks it, never more than once a week after "Not now", and the tap — not the offer — is what
// calls enablePush. Stored per account (opaque user id), in this browser only.
// ---------------------------------------------------------------------------
export const PUSH_PROMPT_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;
/** stored instead of a time when the person turned push off on purpose: never offer again until they turn it on themselves */
export const PUSH_PROMPT_OPTED_OUT = "optout";
const snoozeKey = (userId: string) => `mg-push-prompt:${userId}`;
type Store = PushLifecycleDeps["storage"];
const defaultStore = (): Store => (typeof localStorage === "undefined" ? null : localStorage);

export function readPushPromptSnooze(userId: string, storage: Store = defaultStore()): number | "optout" | null {
  try {
    const v = storage?.getItem(snoozeKey(userId));
    if (v == null) return null;
    if (v === PUSH_PROMPT_OPTED_OUT) return PUSH_PROMPT_OPTED_OUT;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  } catch { return null; }
}
export function snoozePushPrompt(userId: string, now: number, storage: Store = defaultStore()): void {
  try { storage?.setItem(snoozeKey(userId), String(now + PUSH_PROMPT_SNOOZE_MS)); } catch { /* offer may show again: harmless */ }
}
export function optOutOfPushPrompt(userId: string, storage: Store = defaultStore()): void {
  try { storage?.setItem(snoozeKey(userId), PUSH_PROMPT_OPTED_OUT); } catch { /* ignore */ }
}
export function clearPushPromptSnooze(userId: string, storage: Store = defaultStore()): void {
  try { storage?.removeItem(snoozeKey(userId)); } catch { /* ignore */ }
}

/** Offer only when the browser allows notifications, this account has no subscription on this device, and the person has not said no. */
export function shouldOfferPush(i: {
  state: "unsupported" | "not_configured" | "insecure" | "denied" | "off" | "on" | null;
  permission: NotificationPermission | "unsupported";
  snooze: number | "optout" | null;
  now: number;
}): boolean {
  if (i.state !== "off" || i.permission !== "granted") return false;
  if (i.snooze === PUSH_PROMPT_OPTED_OUT) return false;
  if (typeof i.snooze === "number" && i.snooze > i.now) return false;
  return true;
}

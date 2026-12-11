// ---------------------------------------------------------------------------
// App-icon badge (Badging API) — the number on the home-screen icon of the installed app.
//
// Source of truth while the app is open and signed in: the bell's unread count (server-derived, per account). While the app is
// closed the service worker (public/sw.js) adds one per push and persists the running count in the tiny Cache entry below, so
// the page and the worker always continue from the same number. The count says HOW MANY things are waiting, never WHAT: it is
// safe on a signed-out device, and it is cleared when the person signs out.
//
// Everything here is best-effort: an unsupported browser, a missing permission (iOS requires notifications to be allowed) or a
// storage error is swallowed. A badge must never break the app.
// ---------------------------------------------------------------------------

/** Cache holding the running count. Deliberately not prefixed "mineguard-": the worker's shell upgrade must never wipe it. */
export const BADGE_CACHE = "mgbadge-v1";
export const BADGE_PATH = "./__mg_badge__";
export const BADGE_MAX = 99;

export function normalizeBadgeCount(n: unknown): number {
  const x = typeof n === "number" ? n : Number(n);
  if (!Number.isFinite(x) || x <= 0) return 0;
  return Math.min(Math.floor(x), BADGE_MAX);
}

export interface BadgeNav {
  setAppBadge?(contents?: number): Promise<void>;
  clearAppBadge?(): Promise<void>;
}
export interface BadgeStore { set(n: number): Promise<void> }
export interface BadgeDeps { nav: BadgeNav | null; store: BadgeStore | null }

function realDeps(): BadgeDeps {
  const nav = typeof navigator === "undefined" ? null : (navigator as unknown as BadgeNav);
  const store: BadgeStore | null = typeof caches === "undefined" || typeof document === "undefined" ? null : {
    set: async (n) => {
      const cache = await caches.open(BADGE_CACHE);
      await cache.put(new Request(new URL(BADGE_PATH, document.baseURI).href), new Response(String(n)));
    },
  };
  return { nav, store };
}

export function badgeSupported(nav: BadgeNav | null = realDeps().nav): boolean {
  return !!nav && typeof nav.setAppBadge === "function";
}

/** Shows `count` on the app icon (0 clears it) and records it for the service worker. Never throws; returns the number applied. */
export async function setAppBadgeCount(count: unknown, deps: BadgeDeps = realDeps()): Promise<number> {
  const n = normalizeBadgeCount(count);
  try { await deps.store?.set(n); } catch { /* the worker then starts from its own last value */ }
  try {
    if (n === 0) await (deps.nav?.clearAppBadge ? deps.nav.clearAppBadge() : deps.nav?.setAppBadge?.(0));
    else await deps.nav?.setAppBadge?.(n);
  } catch { /* unsupported, or notifications are not allowed on this device */ }
  return n;
}

export const clearAppBadge = (deps?: BadgeDeps) => setAppBadgeCount(0, deps);

/** True only at the moment someone goes from signed in to signed out. Opening the app already signed out must not clear it. */
export function shouldClearOnAuthChange(prev: boolean | null, isLoading: boolean, isAuthenticated: boolean): boolean {
  return !isLoading && prev === true && !isAuthenticated;
}

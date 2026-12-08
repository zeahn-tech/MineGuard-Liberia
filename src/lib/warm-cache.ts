import * as authStore from "@/lib/supabase";

// ---------------------------------------------------------------------------
// ONE-SHOT WARM LOADS for pages whose data is not in the shared query cache.
//
// route-preload starts a page's first fetch the moment a tab is touched (warmLoad). When the page mounts
// it asks for the same data with takeOrLoad: if the warmed request is still fresh it is handed over
// (and forgotten, so a later visit or a refresh always fetches current data); otherwise the page just
// loads normally. A failure is never cached.
// ---------------------------------------------------------------------------

const FRESH_MS = 10_000;
const warmed = new Map<string, { at: number; promise: Promise<unknown> }>();

/** Start a load early. Never rejects to the caller; the page sees the real outcome through takeOrLoad. */
export function warmLoad(key: string, load: () => Promise<unknown>): Promise<void> {
  const hit = warmed.get(key);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.promise.then(() => undefined, () => undefined);
  const promise = load();
  warmed.set(key, { at: Date.now(), promise });
  promise.catch(() => {
    if (warmed.get(key)?.promise === promise) warmed.delete(key);
  });
  return promise.then(() => undefined, () => undefined);
}

/** The page's first load: use the warmed request if there is a fresh one (once), else load now. */
export function takeOrLoad<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = warmed.get(key);
  warmed.delete(key);
  if (hit && Date.now() - hit.at < FRESH_MS) return hit.promise as Promise<T>;
  return load();
}

export function resetWarmCache(): void {
  warmed.clear();
}

// A different person signing in or out must never be handed the previous person's data.
authStore.onAuthStateChangedSupabase?.(() => resetWarmCache());

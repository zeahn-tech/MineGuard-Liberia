import { jsaSites, listJsas, type Jsa, type JsaSite } from "@/lib/jsa";
import * as authStore from "@/lib/supabase";

// The Job Safety Analysis screen needs its list and the user's sites. Both are fetched here, shared:
// route-preload starts the fetch the moment a tab is touched, and the page then finds the answer
// already on its way (or finished), instead of starting the requests only after it has mounted.

export interface JsaOverview { list: Jsa[]; sites: JsaSite[]; sitesFailed: boolean }

const FRESH_MS = 20_000;
let cached: { at: number; promise: Promise<JsaOverview> } | null = null;

export function loadJsaOverview(force = false): Promise<JsaOverview> {
  if (!force && cached && Date.now() - cached.at < FRESH_MS) return cached.promise;
  const promise = (async (): Promise<JsaOverview> => {
    let sitesFailed = false;
    const [list, sites] = await Promise.all([
      listJsas(),
      jsaSites().catch(() => {
        sitesFailed = true;
        return [] as JsaSite[];
      }),
    ]);
    return { list, sites, sitesFailed };
  })();
  cached = { at: Date.now(), promise };
  // A failed load must not be served again from the cache.
  promise.catch(() => {
    if (cached?.promise === promise) cached = null;
  });
  return promise;
}

/** Forget the shared result (sign-out, or after a change the next load must see). */
export function resetJsaOverview(): void {
  cached = null;
}

// A different person signing in (or out) must never be shown the previous person's list.
authStore.onAuthStateChangedSupabase?.(() => resetJsaOverview());

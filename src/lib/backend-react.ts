// ---------------------------------------------------------------------------
// CONVEX-COMPATIBLE REACT HOOKS OVER SUPABASE
//
// useQuery(fn, args) — subscribes to live data, returns undefined while
// loading (identical semantics to convex/react's useQuery). `fn` is a
// function taking the args object and returning a QueryHandle.
// useMutation(fn) — returns a callable wrapping the async backend function.
//
// PERFORMANCE MODEL (this is what makes tab switches instant):
//  1. Subscriptions are SHARED per (query function, args). Twenty components
//     reading the same query = one network loop, not twenty.
//  2. Cache entries outlive unmount (KEEPALIVE_MS). Navigating to another tab
//     and back replays the last value SYNCHRONOUSLY, then refreshes in the
//     background — no loading flash, no re-download.
//  3. Auth state is a module-level store (src/lib/supabase.ts); sign-in/out
//     bumps a single epoch that auth-bound subscriptions re-derive from.
//     Non-auth-bound subscriptions (public stats, tracking) survive epochs.
//  4. useSyncExternalStore drives re-renders straight from the cache — no
//     per-component state copies, no extra render passes.
// ---------------------------------------------------------------------------

import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  authUserId,
  authIsAnonymous,
  isAuthReady,
  onAuthStateChangedSupabase,
  onProfileVersionChanged,
} from "./supabase";
import type { QueryHandle } from "./backend";
import { useLatest } from "./use-latest";

type Listener = () => void;

// Query handles may declare themselves auth-bound: their result depends on
// who is signed in, so an auth change must re-derive them.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyHandle = QueryHandle<any> & { authBound?: boolean };

interface CacheEntry {
  value: unknown | undefined; // undefined = not yet loaded
  hasValue: boolean;
  listeners: Set<Listener>;
  handle: AnyHandle | null;
  unsubHandle: (() => void) | null;
  epoch: number; // auth epoch this subscription was established under
  identity: number; // who-is-signed-in generation the cached value belongs to
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type QueryFn = (args?: any) => AnyHandle;

const CACHE = new Map<string, CacheEntry>();

/** How long an unused cache entry stays subscribed after its last consumer
 *  goes away. Long enough that tab A → B → A never refetches; short enough
 *  that sign-out doesn't linger another user's data for long. */
const KEEPALIVE_MS = 90_000;

function getEntry(key: string): CacheEntry {
  let e = CACHE.get(key);
  if (!e) {
    e = {
      value: undefined,
      hasValue: false,
      listeners: new Set(),
      handle: null,
      unsubHandle: null,
      epoch: -1,
      identity: -1,
    };
    CACHE.set(key, e);
  }
  return e;
}

function notify(e: CacheEntry) {
  for (const l of e.listeners) l();
}

/** Establish or refresh the underlying live subscription for a cache entry.
 *  Skipped entirely when a valid subscription already exists. */
function ensureSubscribed(
  key: string,
  fn: QueryFn,
  args: unknown,
  epoch: number,
) {
  const e = getEntry(key);
  if (e.unsubHandle) {
    const authBound = e.handle?.authBound === true;
    // Non-auth-bound subscriptions (public stats doc) stay valid forever.
    // Auth-bound ones stay valid only within the epoch they were built in.
    if (!authBound || e.epoch === epoch) return;
    e.unsubHandle();
    e.unsubHandle = null;
    if (e.identity !== identityEpoch) {
      // A DIFFERENT person (or a sign-out) is now behind this query: never show the previous person's
      // data, go back to loading.
      e.value = undefined;
      e.hasValue = false;
    }
    // Otherwise the same person's profile or role was refreshed. Keep what is on screen and re-derive
    // underneath it: the fresh value replaces it when it arrives. Dropping it here put every page and the
    // signed-in gate back into "loading", which replaced the whole app with a spinner after a profile,
    // photo or role save.
  }
  // Resubscribing after keepalive teardown within the same epoch: keep the
  // cached value so consumers replay it instantly; the fetcher will deliver
  // a fresh copy momentarily.
  e.epoch = epoch;
  e.identity = identityEpoch;
  e.handle = fn(args);
  e.unsubHandle = e.handle.subscribe((v) => {
    if (!e.hasValue && v === undefined) return; // remain "loading"
    e.value = v;
    e.hasValue = true;
    notify(e);
  });
}

function releaseSubscription(key: string) {
  const e = CACHE.get(key);
  if (!e) return;
  if (e.listeners.size > 0) return; // another consumer took over
  const scheduleTeardown = () => {
    window.setTimeout(() => {
      const cur = CACHE.get(key);
      if (!cur || cur.listeners.size > 0) return;
      const idleFor = Date.now() - lastActiveAt(key);
      if (idleFor < KEEPALIVE_MS) {
        // Activity happened after this timer was scheduled — re-arm.
        scheduleTeardown();
        return;
      }
      cur.unsubHandle?.();
      cur.unsubHandle = null;
      cur.handle = null;
      // NOTE: cached value is intentionally kept so a remount replays it.
    }, KEEPALIVE_MS);
  };
  scheduleTeardown();
}

// Last-active bookkeeping for keepalive decisions.
const LAST_ACTIVE = new Map<string, number>();
function touch(key: string) {
  LAST_ACTIVE.set(key, Date.now());
}
function lastActiveAt(key: string): number {
  return LAST_ACTIVE.get(key) ?? 0;
}

// ---------------------------------------------------------------------------
// AUTH STATE — module-level, shared, no per-component subscriptions.
// Backed by the Supabase auth store in ./supabase.ts.
// ---------------------------------------------------------------------------

let authEpoch = 0; // bumped on any change that must re-derive auth-bound queries
let identityEpoch = 0; // bumped only when the signed-in PERSON changes (sign-in, sign-out, switch)
let authReadySeen = false;
const epochListeners = new Set<Listener>();

// Tell mounted queries the epoch moved. Without this nothing woke them: the epoch counter changed silently
// and each query only noticed at its NEXT unrelated render (for example the next tab tap), which is when the
// old code dropped its data and flashed the app to "loading" at a random-looking moment.
function announceEpoch() {
  for (const l of [...epochListeners]) l();
}

onAuthStateChangedSupabase((uid) => {
  authReadySeen = isAuthReady();
  // Any identity change (including signed-out → anonymous guest) invalidates
  // auth-bound subscriptions; emits only fire on the supabase store's own
  // change events, so identical states don't loop.
  authEpoch++;
  identityEpoch++;
  announceEpoch();
  void uid;
});

// Profile writes (completeProfile, role assignment) change what auth-bound
// queries are allowed to see; fold those into the same epoch so scope/role
// changes re-derive without a sign-out/in cycle. The person is the same, so
// this does NOT bump identityEpoch: cached values stay visible while they refresh.
onProfileVersionChanged(() => {
  authEpoch++;
  announceEpoch();
});

function useAuthEpoch(): number {
  return useSyncExternalStore(
    (cb) => {
      epochListeners.add(cb);
      return () => epochListeners.delete(cb);
    },
    () => authEpoch,
    () => 0,
  );
}

// ---------------------------------------------------------------------------
// useQuery
// ---------------------------------------------------------------------------

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function useQuery<T = any, A = never>(
  // Keep T and A in the parameter types so both are inferred from the query
  // factory at every call site (e.g. api.stats.commandCenter →
  // CommandCenterStats; api.evidence.forParent → its { parentType, … } args).
  fn: (args: A) => QueryHandle<T>,
  args?: A | "skip",
): T | undefined {
  const epoch = useAuthEpoch();
  // Convex "skip" sentinel: keep the query undefined without subscribing.
  const skipped = args === "skip";
  // Args are often inline object literals; key on their JSON so identical
  // values don't resubscribe every render.
  const argsKey = skipped || args === undefined ? "" : JSON.stringify(args);
  const key = skipped ? null : `${fnCacheId(fn)}|${argsKey}`;

  // Stable per call-site identity even though `fn` may be re-created.
  const fnRef = useRef(fn);
  const argsRef = useRef(args);
  // Refs are written after commit (never during render); this effect is
  // declared before the subscribing effect below, so that one always reads
  // the current fn/args.
  useEffect(() => {
    fnRef.current = fn;
    argsRef.current = args;
  });

  const subscribe = useCallback(
    (cb: Listener) => {
      if (!key) return () => {};
      const e = getEntry(key);
      e.listeners.add(cb);
      touch(key);
      return () => {
        e.listeners.delete(cb);
        touch(key);
        releaseSubscription(key);
      };
    },
    [key],
  );

  const snapshot = useCallback(() => {
    if (!key) return undefined;
    const e = getEntry(key);
    // A value cached for a DIFFERENT signed-in person is never handed out, even for the one render before
    // the subscription effect has cleared it.
    return e.hasValue && (e.handle?.authBound !== true || e.identity === identityEpoch) ? e.value : undefined;
  }, [key]);

  const value = useSyncExternalStore(subscribe, snapshot, snapshot);

  // Establish/refresh the underlying subscription after render (mount, args
  // change, or auth-epoch change). Effects, not render, own network work.
  useEffect(() => {
    if (!key || skipped) return;
    // QueryHandle<T> is assignable to AnyHandle (authBound is optional).
    ensureSubscribed(
      key,
      fnRef.current as unknown as QueryFn,
      argsRef.current,
      epoch,
    );
  }, [key, epoch, skipped]);

  if (skipped) return undefined;
  return value as T | undefined;
}

/**
 * Start a query BEFORE any page asks for it (hover/focus on a nav link, idle time after sign-in), so the first
 * visit to a page finds its data already cached instead of an empty page waiting on the network.
 *
 * Same cache entry and subscription as useQuery, so the page that mounts later simply replays the value. The
 * normal keep-alive applies: if nobody mounts it, the subscription is released after KEEPALIVE_MS (the value stays).
 *
 * Returns a promise that resolves once the value is cached (or after 15 s, or immediately when nobody is signed
 * in). It never rejects and never throws: a warm-up must not surface; the page's own useQuery fetches normally.
 */
export function prefetchQuery<T, A = never>(fn: (args: A) => QueryHandle<T>, args?: A): Promise<void> {
  try {
    if (authUserId() === null) return Promise.resolve();
    const key = `${fnCacheId(fn)}|${args === undefined ? "" : JSON.stringify(args)}`;
    touch(key);
    ensureSubscribed(key, fn as unknown as QueryFn, args, authEpoch);
    const e = getEntry(key);
    if (e.hasValue) {
      releaseSubscription(key);
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        e.listeners.delete(onChange);
        window.clearTimeout(timer);
        touch(key);
        releaseSubscription(key); // arms the keep-alive teardown now that our listener is gone
        resolve();
      };
      const onChange = () => {
        if (e.hasValue) finish();
      };
      const timer = window.setTimeout(finish, 15_000);
      e.listeners.add(onChange);
    });
  } catch {
    return Promise.resolve();
  }
}

/** Identity for the query fn so call sites don't need to memoize it. */
const FN_IDS = new WeakMap<object, string>();
let FN_SEQ = 0;
function fnCacheId(fn: object): string {
  let id = FN_IDS.get(fn);
  if (!id) {
    id = `q${FN_SEQ++}`;
    FN_IDS.set(fn, id);
  }
  return id;
}

// ---------------------------------------------------------------------------
// useKeysetPage — the list pages' incremental window (SEC-4 v2).
//
// supplies rows ONE keyset page at a time (an async fetch-then-append loop
// driven by the page's own next-cursor). Reactive inputs (page size bump,
// resetKey change, auth epoch) restart the accumulation from the first
// page, so a sign-in/out or filter change can never mix rows from two page
// streams. Rows arrive newest-first (the SQL pages are (sort_at, id) DESC)
// and are appended in stream order — the page's contract.
// ---------------------------------------------------------------------------

export interface KeysetFeed<T> {
  rows: T[];
  hasMore: boolean;
  loading: boolean;
  loadMore: () => void;
}

type KeysetCursorArg = { at: number; id: string } | null;

interface KeysetPageResult<T> {
  rows: T[];
  nextCursor: { at: number; id: string } | null;
  source: string;
}

/** The accumulation for ONE stream (auth epoch + resetKey). `key` ties the
 *  rows to the stream that produced them, so a stale stream is never shown. */
interface KeysetAccumulation<T> {
  key: string;
  rows: T[];
  cursor: KeysetCursorArg;
  loadedPages: number;
  done: boolean;
}

const emptyAccumulation = <T,>(key: string): KeysetAccumulation<T> => ({
  key,
  rows: [],
  cursor: null,
  loadedPages: 0,
  done: false,
});

export function useKeysetPage<T>(
  fetch: (before: KeysetCursorArg) => Promise<KeysetPageResult<T>>,
  pageKeys: number,
  resetKey: string = "",
): KeysetFeed<T> {
  const epoch = useAuthEpoch();
  const streamKey = `${epoch}:${resetKey}`;
  const fetchRef = useLatest(fetch);

  // Pages the caller has asked for = the requested floor (pageKeys, the
  // "does the table have anything" probe is 1) plus every loadMore() since
  // this stream began. Both counters belong to a stream: a new stream starts
  // over, derived during render (no state-sync effect, no flash of old rows).
  const [more, setMore] = useState<{ key: string; n: number }>({ key: streamKey, n: 0 });
  const wanted = Math.max(1, pageKeys) + (more.key === streamKey ? more.n : 0);

  const [acc, setAcc] = useState<KeysetAccumulation<T>>(() => emptyAccumulation(streamKey));
  const current = acc.key === streamKey ? acc : emptyAccumulation<T>(streamKey);

  const { done, loadedPages, cursor } = current;
  const needsPage = !done && loadedPages < wanted;

  // Pull ONE page when more are wanted. Each arrival changes loadedPages,
  // which re-runs the effect for the next page — so fetches are serialized
  // by construction, and a stream change or unmount cancels the in-flight
  // request (its late result is discarded, never mixed into another stream).
  useEffect(() => {
    if (!needsPage) return;
    let cancelled = false;
    void (async () => {
      try {
        const res = await fetchRef.current(cursor);
        if (cancelled) return;
        setAcc((prev) => {
          const base = prev.key === streamKey ? prev : emptyAccumulation<T>(streamKey);
          return {
            key: streamKey,
            rows: [...base.rows, ...res.rows],
            cursor: res.nextCursor,
            loadedPages: base.loadedPages + 1,
            done: res.nextCursor === null,
          };
        });
      } catch (e) {
        console.error("[keysetpage] fetch failed:", e);
        if (cancelled) return;
        setAcc((prev) => ({
          ...(prev.key === streamKey ? prev : emptyAccumulation<T>(streamKey)),
          done: true,
        }));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [needsPage, cursor, streamKey, fetchRef]);

  const loadMore = useCallback(() => {
    setMore((m) => ({ key: streamKey, n: (m.key === streamKey ? m.n : 0) + 1 }));
  }, [streamKey]);

  return {
    rows: current.rows,
    hasMore: !current.done && current.cursor !== null,
    loading: needsPage,
    loadMore,
  };
}

// ---------------------------------------------------------------------------
// useMutation — thin stable wrapper around the async backend function.
// ---------------------------------------------------------------------------

export function useMutation(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  fn: (...args: any[]) => Promise<any>,
): // eslint-disable-next-line @typescript-eslint/no-explicit-any
(...args: any[]) => Promise<any> {
  const fnRef = useLatest(fn);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (...args: any[]) => fnRef.current(...args);
}

export function useIsAuthenticated(): {
  isLoading: boolean;
  isAuthenticated: boolean;
  /** Signed in only as an anonymous guest (see authIsAnonymous). */
  isGuest: boolean;
} {
  useAuthEpoch();
  return {
    isLoading: !authReadySeen,
    isAuthenticated: authUserId() !== null,
    isGuest: authUserId() !== null && authIsAnonymous(),
  };
}

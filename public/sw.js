/* ---------------------------------------------------------------------------
 * MINEGUARD LIBERIA — SERVICE WORKER
 *
 * Strategy: network-first for navigations, cache fallback so the app shell
 * still loads with no connectivity (fits the offline-first field operations
 * model — drafts live in localStorage and sync on reconnect).
 *
 * Caching is restricted to IMMUTABLE build output (hashed /assets/* bundles,
 * icons, manifest). Dev/preview module requests (/src/*, /@vite/*,
 * /@react-refresh, /node_modules/*) are never cached — a cache-first worker
 * serving those is exactly what produces a stale/broken preview.
 * Version bump busts the cache on deploy.
 * ------------------------------------------------------------------------- */

const VERSION = "v1.5.0";
const CACHE_BASE = `mineguard-shell-${VERSION}`;

// ---- Map tiles (GIS-5) — keep in sync with src/lib/map-tiles.ts (pinned by
// tests/gis.test.ts). Provider policy: ONLY tiles the map requested while
// online, ONLY inside Liberia + zoom window, bounded cache, NO prefetch.
// The cache name deliberately does not start with "mineguard-" so the shell
// upgrade in `activate` never wipes the tiles a field team already saw.
const TILE_CACHE = "mgtiles-v1";
const TILE_CACHE_MAX_ENTRIES = 1500;
const TILE_MIN_ZOOM = 5;
const TILE_MAX_ZOOM = 14;
const TILE_BBOX = { minLng: -11.6, maxLng: -7.3, minLat: 4.3, maxLat: 8.6 };
const TILE_HOST = /(^|\.)tile\.openstreetmap\.org$/;

function lngToTileX(lng, z) {
  return Math.floor(((lng + 180) / 360) * Math.pow(2, z));
}
function latToTileY(lat, z) {
  const r = (lat * Math.PI) / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * Math.pow(2, z));
}
function tileInRegion(z, x, y) {
  if (!Number.isInteger(z) || z < TILE_MIN_ZOOM || z > TILE_MAX_ZOOM) return false;
  return (
    x >= lngToTileX(TILE_BBOX.minLng, z) &&
    x <= lngToTileX(TILE_BBOX.maxLng, z) &&
    y >= latToTileY(TILE_BBOX.maxLat, z) &&
    y <= latToTileY(TILE_BBOX.minLat, z)
  );
}
function parseTile(pathname) {
  const m = /\/(\d{1,2})\/(\d+)\/(\d+)\.(?:png|jpg|jpeg|webp|pbf)$/.exec(pathname);
  return m ? { z: Number(m[1]), x: Number(m[2]), y: Number(m[3]) } : null;
}
function isTileRequest(req, url) {
  // Only requests the map's own <img> tiles made (never a script/fetch of
  // ours), for the public OSM host or our own origin (an offline bundle
  // behind VITE_TILE_URL). Other third-party hosts are left to the browser.
  if (req.destination !== "image" || !parseTile(url.pathname)) return false;
  return TILE_HOST.test(url.hostname) || url.origin === self.location.origin;
}
async function trimTiles(cache) {
  const keys = await cache.keys(); // insertion order → oldest first
  for (let i = 0; i < keys.length - TILE_CACHE_MAX_ENTRIES; i++) await cache.delete(keys[i]);
}
/** Network-first (provider headers/policy always apply online); the cache is
 *  only the offline fallback. Never fetches anything the map did not ask for.
 *  Only readable (res.ok) responses are stored: the map requests tiles in CORS
 *  mode, and an opaque response (status 0) is never cached — it cannot be
 *  validated and carries a large storage-quota padding. */
async function tileResponse(req, url) {
  const t = parseTile(url.pathname);
  const cache = await caches.open(TILE_CACHE);
  try {
    const res = await fetch(req);
    if (res.ok && t && tileInRegion(t.z, t.x, t.y)) {
      await cache.put(req, res.clone());
      trimTiles(cache).catch(() => {});
    }
    return res;
  } catch (e) {
    const hit = await cache.match(req);
    if (hit) return hit;
    throw e;
  }
}

const PRECACHE = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./icons/pwa-192.v2.png",
  "./icons/pwa-512.v2.png",
  "./icons/pwa-maskable-192.v2.png",
  "./icons/pwa-maskable-512.v2.png",
  "./icons/apple-touch-icon.v2.png",
  "./icons/favicon-32.v2.png",
  "./icons/badge-96.v2.png",
];

// Every hashed file of the production build (route chunks, CSS, fonts, images).
// The Vite plugin `mg-sw-precache` (vite.config.ts) replaces the marker comment
// below with the real list in dist/sw.js and stamps BUILD_STAMP so each deploy
// gets its own cache. In dev the marker stays a comment, so the list is empty.
// Without this, a page chunk was only cached once the user had OPENED that page
// online, so navigating to any page not yet visited failed offline.
const BUILD_ASSETS = [/*__MG_BUILD_ASSETS__*/];
const BUILD_STAMP = "__MG_BUILD_STAMP__";
const CACHE = BUILD_STAMP.startsWith("__") ? CACHE_BASE : `${CACHE_BASE}-${BUILD_STAMP}`;

/** Immutable build output — safe to serve cache-first forever. */
function isCacheableAsset(pathname) {
  if (pathname.includes("/assets/")) return true; // hashed bundles
  if (pathname.includes("/icons/")) return true;
  if (pathname.endsWith("/manifest.webmanifest")) return true;
  return false;
}

/** Dev/preview module requests — must always hit the network. */
function isDevRequest(pathname) {
  return (
    pathname.startsWith("/@") || // /@vite/client, /@react-refresh, /@fs/
    pathname.startsWith("/src/") ||
    pathname.startsWith("/node_modules/") ||
    pathname.includes("/__vite") ||
    pathname.endsWith(".ts") ||
    pathname.endsWith(".tsx")
  );
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      // Add entries individually: cache.addAll() rejects (and aborts the whole
      // worker install) if ANY single URL 404s. A missing optional asset must
      // never stop the offline shell from installing.
      .then((cache) =>
        Promise.all(
          PRECACHE.concat(BUILD_ASSETS).map((u) =>
            cache.add(u).catch((e) => console.warn("[sw] precache skipped", u, e)),
          ),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k.startsWith("mineguard-") && k !== CACHE) // tiles (mgtiles-*) are kept
            .map((k) => caches.delete(k)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

/** How long a page request may stall before the cached shell is shown instead. */
const NAV_NETWORK_TIMEOUT_MS = 2500;

/** Network-first for the app shell, but BOUNDED. A plain network-first fetch has
 *  no time limit: on a stalled mobile connection (weak signal, captive Wi-Fi,
 *  a tab waking from the background) the page request just hangs and the user
 *  stares at a blank screen while a perfectly good cached shell sits unused.
 *  Here the network still wins when it answers; if it has not answered within
 *  NAV_NETWORK_TIMEOUT_MS and a cached shell exists, the shell is shown and the
 *  request carries on in the background to refresh the cache for next time.
 *  With no cached shell there is nothing to fall back to, so it keeps waiting. */
function navigationResponse(req) {
  const cachedShell = () =>
    caches.match("./index.html").then((r) => r || caches.match("./"));
  // Last resort when there is neither network nor a cached shell (first ever
  // launch while offline): a readable page with a retry, never the browser's
  // "site can't be reached" dead end.
  const offlinePage = () =>
    new Response(
      '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
        "<title>MineGuard Liberia</title>" +
        '<body style="font-family:system-ui,sans-serif;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0;padding:24px;text-align:center;background:#F0EEE6;color:#232019">' +
        "<main><h1 style=\"font-size:1.25rem\">Can't connect right now</h1>" +
        "<p>MineGuard needs a connection the first time it opens. Check your signal, then try again.</p>" +
        '<p><button onclick="location.reload()" style="padding:10px 18px;font-size:1rem">Try again</button></p></main>',
      { status: 503, headers: { "Content-Type": "text/html; charset=utf-8" } },
    );
  return new Promise((resolve) => {
    let settled = false;
    const settle = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(res);
    };
    const timer = setTimeout(() => {
      cachedShell().then((r) => {
        if (r) settle(r);
      });
    }, NAV_NETWORK_TIMEOUT_MS);
    fetch(req).then(
      (res) => {
        // Only cache a good shell — never a 404/500 page (even when it arrives
        // after the cached shell was already shown).
        if (res.ok) {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put("./index.html", copy));
          settle(res);
          return;
        }
        // The host answered with an error page ("site not found", 5xx):
        // prefer the cached app shell over showing that dead end.
        cachedShell().then((r) => settle(r || res));
      },
      () => cachedShell().then((r) => settle(r || offlinePage())),
    );
  });
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);

  // Never cache backend traffic — data must be live or fail loudly (the app
  // has its own offline queue for writes; reads show empty/loading states).
  if (
    url.hostname.endsWith("supabase.co") ||
    url.hostname.endsWith("supabase.in")
  ) {
    return;
  }

  // Navigations: network first, fall back to the cached shell.
  if (req.mode === "navigate") {
    event.respondWith(navigationResponse(req));
    return;
  }

  // Map tiles: bounded, region-limited, view-driven cache (see header above).
  if (isTileRequest(req, url)) {
    event.respondWith(tileResponse(req, url));
    return;
  }

  if (url.origin !== self.location.origin) return;

  // Dev/preview modules: never intercept. Serving an old cached module here
  // breaks the preview after edits (and can serve stale app code).
  if (isDevRequest(url.pathname)) return;

  // Immutable build assets only: cache first.
  if (isCacheableAsset(url.pathname)) {
    event.respondWith(
      caches.match(req).then(
        (cached) =>
          cached ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(CACHE).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
  }
});

/* ---------------------------------------------------------------------------
 * EMERGENCY ALERT PUSH (supplementary channel — NOT a replacement for sirens,
 * radios or the site's approved procedure; delivery is best-effort and depends
 * on the device, the browser vendor's push service and connectivity).
 *
 * The payload deliberately carries NO instructions: only the alert id, event,
 * title and severity. Instructions are fetched, with authorization, when the
 * worker opens the app — so a lock-screen preview or a captured push message
 * never exposes the response instructions. Every field is length-limited and
 * type-checked; an unparseable payload still shows a generic notification
 * (browsers require a visible notification for every push).
 * ------------------------------------------------------------------------- */
function emergencyPayload(event) {
  let d = null;
  try {
    d = event.data ? event.data.json() : null;
  } catch (e) {
    d = null;
  }
  const str = (v, max) => (typeof v === "string" ? v.slice(0, max) : "");
  const id = d && /^[0-9a-f-]{36}$/i.test(str(d.id, 36)) ? d.id : "";
  const ev = d && ["activated", "updated", "cancelled", "resolved"].includes(d.event) ? d.event : "activated";
  const sev = d && ["advisory", "warning", "critical"].includes(d.severity) ? d.severity : "warning";
  return { id, ev, sev, title: str(d && d.title, 120) };
}

/* WORKER VOICE PUSH. The payload is one of three FIXED values: {"v":1,"t":"wv"} (company report), {"v":1,"t":"mv"}
 * (Ministry report) or {"v":1,"t":"mr"} (a Ministry request to a company). None carries a report id, mode, category or
 * text, so a lock-screen preview or a captured message reveals nothing about any report. The wording is the approved
 * generic notice. Tapping opens the matching page, which needs sign-in. */
const VOICE_PUSH = {
  wv: { body: "A safety report requires review. Sign in with your authorized account to access it.", tag: "mg-worker-voice", url: "./#/operate/voice-review" },
  mv: { body: "A worker report requires review. Sign in with your authorized account to access it.", tag: "mg-ministry-voice", url: "./#/portal/voice-ministry" },
  mr: { body: "The Ministry has sent your company a request. Sign in with your authorized account to see it.", tag: "mg-ministry-request", url: "./#/operate/ministry-requests" },
};
function voicePushKind(event) {
  try {
    const d = event.data ? event.data.json() : null;
    return d && Object.prototype.hasOwnProperty.call(VOICE_PUSH, d.t) ? d.t : null;
  } catch (e) {
    return null;
  }
}

/* GENERAL PUSH (versioned, content-free). The payload is {"v":1,"t":"gn","c":"<category>"}; the category must be one of
 * the thirteen approved ones below or the message is shown with the same generic wording. The wording is deliberately IDENTICAL for every
 * category so a lock screen never reveals what kind of event it is (only the per-category tag differs, so messages do not replace each other).
 * The wording and the route are FIXED here:
 * nothing in the payload (no text, no URL, no id) ever reaches the notification or controls where a tap goes. The route is
 * the sign-in-gated /portal entry, which sends each signed-in person to their own area (company, registry or ministry), so
 * a tap never shows protected details without authentication. Emergency and Voice handling below is unchanged. */
const GENERAL_ROUTE = "./#/portal";
const GENERAL_PUSH = {
  company_invitation: { body: "You have a new MineGuard notification. Sign in to view it.", tag: "mg-gn-company-invitation" },
  company_join_request: { body: "You have a new MineGuard notification. Sign in to view it.", tag: "mg-gn-company-join-request" },
  join_decision: { body: "You have a new MineGuard notification. Sign in to view it.", tag: "mg-gn-join-decision" },
  membership_decision: { body: "You have a new MineGuard notification. Sign in to view it.", tag: "mg-gn-membership-decision" },
  role_change: { body: "You have a new MineGuard notification. Sign in to view it.", tag: "mg-gn-role-change" },
  company_status: { body: "You have a new MineGuard notification. Sign in to view it.", tag: "mg-gn-company-status" },
  site_status: { body: "You have a new MineGuard notification. Sign in to view it.", tag: "mg-gn-site-status" },
  ca_deadline: { body: "You have a new MineGuard notification. Sign in to view it.", tag: "mg-gn-ca-deadline" },
  ca_decision: { body: "You have a new MineGuard notification. Sign in to view it.", tag: "mg-gn-ca-decision" },
  inspection_assignment: { body: "You have a new MineGuard notification. Sign in to view it.", tag: "mg-gn-inspection-assignment" },
  inspection_decision: { body: "You have a new MineGuard notification. Sign in to view it.", tag: "mg-gn-inspection-decision" },
  ministry_notice: { body: "You have a new MineGuard notification. Sign in to view it.", tag: "mg-gn-ministry-notice" },
  help_ticket: { body: "You have a new MineGuard notification. Sign in to view it.", tag: "mg-gn-help-ticket" },
  export_ready: { body: "You have a new MineGuard notification. Sign in to view it.", tag: "mg-gn-export-ready" },
  jsa_review: { body: "You have a new MineGuard notification. Sign in to view it.", tag: "mg-gn-jsa-review" },
  generic: { body: "You have a new MineGuard notification. Sign in to view it.", tag: "mg-gn-generic" },
};
function generalPushKey(event) {
  try {
    const d = event.data ? event.data.json() : null;
    if (!d || d.t !== "gn") return null;
    // an unknown version or category is still shown (browsers require a visible notification) but only with generic wording
    return d.v === 1 && typeof d.c === "string" && d.c !== "generic" && Object.prototype.hasOwnProperty.call(GENERAL_PUSH, d.c) ? d.c : "generic";
  } catch (e) {
    return null;
  }
}

// ---- App-icon badge (Badging API). The count says HOW MANY things are waiting, never what. The page (src/lib/app-badge.ts) sets
// it from the bell's unread count; while the app is closed each push adds one. The running count lives in a tiny Cache entry so
// the page and this worker continue from the same number. The cache name deliberately does not start with "mineguard-"
// (the shell upgrade in `activate` must not wipe it). Best-effort: any failure is swallowed.
const BADGE_CACHE = "mgbadge-v1";
const BADGE_MAX = 99;
const badgeKey = () => new URL("./__mg_badge__", self.registration.scope).href;
async function readBadge() {
  try {
    const hit = await (await caches.open(BADGE_CACHE)).match(badgeKey());
    const n = hit ? parseInt(await hit.text(), 10) : 0;
    return Number.isFinite(n) && n > 0 ? Math.min(n, BADGE_MAX) : 0;
  } catch (e) { return 0; }
}
async function bumpBadgeNow() {
  try {
    // someone is looking at the app: the page keeps the badge in step with the bell, so do not count this push twice
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    if (wins.some((w) => w.visibilityState === "visible")) return;
    const n = Math.min((await readBadge()) + 1, BADGE_MAX);
    await (await caches.open(BADGE_CACHE)).put(badgeKey(), new Response(String(n)));
    if (self.navigator && typeof self.navigator.setAppBadge === "function") await self.navigator.setAppBadge(n);
  } catch (e) { /* unsupported browser or notifications not allowed: a badge is never worth losing the alert */ }
}
let badgeChain = Promise.resolve();
// pushes can arrive back to back: serialise so none is lost to a read-modify-write race
function bumpBadge() { badgeChain = badgeChain.then(bumpBadgeNow, bumpBadgeNow); return badgeChain; }

self.addEventListener("push", (event) => {
  event.waitUntil(bumpBadge());
  const gk = generalPushKey(event);
  if (gk) {
    const g = GENERAL_PUSH[gk];
    event.waitUntil(
      self.registration.showNotification("MineGuard", {
        body: g.body,
        tag: g.tag,
        renotify: true,
        icon: "./icons/pwa-192.v2.png",
        // monochrome (alpha-only) silhouette: Android paints the status-bar small icon white from the alpha channel, so a full-colour image shows as a plain white dot
        badge: "./icons/badge-96.v2.png",
        data: { url: GENERAL_ROUTE },
      }),
    );
    return;
  }
  const vk = voicePushKind(event);
  if (vk) {
    const v = VOICE_PUSH[vk];
    event.waitUntil(
      self.registration.showNotification("MineGuard", {
        body: v.body,
        tag: v.tag,
        renotify: true,
        icon: "./icons/pwa-192.v2.png",
        // monochrome (alpha-only) silhouette: Android paints the status-bar small icon white from the alpha channel, so a full-colour image shows as a plain white dot
        badge: "./icons/badge-96.v2.png",
        data: { url: v.url },
      }),
    );
    return;
  }
  const p = emergencyPayload(event);
  const verb =
    p.ev === "updated" ? "Emergency alert UPDATED" :
    p.ev === "cancelled" ? "Emergency alert CANCELLED" :
    p.ev === "resolved" ? "Emergency alert resolved" :
    p.sev === "critical" ? "CRITICAL emergency alert" : "Emergency alert";
  const open = p.ev === "activated" || p.ev === "updated";
  event.waitUntil(
    self.registration.showNotification(verb, {
      body: (p.title ? p.title + " — " : "") +
        "Open MineGuard for details. Follow your site's emergency procedure, radio and siren instructions.",
      tag: "mg-emergency-" + (p.id || "unknown"),
      renotify: true,
      requireInteraction: open && p.sev === "critical",
      icon: "./icons/pwa-192.v2.png",
      // monochrome (alpha-only) silhouette: Android paints the status-bar small icon white from the alpha channel, so a full-colour image shows as a plain white dot
      badge: "./icons/badge-96.v2.png",
      data: { url: "./#/emergency/" + (p.id || "") },
    }),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const raw = (event.notification.data && event.notification.data.url) || "./";
  let target = new URL(raw, self.registration.scope).href;
  // a tap may only ever open this app: anything outside the worker's own scope falls back to the app root
  if (!target.startsWith(self.registration.scope)) target = new URL("./", self.registration.scope).href;
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      for (const w of wins) {
        if (w.url.startsWith(self.registration.scope) && "focus" in w) {
          return w.focus().then((c) => ("navigate" in c ? c.navigate(target) : c));
        }
      }
      return self.clients.openWindow(target);
    }),
  );
});

// The browser rotated or invalidated the subscription. The worker cannot authenticate to
// MineGuard, so it tells any open window to re-register; otherwise the app re-registers
// the next time it is opened. Until then this device is NOT reachable by push.
self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((wins) => {
      for (const w of wins) w.postMessage({ type: "mg-push-subscription-changed" });
    }),
  );
});

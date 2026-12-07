// ---------------------------------------------------------------------------
// NAVIGATION TRACE — opt-in diagnostic for the flicker seen when a tab is tapped.
//
// OFF for everyone by default. Turn on for one device by opening the site once in
// Chrome with  ?navdiag=1  in the address (e.g. https://<site>/?navdiag=1#/portal);
// the flag lives in localStorage, which an installed Android PWA shares with Chrome.
// Turn off with  ?navdiag=0.
//
// While on, a small panel shows what was on screen around each tap: which element
// covered the middle of the screen frame by frame, whether the drawer overlay or a
// skeleton was present, long main-thread tasks, and when the route changed. It
// reads the page only; it never changes what the app does.
// ---------------------------------------------------------------------------
const KEY = "mg-navdiag";
const BUILD = "navdiag-3+instantClose-important";

function enabled(): boolean {
  try {
    const q = new URLSearchParams(window.location.search).get("navdiag");
    if (q === "1") localStorage.setItem(KEY, "1");
    if (q === "0") localStorage.removeItem(KEY);
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false;
  }
}

function describe(el: Element | null): string {
  if (!el) return "none";
  const slot = el.getAttribute("data-slot");
  const cls = (el.getAttribute("class") ?? "").split(/\s+/).slice(0, 3).join(".");
  return `${el.tagName.toLowerCase()}${slot ? `[${slot}]` : ""}${cls ? `.${cls}` : ""}`;
}

export function startNavDiag(): void {
  if (typeof window === "undefined" || !enabled()) return;

  const panel = document.createElement("pre");
  panel.style.cssText =
    "position:fixed;left:0;right:0;bottom:0;z-index:2147483647;margin:0;padding:4px 6px;max-height:34vh;overflow:hidden;" +
    "font:10px/1.25 monospace;color:#111;background:rgba(255,255,160,.93);pointer-events:none;white-space:pre-wrap;";
  document.body.appendChild(panel);
  const lines: string[] = [];
  let t0 = performance.now();
  const log = (msg: string) => {
    lines.push(`${String(Math.round(performance.now() - t0)).padStart(5)}ms ${msg}`);
    while (lines.length > 16) lines.shift();
    panel.textContent = `NAVDIAG ${BUILD} (open ?navdiag=0 to turn off)\n${lines.join("\n")}`;
  };
  log("ready");

  let tracing = false;
  let last = "";
  let lastFrame = performance.now();
  let stopAt = 0;

  const frame = (now: number) => {
    if (tracing) {
      const gap = now - lastFrame;
      if (gap > 80) log(`frame gap ${Math.round(gap)}ms`);
      const x = window.innerWidth / 2;
      const ys = [window.innerHeight * 0.5, window.innerHeight * 0.25];
      const here = ys
        .map((y) => {
          const el = document.elementFromPoint(x, y);
          return describe(panel.contains(el) ? null : el);
        })
        .join(" | ");
      const flags = [
        document.querySelector("[data-slot=sheet-overlay]") ? "OVERLAY" : "",
        document.querySelector("[data-slot=skeleton]") ? "SKELETON" : "",
      ]
        .filter(Boolean)
        .join("+");
      const sig = `${here} ${flags}`;
      if (sig !== last) {
        last = sig;
        log(`top: ${here}${flags ? `  <${flags}>` : ""}`);
      }
      if (now > stopAt) {
        tracing = false;
        log("trace end");
      }
    }
    lastFrame = now;
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);

  const begin = (why: string) => {
    t0 = performance.now();
    lines.length = 0;
    last = "";
    tracing = true;
    stopAt = performance.now() + 2500;
    log(why);
  };

  document.addEventListener(
    "click",
    (e) => {
      const a = (e.target as Element | null)?.closest?.("a");
      const href = a?.getAttribute("href") ?? "";
      if (href.startsWith("#/")) begin(`tap ${href}`);
    },
    true,
  );
  window.addEventListener("hashchange", () => tracing && log(`route -> ${location.hash}`));
  document.addEventListener("visibilitychange", () => log(`visibility ${document.visibilityState}`));

  try {
    new PerformanceObserver((list) => {
      for (const en of list.getEntries()) if (tracing) log(`long task ${Math.round(en.duration)}ms`);
    }).observe({ entryTypes: ["longtask"] });
  } catch {
    log("longtask API unavailable");
  }
}

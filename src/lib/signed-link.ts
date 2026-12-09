// ---------------------------------------------------------------------------
// Short-lived file links for the reporter-evidence cards (migration 0077). The same behaviour the inspection / incident
// evidence cards already have (EvidenceSection): a link lives ~2 minutes on the server, so reuse it only while fresh;
// never wait forever; never fire a burst of requests at once. Kept in its own file so EvidenceSection stays untouched.
// ---------------------------------------------------------------------------

/** Signed links live 120 s server-side; reuse one only for a little less than that. */
export const URL_TTL_MS = 100_000;
export const MINT_TIMEOUT_MS = 20_000;
/** At most this many link requests in flight at once (a card list used to fire them all together and starve the connection). */
export const MAX_MINTS = 3;

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error("TIMEOUT")), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      (e) => {
        clearTimeout(t);
        reject(e);
      },
    );
  });
}

let activeMints = 0;
const mintQueue: Array<() => void> = [];
export async function limited<T>(work: () => Promise<T>): Promise<T> {
  if (activeMints >= MAX_MINTS) await new Promise<void>((go) => mintQueue.push(go));
  activeMints++;
  try {
    return await work();
  } finally {
    activeMints--;
    mintQueue.shift()?.();
  }
}

/** Plain-language reason a link could not be made. */
export function friendlyReason(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e);
  if (m === "TIMEOUT") return "The server did not respond in time.";
  if (m.includes("NOT_FOUND")) return "This file was not found, or your account cannot open it.";
  if (m.includes("FORBIDDEN")) return "Only Ministry staff can open reporter files.";
  if (m.includes("UNAUTHENTICATED")) return "You are signed out. Sign in again.";
  return m.replace(/^Error:\s*/, "").slice(0, 200);
}

/** Follow a signed link with a real anchor click: unlike window.open after an await, mobile browsers do not treat this as a
 *  blocked popup. `downloadAs` is only a hint; the server's Content-Disposition (set when the link was made) is what forces
 *  a download for a cross-origin file. */
export function followLink(url: string, downloadAs?: string) {
  const a = document.createElement("a");
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  if (downloadAs) a.download = downloadAs;
  document.body.appendChild(a);
  a.click();
  a.remove();
}

// Label helpers for column charts (see components/chart-ticks.tsx).

/** Minimum width, in pixels, each category gets before its chart scrolls sideways instead of squeezing. */
export const MIN_CATEGORY_PX = 72;
/** Height reserved under the bars for up to three label lines. */
export const TICK_AREA_HEIGHT = 44;

export function wrapLabel(label: string, maxChars = 11, maxLines = 3): string[] {
  const words = String(label ?? "").trim().split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const w of words) {
    if (line && (line + " " + w).length > maxChars) { lines.push(line); line = w; } else line = line ? line + " " + w : w;
  }
  if (line) lines.push(line);
  const out = lines.slice(0, maxLines);
  if (lines.length > maxLines) out[maxLines - 1] = out[maxLines - 1].replace(/.?$/, "…");
  return out.map((l) => (l.length > maxChars + 2 ? l.slice(0, maxChars + 1) + "…" : l));
}

/** Shortens from the middle, so names that share a long beginning ("… Company 1", "… Company 2") stay apart. */
export function shortLabel(v: string, max: number): string {
  if (v.length <= max) return v;
  const tail = Math.floor((max - 1) / 2);
  return `${v.slice(0, max - 1 - tail).trimEnd()}…${v.slice(v.length - tail).trimStart()}`;
}

/** Axis numbers that fit: 100000 → "100K". */
export const compactTick = (v: number): string => new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 }).format(v);

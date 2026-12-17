// One rule for deaths, used by every screen and mirrored in SQL (migration 0110).
type Deadly = { type?: string; fatalities?: number | null };

/** People reported killed. An incident typed "fatality" with no number recorded counts as one. */
export function deathsOf(i: Deadly): number {
  if (i.fatalities === null || i.fatalities === undefined) return i.type === "fatality" ? 1 : 0;
  return Math.max(0, Number(i.fatalities) || 0);
}

/** An incident in which someone died, whatever type it was filed under. */
export const isFatalIncident = (i: Deadly): boolean => i.type === "fatality" || deathsOf(i) > 0;

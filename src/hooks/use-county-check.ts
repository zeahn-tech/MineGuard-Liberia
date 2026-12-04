import { useEffect, useMemo, useState } from "react";
import { loadCountyShapes } from "@/lib/county-boundaries";
import { checkCountyPosition, countyAt, type CountyPositionCheck, type CountyShape } from "@/lib/county-position";
import { parsePositionInput } from "@/lib/site-position";

/** Loads the county polygons the first time a position is being entered (own chunk, never on other pages). */
function useCountyShapes(active: boolean): CountyShape[] | null {
  const [shapes, setShapes] = useState<CountyShape[] | null>(null);
  useEffect(() => {
    if (!active || shapes) return;
    let alive = true;
    void loadCountyShapes().then((s) => alive && setShapes(s));
    return () => {
      alive = false;
    };
  }, [active, shapes]);
  return shapes;
}

export interface CountyCheckState {
  /** null until the polygons have loaded, or when there is no valid position yet. */
  check: CountyPositionCheck | null;
  /** The county that holds the typed position (for "use this county"). */
  holdingCounty: string | null;
}

/** Live county/position agreement for the two coordinate fields (text, as typed). */
export function useCountyCheck(county: string, latText: string, lngText: string): CountyCheckState {
  const parsed = useMemo(() => parsePositionInput(latText, lngText), [latText, lngText]);
  const shapes = useCountyShapes(parsed.kind === "ok");
  return useMemo(() => {
    if (parsed.kind !== "ok" || !shapes || shapes.length === 0) return { check: null, holdingCounty: null };
    return {
      check: county
        ? checkCountyPosition(county, parsed.latitude, parsed.longitude, shapes)
        : { status: "unknown", actualCounty: null, distanceKm: null },
      holdingCounty: countyAt(parsed.latitude, parsed.longitude, shapes),
    };
  }, [parsed, shapes, county]);
}

/** True when the form must stop and ask the person to confirm (position outside the chosen county). */
export const needsCountyConfirmation = (s: CountyCheckState): boolean => s.check?.status === "mismatch";


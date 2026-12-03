// Lazy loader for the county polygons used by the form-time county check. Loaded on first use only
// (≈300 KB, its own chunk), never on pages that do not ask for a position.
import { countiesFromGeoJson, type CountyShape } from "./county-position";

let pending: Promise<CountyShape[]> | null = null;

export function loadCountyShapes(): Promise<CountyShape[]> {
  pending ??= import("../../data/boundaries/geoboundaries-lbr/liberia-counties.geojson?raw")
    .then((m) => countiesFromGeoJson(m.default as string))
    .catch(() => {
      pending = null; // allow a retry; the form then simply shows no county hint
      return [];
    });
  return pending;
}

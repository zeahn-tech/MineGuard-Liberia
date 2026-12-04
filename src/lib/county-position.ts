// ---------------------------------------------------------------------------
// County ↔ position agreement — pure helpers shared by the forms and the map.
//
// WHY: a site's county is a dropdown and its position is a separate pair of
// numbers, so a Monrovia device could register a "Nimba" site (audit of the
// National map, 2026-12-03). This mirrors the database rule (migration 0070,
// mg_county_position_check) so the person is told BEFORE saving; the database
// stays the authority.
//
//   match    inside the chosen county
//   near     outside it but within the tolerance of its border (coasts, simplified borders)
//   mismatch outside it by more than the tolerance
//   unknown  nothing to check against (no position, or no boundary for that county)
// ---------------------------------------------------------------------------

export type PositionCheckStatus = "match" | "near" | "mismatch" | "unknown";

export interface CountyPositionCheck {
  status: PositionCheckStatus;
  /** The county whose polygon holds the point (null: none, e.g. at sea or abroad). */
  actualCounty: string | null;
  /** Distance to the chosen county's border, km (only when outside it). */
  distanceKm: number | null;
}

export interface CountyShape {
  name: string;
  /** GeoJSON Polygon or MultiPolygon geometry. */
  geometry: { type: string; coordinates: unknown };
}

/** Same tolerance as the database default. */
export const COUNTY_TOLERANCE_KM = 5;

type Ring = number[][];
type Polygon = Ring[];

export const countyKey = (name: string | null | undefined): string =>
  (name ?? "").toLowerCase().replace(/[^a-z]/g, "");

function polygonsOf(geom: CountyShape["geometry"]): Polygon[] {
  if (geom.type === "Polygon") return [geom.coordinates as Polygon];
  if (geom.type === "MultiPolygon") return geom.coordinates as Polygon[];
  return [];
}

function ringContains(lat: number, lng: number, ring: Ring): boolean {
  if (ring.length < 4) return false;
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function shapeContains(lat: number, lng: number, shape: CountyShape): boolean {
  for (const poly of polygonsOf(shape.geometry)) {
    if (!ringContains(lat, lng, poly[0])) continue;
    if (!poly.slice(1).some((hole) => ringContains(lat, lng, hole))) return true;
  }
  return false;
}

/** Km from the point to the nearest edge of the shape's outer rings (flat-earth: fine at county scale). */
export function edgeDistanceKm(lat: number, lng: number, shape: CountyShape): number | null {
  const kx = Math.cos((lat * Math.PI) / 180) * 111.32;
  const ky = 110.57;
  let best: number | null = null;
  for (const poly of polygonsOf(shape.geometry)) {
    const ring = poly[0];
    for (let i = 0; i < ring.length - 1; i++) {
      const ax = (ring[i][0] - lng) * kx;
      const ay = (ring[i][1] - lat) * ky;
      const bx = (ring[i + 1][0] - lng) * kx;
      const by = (ring[i + 1][1] - lat) * ky;
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
      const d = Math.hypot(ax + t * dx, ay + t * dy);
      if (best === null || d < best) best = d;
    }
  }
  return best;
}

/** The county whose polygon holds the point, or null. */
export function countyAt(lat: number, lng: number, counties: readonly CountyShape[]): string | null {
  for (const c of counties) if (shapeContains(lat, lng, c)) return c.name;
  return null;
}

export function checkCountyPosition(
  county: string | null | undefined,
  lat: number | null | undefined,
  lng: number | null | undefined,
  counties: readonly CountyShape[],
  toleranceKm: number = COUNTY_TOLERANCE_KM,
): CountyPositionCheck {
  const unknown: CountyPositionCheck = { status: "unknown", actualCounty: null, distanceKm: null };
  const key = countyKey(county);
  if (lat == null || lng == null || !Number.isFinite(lat) || !Number.isFinite(lng) || key === "") return unknown;
  const chosen = counties.filter((c) => countyKey(c.name) === key);
  if (chosen.length === 0) return unknown;
  for (const c of chosen) {
    if (shapeContains(lat, lng, c)) return { status: "match", actualCounty: c.name, distanceKm: 0 };
  }
  let dist: number | null = null;
  for (const c of chosen) {
    const d = edgeDistanceKm(lat, lng, c);
    if (d !== null && (dist === null || d < dist)) dist = d;
  }
  return {
    status: dist !== null && dist <= toleranceKm ? "near" : "mismatch",
    actualCounty: countyAt(lat, lng, counties),
    distanceKm: dist === null ? null : Math.round(dist * 100) / 100,
  };
}

/** Plain-language sentence for a check result (null: nothing to say). */
export function describeCountyCheck(
  chosen: string,
  check: CountyPositionCheck,
  source?: string,
): string | null {
  if (check.status === "mismatch") {
    const where = check.actualCounty ? `in ${check.actualCounty} county` : "outside every county of Liberia";
    const gps =
      source === "device_gps"
        ? " This is where your device is. If you are not at the site, pick the site on the map instead."
        : "";
    return `This position is ${where}, not in ${chosen || "the chosen"} county.${gps}`;
  }
  if (check.status === "near") {
    return `This position is just outside ${chosen} county (about ${check.distanceKm ?? "<5"} km from its border). Check it is right.`;
  }
  return null;
}

/** Parse the county layer of the shipped GeoJSON (geoBoundaries ADM1) into shapes. */
export function countiesFromGeoJson(text: string): CountyShape[] {
  const fc = JSON.parse(text) as {
    features?: { properties?: { shapeName?: string }; geometry?: CountyShape["geometry"] }[];
  };
  const out: CountyShape[] = [];
  for (const f of fc.features ?? []) {
    const name = f.properties?.shapeName;
    if (name && f.geometry) out.push({ name: name === "Rivercess" ? "River Cess" : name, geometry: f.geometry });
  }
  return out;
}

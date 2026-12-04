// ---------------------------------------------------------------------------
// Site outline (footprint) helpers — pure, shared by the editor and its tests.
//
// A site's outline is the polygon of the permitted/approved mining area. It is
// stored as GeoJSON in site_boundaries (one per site). This module turns a list
// of clicked points into that GeoJSON and says what is wrong with a drawing
// BEFORE it is saved: too few points, a figure-eight, an area that cannot be a
// site, an outline nowhere near the site's pin, an outline in another county.
// The database still enforces "closed, in range, inside Liberia" (0015).
// ---------------------------------------------------------------------------
import { inLiberia } from "./gis";
import { checkCountyPosition, type CountyShape } from "./county-position";

/** [latitude, longitude] — the order Leaflet uses. GeoJSON is [lng, lat]. */
export type OutlinePoint = [number, number];

/** Larger than this is not a site footprint; it is a typing or clicking mistake (a district is ~1,000+ km²). */
export const MAX_OUTLINE_KM2 = 250;
/** Smaller than this (about 30 m × 30 m) is probably an accidental double-click. */
export const MIN_OUTLINE_KM2 = 0.001;
/** The site's pin should be inside the outline, or at least this close to it. */
export const PIN_TOLERANCE_KM = 1;

const KM_PER_DEG_LAT = 110.57;
const kmPerDegLng = (lat: number) => Math.cos((lat * Math.PI) / 180) * 111.32;

/** Closed GeoJSON Polygon (outer ring) from the clicked points. Needs ≥ 3 points. */
export function pointsToPolygonGeoJson(points: readonly OutlinePoint[]): string {
  const ring = points.map(([lat, lng]) => [round6(lng), round6(lat)]);
  ring.push(ring[0]);
  return JSON.stringify({ type: "Polygon", coordinates: [ring] });
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

/** Outer ring of a stored Polygon as editable points (the closing point is dropped). A MultiPolygon is not editable here. */
export function polygonToPoints(stored: string | null | undefined): OutlinePoint[] | null {
  if (!stored) return null;
  try {
    const g = JSON.parse(stored) as { type?: string; coordinates?: number[][][] };
    if (g.type !== "Polygon" || !Array.isArray(g.coordinates?.[0])) return null;
    const ring = g.coordinates[0];
    const pts: OutlinePoint[] = ring.map(([lng, lat]) => [lat, lng]);
    if (pts.length > 1 && pts[0][0] === pts[pts.length - 1][0] && pts[0][1] === pts[pts.length - 1][1]) pts.pop();
    return pts.length >= 3 ? pts : null;
  } catch {
    return null;
  }
}

/** Area in km² (flat-earth shoelace: exact enough below county size). */
export function areaKm2(points: readonly OutlinePoint[]): number {
  if (points.length < 3) return 0;
  const lat0 = points.reduce((s, p) => s + p[0], 0) / points.length;
  const kx = kmPerDegLng(lat0);
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const [lat1, lng1] = points[i];
    const [lat2, lng2] = points[(i + 1) % points.length];
    sum += lng1 * kx * (lat2 * KM_PER_DEG_LAT) - lng2 * kx * (lat1 * KM_PER_DEG_LAT);
  }
  return Math.abs(sum) / 2;
}

export function centroid(points: readonly OutlinePoint[]): OutlinePoint {
  const n = points.length || 1;
  return [points.reduce((s, p) => s + p[0], 0) / n, points.reduce((s, p) => s + p[1], 0) / n];
}

function orient(a: OutlinePoint, b: OutlinePoint, c: OutlinePoint): number {
  return (b[1] - a[1]) * (c[0] - b[0]) - (b[0] - a[0]) * (c[1] - b[1]);
}

function segmentsCross(a: OutlinePoint, b: OutlinePoint, c: OutlinePoint, d: OutlinePoint): boolean {
  const o1 = orient(a, b, c);
  const o2 = orient(a, b, d);
  const o3 = orient(c, d, a);
  const o4 = orient(c, d, b);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

/** True when two non-neighbouring edges cross (a figure-eight / bow-tie). */
export function hasSelfIntersection(points: readonly OutlinePoint[]): boolean {
  const n = points.length;
  if (n < 4) return false;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    for (let j = i + 1; j < n; j++) {
      if (j === i + 1 || (i === 0 && j === n - 1)) continue; // neighbours share a vertex
      if (segmentsCross(a, b, points[j], points[(j + 1) % n])) return true;
    }
  }
  return false;
}

function insidePolygon(p: OutlinePoint, points: readonly OutlinePoint[]): boolean {
  let inside = false;
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [yi, xi] = points[i];
    const [yj, xj] = points[j];
    if (yi > p[0] !== yj > p[0] && p[1] < ((xj - xi) * (p[0] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Km from the pin to the outline (0 when the pin is inside it). */
export function pinDistanceKm(points: readonly OutlinePoint[], pin: OutlinePoint): number {
  if (points.length < 3) return Infinity;
  if (insidePolygon(pin, points)) return 0;
  const kx = kmPerDegLng(pin[0]);
  let best = Infinity;
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    const ax = (a[1] - pin[1]) * kx;
    const ay = (a[0] - pin[0]) * KM_PER_DEG_LAT;
    const bx = (b[1] - pin[1]) * kx;
    const by = (b[0] - pin[0]) * KM_PER_DEG_LAT;
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2));
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy));
  }
  return best;
}

export interface OutlineReport {
  /** Stop: do not save. */
  errors: string[];
  /** Tell the person; they may still save. */
  warnings: string[];
  areaKm2: number;
}

export function validateOutline(
  points: readonly OutlinePoint[],
  opts: { pin?: OutlinePoint | null; county?: string | null; counties?: readonly CountyShape[] } = {},
): OutlineReport {
  const errors: string[] = [];
  const warnings: string[] = [];
  const area = areaKm2(points);
  if (points.length < 3) {
    errors.push("An outline needs at least 3 points.");
    return { errors, warnings, areaKm2: area };
  }
  if (points.some(([lat, lng]) => !inLiberia(lat, lng))) errors.push("Every point must be inside Liberia.");
  if (hasSelfIntersection(points)) errors.push("The outline crosses itself. Move the points so the edges do not cross.");
  if (area > MAX_OUTLINE_KM2) {
    errors.push(`The outline covers ${area.toFixed(0)} km², which is too large for a site (limit ${MAX_OUTLINE_KM2} km²). Check the points.`);
  } else if (area < MIN_OUTLINE_KM2) {
    warnings.push("The outline is very small (under 0.001 km²). Add the points around the whole site.");
  }
  if (opts.pin) {
    const d = pinDistanceKm(points, opts.pin);
    if (d > PIN_TOLERANCE_KM) {
      warnings.push(`The site's pin is ${d.toFixed(1)} km from this outline. Check that you are outlining the right site, or fix the pin.`);
    }
  }
  if (opts.county && opts.counties && opts.counties.length > 0) {
    const [clat, clng] = centroid(points);
    const c = checkCountyPosition(opts.county, clat, clng, opts.counties);
    if (c.status === "mismatch") {
      warnings.push(`The outline is in ${c.actualCounty ?? "no county of Liberia"}, not in ${opts.county} county.`);
    }
  }
  return { errors, warnings, areaKm2: area };
}

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  areaKm2, hasSelfIntersection, pinDistanceKm, pointsToPolygonGeoJson, polygonToPoints, validateOutline,
  type OutlinePoint,
} from "../src/lib/outline";
import { countiesFromGeoJson } from "../src/lib/county-position";
import { validateGeoJsonPolygon } from "../src/lib/gis";

// ~1 km x 1 km square near Bongo Site, Nimba (7.2, -8.97)
const SQUARE: OutlinePoint[] = [[7.2, -8.975], [7.2, -8.966], [7.209, -8.966], [7.209, -8.975]];
const counties = countiesFromGeoJson(readFileSync(join(import.meta.dir, "../data/boundaries/geoboundaries-lbr/liberia-counties.geojson"), "utf8"));

describe("outline", () => {
  test("clicked points become a closed GeoJSON polygon the platform accepts, and round-trip", () => {
    const g = pointsToPolygonGeoJson(SQUARE);
    expect(validateGeoJsonPolygon(JSON.parse(g)).ok).toBe(true);
    const ring = (JSON.parse(g) as { coordinates: number[][][] }).coordinates[0];
    expect(ring[0]).toEqual(ring[ring.length - 1]); // closed
    expect(ring[0]).toEqual([-8.975, 7.2]); // [lng, lat]
    expect(polygonToPoints(g)).toEqual(SQUARE);
  });

  test("area of a ~1 km square is ~1 km²", () => {
    expect(areaKm2(SQUARE)).toBeGreaterThan(0.9);
    expect(areaKm2(SQUARE)).toBeLessThan(1.1);
  });

  test("a bow-tie is a self-intersection, a square is not", () => {
    expect(hasSelfIntersection([[7.2, -8.975], [7.209, -8.966], [7.2, -8.966], [7.209, -8.975]])).toBe(true);
    expect(hasSelfIntersection(SQUARE)).toBe(false);
  });

  test("pin distance is 0 inside and grows outside", () => {
    expect(pinDistanceKm(SQUARE, [7.2045, -8.9705])).toBe(0);
    const d = pinDistanceKm(SQUARE, [7.2045, -8.956]); // ~1.1 km east
    expect(d).toBeGreaterThan(0.9);
    expect(d).toBeLessThan(1.3);
  });

  test("a good outline in the right county has no errors or warnings", () => {
    const r = validateOutline(SQUARE, { pin: [7.2045, -8.9705], county: "Nimba", counties });
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([]);
  });

  test("stops on too few points, a crossing outline, a huge area and points outside Liberia", () => {
    expect(validateOutline(SQUARE.slice(0, 2)).errors[0]).toContain("at least 3");
    expect(validateOutline([[7.2, -8.975], [7.209, -8.966], [7.2, -8.966], [7.209, -8.975]]).errors.join()).toContain("crosses itself");
    expect(validateOutline([[6.0, -10.0], [6.0, -8.0], [8.0, -8.0], [8.0, -10.0]]).errors.join()).toContain("too large");
    expect(validateOutline([[7.2, 8.975], [7.2, 8.966], [7.209, 8.966]]).errors.join()).toContain("inside Liberia");
  });

  test("warns (does not stop) when the pin is far away or the outline is in another county", () => {
    const far = validateOutline(SQUARE, { pin: [6.3, -10.8] });
    expect(far.errors).toEqual([]);
    expect(far.warnings.join()).toContain("from this outline");
    const wrongCounty = validateOutline(SQUARE, { county: "Montserrado", counties });
    expect(wrongCounty.errors).toEqual([]);
    expect(wrongCounty.warnings.join()).toContain("not in Montserrado county");
  });
});

import { satelliteTileConfig } from "../src/lib/map-tiles";

describe("satellite tile config", () => {
  test("off by default and for malformed templates", () => {
    expect(satelliteTileConfig({})).toBeNull();
    expect(satelliteTileConfig({ VITE_SATELLITE_TILE_URL: "https://tiles.example/sat.png" })).toBeNull(); // no {z}/{x}/{y}
  });
  test("on with a valid template; attribution, zoom and host are read", () => {
    const c = satelliteTileConfig({
      VITE_SATELLITE_TILE_URL: "https://tiles.example.com/sat/{z}/{x}/{y}.jpg?key=abc",
      VITE_SATELLITE_ATTRIBUTION: "© Example Imagery",
      VITE_SATELLITE_MAX_ZOOM: "17",
    });
    expect(c).toMatchObject({ host: "tiles.example.com", attribution: "© Example Imagery", maxZoom: 17 });
    expect(satelliteTileConfig({ VITE_SATELLITE_TILE_URL: "https://t.example/{z}/{x}/{y}", VITE_SATELLITE_MAX_ZOOM: "99" })!.maxZoom).toBe(18);
  });
});

describe("production CSP for the satellite provider", () => {
  test("only a valid https origin is allowed to serve images", async () => {
    const { satelliteOrigin } = await import("../vite.config");
    expect(satelliteOrigin(undefined)).toBe("");
    expect(satelliteOrigin("http://insecure.example/{z}/{x}/{y}.png")).toBe("");
    expect(satelliteOrigin("not a url")).toBe("");
    expect(satelliteOrigin("https://tiles.example.com/sat/{z}/{x}/{y}.jpg?key=abc")).toBe("https://tiles.example.com");
  });
});

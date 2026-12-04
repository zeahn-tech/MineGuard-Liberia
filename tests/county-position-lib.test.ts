// The client-side mirror of migration 0070 (src/lib/county-position.ts), on the real shipped county polygons.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { checkCountyPosition, countiesFromGeoJson, countyAt, describeCountyCheck } from "../src/lib/county-position";

const counties = countiesFromGeoJson(
  readFileSync(join(import.meta.dir, "../data/boundaries/geoboundaries-lbr/liberia-counties.geojson"), "utf8"),
);

describe("county-position", () => {
  test("loads the 15 counties and normalises Rivercess", () => {
    expect(counties.length).toBe(15);
    expect(counties.some((c) => c.name === "River Cess")).toBe(true);
  });

  test("a Nimba mine at Yekepa matches Nimba", () => {
    expect(checkCountyPosition("Nimba", 7.5989, -8.6333, counties)).toMatchObject({ status: "match", actualCounty: "Nimba" });
  });

  test("the Monrovia-for-Nimba registration is a mismatch that names Montserrado", () => {
    const c = checkCountyPosition("Nimba", 6.3, -10.8, counties);
    expect(c).toMatchObject({ status: "mismatch", actualCounty: "Montserrado" });
    expect(describeCountyCheck("Nimba", c, "device_gps")).toContain("pick the site on the map");
    expect(describeCountyCheck("Nimba", c, "map_pick")).toBe("This position is in Montserrado county, not in Nimba county.");
  });

  test("a longitude typed without its minus sign lands outside every county", () => {
    expect(checkCountyPosition("Nimba", 6.4, 9.4, counties)).toMatchObject({ status: "mismatch", actualCounty: null });
  });

  test("unknown never blocks: no position, no county, unmatched county name", () => {
    expect(checkCountyPosition("Nimba", null, null, counties).status).toBe("unknown");
    expect(checkCountyPosition("", 7.5, -8.6, counties).status).toBe("unknown");
    expect(checkCountyPosition("Atlantis", 7.5, -8.6, counties).status).toBe("unknown");
    expect(describeCountyCheck("Nimba", { status: "unknown", actualCounty: null, distanceKm: null })).toBeNull();
  });

  test("countyAt finds the holding county for the pin-first suggestion", () => {
    expect(countyAt(7.5989, -8.6333, counties)).toBe("Nimba");
    expect(countyAt(6.3, -10.8, counties)).toBe("Montserrado");
  });
});

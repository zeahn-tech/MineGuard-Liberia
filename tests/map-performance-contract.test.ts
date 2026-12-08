// Contract for the National map's opening cost (a ~220 ms task on a low-end phone before this): outlines are
// parsed once, added a few at a time, and drawn on a canvas. These are source-level checks: the behaviour needs
// a real browser, but the three ingredients must not be quietly removed.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";

const src = readFileSync("src/pages/NationalMap.tsx", "utf8");

describe("National map opening cost", () => {
  test("the map draws vector outlines on a canvas", () => {
    expect(src).toMatch(/<MapContainer\s+preferCanvas\b/);
  });
  test("outlines are drawn by BoundaryLayers, not mapped inline inside the page", () => {
    expect(src).toContain("<BoundaryLayers admin={shownAdminBoundaries} site={shownSiteBoundaries} />");
    expect(src.match(/parseBoundaryGeometry\(/g)?.length).toBe(1); // only the single cached call
  });
  test("outlines arrive in batches, administrative areas before site outlines", () => {
    expect(src).toContain("BOUNDARY_BATCH");
    expect(src.indexOf("const adminNow")).toBeGreaterThan(-1);
    expect(src.indexOf("const adminNow")).toBeLessThan(src.indexOf("const siteNow"));
  });
});

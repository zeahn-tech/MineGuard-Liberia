import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(import.meta.dir, "..", "src", "lib", "backend.ts"), "utf8");

// A person pressing Assign / Move / Remove must see the list change at once, not after a manual refresh.
describe("site team changes refresh the roster immediately", () => {
  for (const name of ["assignSite", "unassignSite", "moveSite"]) {
    test(`${name} tells the live roster to re-read`, () => {
      const start = src.indexOf(`${name}: async`);
      expect(start).toBeGreaterThan(0);
      const body = src.slice(start, src.indexOf("\n    },", start));
      expect(body).toContain("notifyLocalWrite(");
      expect(body).toContain('"site_assignments"');
    });
  }
});

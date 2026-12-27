import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(import.meta.dir, "..", p), "utf8");

describe("Test Data menu entry", () => {
  const layout = read("src/pages/PortalLayout.tsx");
  test("is listed for developers only", () => {
    expect(layout).toMatch(/"\/developer\/test-data".*developerOnly: true/);
    expect(layout).toContain("(!i.developerOnly || isDeveloper === true)");
  });
  test("the screen has a way back", () => {
    expect(read("src/pages/DeveloperTestData.tsx")).toContain('to="/portal"');
  });
});

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appSource } from "./helpers/app-source";

const read = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8");

describe("Summary report is reached from Company Oversight (one fewer menu row)", () => {
  test("the sidebar no longer lists it, and Oversight keeps its row lit on the report page", () => {
    const layout = read("src/pages/PortalLayout.tsx");
    expect(layout).not.toContain('label: "Summary Report"');
    expect(layout).toMatch(/to: "\/portal\/oversight"[^}]*alsoActive: \["\/portal\/reports"\]/);
  });

  test("Oversight offers the Summary report next to Export CSV, and the report links back", () => {
    expect(read("src/pages/Oversight.tsx")).toContain('<Link to="/portal/reports">');
    expect(read("src/pages/Reports.tsx")).toContain('to="/portal/oversight"');
  });

  test("the route still exists, so deep links and the a11y e2e keep working", () => {
    expect(appSource()).toContain('path="reports" element={<Reports />}');
  });
});

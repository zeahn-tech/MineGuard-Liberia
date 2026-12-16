import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { COMPANY_GUIDES, MINISTRY_GUIDES, guidesFor, searchGuides, type HelpGuide } from "../src/lib/help-guides";
import { appSource } from "./helpers/app-source";

const read = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8");
const main = appSource();

function shellRoutes(shell: "portal" | "operate"): string {
  // the routes that sit under the shell's layout in main.tsx
  const start = main.indexOf(shell === "portal" ? "<PortalLayout" : "<OperatorLayout");
  return main.slice(start, start + 9000);
}

describe.each([
  ["ministry", MINISTRY_GUIDES, "src/pages/PortalLayout.tsx", "portal"],
  ["company", COMPANY_GUIDES, "src/pages/operate/OperatorLayout.tsx", "operate"],
] as const)("%s guides stay honest", (_name, guides, layoutFile, shell) => {
  const layout = read(layoutFile);

  test("ids are unique and every guide has steps", () => {
    expect(new Set(guides.map((g) => g.id)).size).toBe(guides.length);
    for (const g of guides) expect(g.steps.length).toBeGreaterThan(0);
  });

  test.each(guides.map((g) => [g.id, g] as [string, HelpGuide]))("%s: the menu label and the route both exist", (_id, g) => {
    if (g.to === "/help/report") {
      expect(main).toContain('path="/help/report"');
      return;
    }
    expect(layout).toContain(`label: "${g.menu}"`);
    expect(g.to.startsWith(`/${shell}/`)).toBe(true);
    const sub = g.to.slice(`/${shell}/`.length);
    expect(shellRoutes(shell)).toContain(`path="${sub}"`);
  });
});

describe("search and routing", () => {
  test("an empty query keeps everything; a word matches titles, menu labels and steps", () => {
    expect(searchGuides(MINISTRY_GUIDES, "  ").length).toBe(MINISTRY_GUIDES.length);
    expect(searchGuides(COMPANY_GUIDES, "INCIDENT").map((g) => g.id)).toContain("incident");
    expect(searchGuides(COMPANY_GUIDES, "authenticator").map((g) => g.id)).toEqual(["security"]);
    expect(searchGuides(COMPANY_GUIDES, "zzzz")).toEqual([]);
  });

  test("each shell gets its own guides, and the help page is routed and linked in both shells", () => {
    expect(guidesFor("ministry")).toBe(MINISTRY_GUIDES);
    expect(guidesFor("company")).toBe(COMPANY_GUIDES);
    expect(main.match(/path="help" element=\{<HelpCentre \/>\}/g)?.length).toBe(2);
    expect(read("src/pages/PortalLayout.tsx")).toContain('to: "/portal/help"');
    expect(read("src/pages/operate/OperatorLayout.tsx")).toContain('to: "/operate/help"');
  });

  test("the guides never claim the Ministry can raise emergencies or change an incident's status", () => {
    const text = JSON.stringify(MINISTRY_GUIDES);
    expect(text).toContain("cannot raise one");
    expect(text).toContain("only that company's administrator changes");
  });
});

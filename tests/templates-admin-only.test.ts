// ---------------------------------------------------------------------------
// TEMPLATES ARE ADMIN-ONLY IN THE UI — only an administrator creates, edits and
// publishes inspection templates (database: migration 0078). Inspectors and
// supervisors must not be shown the template pages: no sidebar item, no route,
// and no dead "Go to Templates" link. Source contracts, like the rest of this
// suite. Routing convenience only — the database remains the access boundary.
// ---------------------------------------------------------------------------

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appSource } from "./helpers/app-source";

const ROOT = join(import.meta.dir, "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

describe("templates are admin-only in the staff portal", () => {
  test("the Templates sidebar item is flagged adminOnly", () => {
    const layout = read("src/pages/PortalLayout.tsx");
    expect(layout).toMatch(/to: "\/portal\/templates"[^}]*adminOnly: true/);
  });

  test("every template route is wrapped in RequireAdmin", () => {
    const main = appSource();
    for (const path of ["templates", "templates/new", "templates/:templateId"]) {
      const line = main.split("\n").find((l) => l.includes(`path="${path}"`));
      expect(line).toBeDefined();
      expect(line).toContain("<RequireAdmin>");
    }
  });

  test("RequireAdmin sends non-admins back to the portal home", () => {
    const src = read("src/components/RequireAuth.tsx");
    const body = src.slice(src.indexOf("export function RequireAdmin"));
    expect(body).toContain("ROLES.ADMIN");
    expect(body.slice(0, 600)).toContain('<Navigate to="/portal" replace />');
  });

  test("the Inspections empty state only links to Templates for administrators", () => {
    const src = read("src/pages/Inspections.tsx");
    expect(src).toMatch(/user\?\.role === ROLES\.ADMIN\s*\?\s*\{ label: "Go to Templates"/);
  });
});

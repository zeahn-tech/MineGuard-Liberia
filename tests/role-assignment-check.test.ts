import { describe, expect, test } from "bun:test";
import { checkRoleAssignment } from "../src/lib/role-assignment";

const base = { email: "officer@example.gov", role: "inspector", scope: "national", county: "", selfEmail: "me@example.gov" };

describe("checkRoleAssignment", () => {
  test("trims and lower-cases the email (phone keyboards add a trailing space)", () => {
    const r = checkRoleAssignment({ ...base, email: "  Officer@Example.GOV " });
    expect(r.ok).toBe(true);
    expect(r.email).toBe("officer@example.gov");
  });
  test("rejects an empty or malformed email", () => {
    expect(checkRoleAssignment({ ...base, email: "" }).problems.email).toBeTruthy();
    expect(checkRoleAssignment({ ...base, email: "not-an-email" }).problems.email).toBeTruthy();
  });
  test("county scope needs a real county and returns the canonical spelling", () => {
    expect(checkRoleAssignment({ ...base, scope: "county", county: "" }).problems.county).toBeTruthy();
    expect(checkRoleAssignment({ ...base, scope: "county", county: "Atlantis" }).problems.county).toBeTruthy();
    const ok = checkRoleAssignment({ ...base, scope: "county", county: " nimba " });
    expect(ok.ok).toBe(true);
    expect(ok.county).toBe("Nimba");
    expect(ok.scope).toBe("county");
  });
  test("national scope sends no county", () => {
    const r = checkRoleAssignment({ ...base, county: "Nimba" });
    expect(r.scope).toBe("national");
    expect(r.county).toBeUndefined();
  });
  test("a registrar is always national, whatever scope was left selected", () => {
    const r = checkRoleAssignment({ ...base, role: "registrar", scope: "county", county: "" });
    expect(r.ok).toBe(true);
    expect(r.scope).toBe("national");
  });
  test("an administrator cannot lower their own role, but can re-assign admin to themselves", () => {
    expect(checkRoleAssignment({ ...base, email: "ME@example.gov" }).problems.self).toBeTruthy();
    expect(checkRoleAssignment({ ...base, email: "me@example.gov", role: "admin" }).problems.self).toBeUndefined();
  });
  test("an administrator is always national", () => {
    expect(checkRoleAssignment({ ...base, role: "admin", scope: "county" }).scope).toBe("national");
  });
  test("site scope needs at least one site and sends them without duplicates", () => {
    expect(checkRoleAssignment({ ...base, scope: "site" }).problems.sites).toBeTruthy();
    const r = checkRoleAssignment({ ...base, scope: "site", siteIds: ["a", "b", "a"] });
    expect(r.ok).toBe(true);
    expect(r.siteIds).toEqual(["a", "b"]);
    expect(checkRoleAssignment({ ...base, county: "Nimba", siteIds: ["a"] }).siteIds).toEqual([]);
  });
  test("an unknown scope falls back to national instead of being sent", () => {
    expect(checkRoleAssignment({ ...base, scope: "galaxy" }).scope).toBe("national");
  });
});

// The site picker once keyed rows on `s.id`, but sites are returned as `_id`: every row shared the key `undefined`,
// so ticking one ticked them all. Keep the picker on `_id`.
import { readFileSync } from "node:fs";
import { join } from "node:path";
describe("the site picker keys rows on _id", () => {
  test("PortalLayout never reads a site's .id", () => {
    const src = readFileSync(join(import.meta.dir, "..", "src", "pages", "PortalLayout.tsx"), "utf8");
    const picker = src.slice(src.indexOf("Sites this person covers"), src.indexOf("roleCheck.problems.self &&"));
    expect(picker).toContain("s._id");
    expect(picker).not.toMatch(/\bs\.id\b/);
  });
});

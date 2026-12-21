// Licence correction (registrar / administrator): the client mirrors the database rules for instant feedback, and the
// dialog can only ever call the existing reason-required function. The database stays the authority (migration 0065).
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CORRECTION_REASON_MIN, correctionProblems } from "../src/lib/licence";

const read = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8");

describe("correctionProblems", () => {
  test("a good new number and a reason of 5+ characters is accepted", () => {
    expect(correctionProblems("MEL 2111/16", "GOL 2111/16", "typing error")).toEqual({});
  });

  test("the same number is refused, however it is spaced, cased or hyphenated", () => {
    expect(correctionProblems("GOL 2111/16", "gol-2111/16", "typing error").number).toBe("That is already the number on record.");
    expect(correctionProblems("GOL 2111/16", "GOL2111/16", "typing error").number).toBeDefined();
  });

  test("empty, cadastre, category and malformed numbers are refused with the same wording as a first entry", () => {
    expect(correctionProblems("GOL 2111/16", "", "typing error").number).toBe("Enter the Ministry licence number.");
    expect(correctionProblems("GOL 2111/16", "APL-12345", "typing error").number).toContain("cadastre");
    expect(correctionProblems("GOL 2111/16", "CLC-12345", "typing error").number).toContain("category");
    expect(correctionProblems("GOL 2111/16", "NODIGITS", "typing error").number).toBeDefined();
    expect(correctionProblems("GOL 2111/16", "!!!###$$$ 99", "typing error").number).toBeDefined();
  });

  test("a reason shorter than the database minimum is refused, and the minimum matches the database", () => {
    expect(CORRECTION_REASON_MIN).toBe(5);
    expect(correctionProblems("GOL 2111/16", "GOL 2112/16", "oops").reason).toBeDefined();
    expect(correctionProblems("GOL 2111/16", "GOL 2112/16", "     ").reason).toBeDefined();
    expect(correctionProblems("GOL 2111/16", "GOL 2112/16", "typo!").reason).toBeUndefined();
    expect(read("supabase/migrations/0065_site_code_hardening.sql")).toContain("char_length(v_reason) < 5");
  });
});

describe("the dialog and where it appears", () => {
  const dialog = read("src/components/LicenceCorrection.tsx");
  const companies = read("src/pages/Companies.tsx");
  const backend = read("src/lib/backend.ts");

  test("it saves through the existing setLicence call with a reason, and has no way to clear a number", () => {
    expect(companies).toContain("setLicence({ organizationId: company.id, licenceNumber: next, reason: why })");
    expect(dialog).toContain("onCorrect(next.trim(), reason.trim())");
    expect(dialog).not.toMatch(/licenceNumber:\s*(null|"")/);
    expect(backend).toContain('supabase.rpc("mg_set_company_licence"');
  });

  test("it shows only where a number is on record and the card has actions (not on the read-only company detail page)", () => {
    expect(companies).toContain("showActions && licences?.[company.id] && (");
    expect(read("src/pages/CompanyDetail.tsx")).toContain("showActions={false}");
  });

  test("the person reviews old → new before saving, and the dialog stays open if the database refuses", () => {
    expect(dialog).toContain("Review:");
    expect(dialog).toContain("setServerError(");
    expect(dialog).toContain("if (!busy)");
  });

  test("the database function that backs it needs organizations.write, which only the administrator and registrar hold", () => {
    expect(read("supabase/migrations/0065_site_code_hardening.sql")).toContain("mg_has_permission('organizations.write')");
  });
});

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  LICENCE_WARN_DAYS, companyExpiryNotice, daysUntil, expiryDateProblem, expiryLabel, expiryReasonProblem, expiryState,
} from "../src/lib/licence-expiry";

const read = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8");
const NOW = new Date(2026, 11, 17, 15, 30); // 17 Dec 2026, mid-afternoon: time of day must never shift a calendar date
const plus = (n: number) => { const d = new Date(2026, 11, 17 + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

describe("the 30-day window matches the database", () => {
  test("the constant equals mg_licence_warn_days() in migration 0111", () => {
    expect(LICENCE_WARN_DAYS).toBe(30);
    expect(read("supabase/migrations/0111_licence_expiry.sql")).toContain("select 30 $mg$");
  });

  test("31 days out is valid; 30, today and yesterday are expiring-soon, expiring-soon and expired", () => {
    expect(expiryState(plus(31), NOW)).toBe("valid");
    expect(expiryState(plus(30), NOW)).toBe("expiring_soon");
    expect(expiryState(plus(0), NOW)).toBe("expiring_soon");
    expect(expiryState(plus(-1), NOW)).toBe("expired");
    expect(expiryState(null, NOW)).toBe("none");
    expect(daysUntil(plus(12), NOW)).toBe(12);
  });
});

describe("wording and checks", () => {
  test("list labels", () => {
    expect(expiryLabel(null, NOW)).toBe("Not recorded");
    expect(expiryLabel(plus(12), NOW)).toBe("Expires in 12 days");
    expect(expiryLabel(plus(1), NOW)).toBe("Expires tomorrow");
    expect(expiryLabel(plus(0), NOW)).toBe("Last valid day is today");
    expect(expiryLabel(plus(-1), NOW)).toBe("Expired yesterday");
    expect(expiryLabel(plus(-9), NOW)).toBe("Expired 9 days ago");
    expect(expiryLabel(plus(90), NOW)).toContain("Valid until");
  });

  test("date window and reason rules mirror the database", () => {
    expect(expiryDateProblem("", NOW)).toBeDefined();
    expect(expiryDateProblem("2026-02-31", NOW)).toBeDefined();
    expect(expiryDateProblem(plus(100), NOW)).toBeUndefined();
    expect(expiryDateProblem(plus(-1900), NOW)).toContain("5 years");
    expect(expiryDateProblem(plus(8000), NOW)).toContain("20 years");
    expect(expiryReasonProblem("", false)).toBeUndefined();
    expect(expiryReasonProblem("abc", true)).toBeDefined();
    expect(expiryReasonProblem("renewal certificate received", true)).toBeUndefined();
  });

  test("the company's notice: warning inside the window, blocked once expired, calm otherwise, silent with no date", () => {
    const base = { organizationName: "AgriLib Mining" };
    expect(companyExpiryNotice({ ...base, expiresOn: null, expiryState: "none", expiryDaysLeft: null })).toBeNull();
    expect(companyExpiryNotice({ ...base, expiresOn: plus(90), expiryState: "valid", expiryDaysLeft: 90 })?.tone).toBe("ok");
    const soon = companyExpiryNotice({ ...base, expiresOn: plus(12), expiryState: "expiring_soon", expiryDaysLeft: 12 });
    expect(soon?.tone).toBe("warning");
    expect(soon?.message).toContain("12 days remain");
    expect(companyExpiryNotice({ ...base, expiresOn: plus(-3), expiryState: "expired", expiryDaysLeft: -3 })?.tone).toBe("blocked");
  });
});

describe("the screens", () => {
  test("the register is routed for the Ministry portal and the registrar workspace, and linked in both", () => {
    expect(read("src/routes/staffRoutes.tsx")).toContain('path="licences" element={<LicenceExpiry />}');
    expect(read("src/main.tsx")).toContain('path="licences" element={<LicenceExpiry />}');
    expect(read("src/pages/PortalLayout.tsx")).toMatch(/to: "\/portal\/licences", label: "Licence Expiry"[^}]*reviewerOnly: true/);
    expect(read("src/pages/RegistryLayout.tsx")).toContain('to: "/registry/licences", label: "Licence Expiry"');
  });

  test("the company banner reaches every operator page and the company card shows the date", () => {
    const view = read("src/components/CompanyLicenceNoticeView.tsx");
    expect(view).toContain("company-licence-expiry-banner");
    expect(view).toContain("company-licence-expiry");
    expect(read("src/pages/operate/OperatorLayout.tsx")).toContain('<CompanyLicenceNotice variant="banner"');
  });

  test("the page writes only through the one database function and gates on the three roles", () => {
    const api = read("src/lib/backend.ts");
    expect(api).toContain('supabase.rpc("mg_set_licence_expiry"');
    expect(api).toContain('supabase.rpc("mg_licence_expiry_list")');
    expect(api).toMatch(/requireLicenceExpiryUser[\s\S]{0,400}ROLES\.ADMIN[\s\S]{0,120}ROLES\.REGISTRAR[\s\S]{0,120}ROLES\.SUPERVISOR/);
    expect(read("src/pages/LicenceExpiry.tsx")).not.toMatch(/\.from\("organizations"\)|\.update\(/);
  });
});

// ---------------------------------------------------------------------------
// Print / Save as PDF contract for Safety analytics (docs/28_COMPANY_ANALYTICS.MD §4).
// Source-level guards: the behaviour is the browser's print dialog, so what can regress here is
// the markup that makes the printed page clean.
// ---------------------------------------------------------------------------
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8");
const page = read("src/pages/operate/OperatorAnalytics.tsx");
const layout = read("src/pages/operate/OperatorLayout.tsx");

describe("analytics print layout", () => {
  test("there is a Print / Save as PDF button that opens the browser's print dialog", () => {
    expect(page).toContain("Print / Save as PDF");
    expect(page).toContain("window.print()");
  });
  test("the period picker and export buttons are hidden in print", () => {
    expect(page).toMatch(/className="flex flex-wrap items-center gap-2 print:hidden"/);
  });
  test("the printed page says which period it covers and when it was generated", () => {
    expect(page).toMatch(/hidden text-sm print:block/);
    expect(page).toContain("generated");
  });
  test("panels are not split across pages and section headings stay with their panels", () => {
    expect(page).toContain("print:break-inside-avoid");
    expect(page).toContain("print:break-after-avoid");
  });
  test("the page title becomes the suggested file name while printing, and is restored", () => {
    expect(page).toContain('"beforeprint"');
    expect(page).toContain('"afterprint"');
    expect(page).toMatch(/safety analytics - /);
  });
  test("the company layout already hides its menu, header and footer in print", () => {
    expect(layout).toContain("print:!hidden");
    expect(layout.match(/print:hidden/g)?.length ?? 0).toBeGreaterThanOrEqual(2);
  });
});

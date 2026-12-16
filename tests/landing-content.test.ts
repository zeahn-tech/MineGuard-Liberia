import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { appSource } from "./helpers/app-source";

const read = (f: string) => readFileSync(join(import.meta.dir, "..", f), "utf8");

describe("landing page content matches the app", () => {
  const src = read("src/pages/Landing.tsx");

  test("every audience has a working route that exists in the router", () => {
    const main = appSource();
    for (const to of ["/report", "/voice", "/auth", "/public", "/public/help", "/public/about"]) {
      expect(src).toContain(`"${to}"`);
      expect(main).toContain(`path="${to}"`);
    }
  });

  test("Worker Voice, emergency alerts and analytics are described", () => {
    expect(src).toContain("Worker Voice");
    expect(src).toContain("confidentially to the Ministry");
    expect(src).toContain("Emergency Alerts");
    expect(src).toContain("Safety Analytics");
  });

  test("emergency alerts are never described as certified or sole means", () => {
    expect(src).toContain("supplementary coordination aid");
    expect(src).not.toMatch(/certified|approved for operational use|sole means/i);
  });

  test("no AI or invented-figure claims, and the not-official disclaimer stays", () => {
    expect(src).not.toMatch(/\bAI\b|artificial intelligence/);
    expect(src).toContain("not an official Government");
  });

  test("phones keep the nav links reachable (desktop nav is hidden below lg)", () => {
    expect(src).toMatch(/aria-label="Site sections"[^>]*lg:hidden/);
    expect(src).toMatch(/hidden items-center[^"]*lg:flex/);
  });

  test("the audiences section is anchored below the sticky masthead", () => {
    expect(src).toMatch(/<section id="audiences" className="[^"]*scroll-mt-14/);
  });
});

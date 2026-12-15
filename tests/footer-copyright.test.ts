// Every app footer carries the brand mark + "© <year> MineGuard Liberia. All rights reserved."
import { describe, expect, test } from "bun:test";

const read = (p: string) => Bun.file(new URL(p, import.meta.url)).text();

describe("footer copyright line", () => {
  test("component renders mark, © symbol, product name and rights text", async () => {
    const c = await read("../src/components/CopyrightLine.tsx");
    expect(c).toContain("<BrandMark");
    expect(c).toContain("&copy;");
    expect(c).toContain("LEGAL_PRODUCT");
    expect(c).toContain("All rights reserved.");
    expect(c).toContain("getFullYear()");
  });
  test.each([
    "../src/pages/Landing.tsx",
    "../src/pages/PortalLayout.tsx",
    "../src/pages/RegistryLayout.tsx",
    "../src/pages/operate/OperatorLayout.tsx",
    "../src/components/LegalLayout.tsx",
  ])("%s footer includes it", async (f) => {
    const src = await read(f);
    const footer = src.slice(src.indexOf("<footer"), src.indexOf("</footer>"));
    expect(footer).toContain("<CopyrightLine");
  });
});

describe("app footers match the sign-in footer and carry no disclaimer", () => {
  test.each([
    "../src/pages/PortalLayout.tsx",
    "../src/pages/RegistryLayout.tsx",
    "../src/pages/operate/OperatorLayout.tsx",
  ])("%s footer uses the sign-in footer background and no disclaimer text", async (f) => {
    const src = await read(f);
    const footer = src.slice(src.indexOf("<footer"), src.indexOf("</footer>"));
    expect(footer).toContain("bg-muted");
    expect(footer).not.toMatch(/not an official|government adoption|government-ready/i);
  });
  test("the sign-in footer uses the same bg-muted token", async () => {
    const auth = await read("../src/pages/Auth.tsx");
    expect(auth).toMatch(/border-t border-border bg-muted/);
  });
  test("the landing page keeps its disclaimer", async () => {
    const landing = await read("../src/pages/Landing.tsx");
    expect(landing).toMatch(/not an official Government/i);
    expect(landing).toMatch(/government adoption/i);
  });
});

describe("required location and mineral fields; oversight table alignment", () => {
  test("community report requires district and community", async () => {
    const form = await read("../src/pages/CommunitySubmit.tsx");
    expect(form).toMatch(/label="District" required/);
    expect(form).toMatch(/label="Community" required/);
  });
  test("register-site form requires the mineral type", async () => {
    const sites = await read("../src/pages/Sites.tsx");
    expect(sites).toMatch(/label="Mineral type" required/);
  });
  test("oversight column headings are left-aligned like their cells", async () => {
    const o = await read("../src/pages/Oversight.tsx");
    expect(o).toMatch(/inline-flex items-center gap-1 text-left/);
  });
});

describe("company portal footer matches the Ministry portal footer", () => {
  test("carries the legal links and the same layout classes", async () => {
    const grab = async (f: string) => {
      const src = await Bun.file(f).text();
      return src.slice(src.indexOf("<footer"), src.indexOf("</footer>"));
    };
    const ministry = await grab("src/pages/PortalLayout.tsx");
    const company = await grab("src/pages/operate/OperatorLayout.tsx");
    expect(company).toContain("<LegalLinks");
    for (const cls of ["bg-muted", "px-4 py-4", "md:px-8", "mt-3"]) {
      expect(ministry).toContain(cls);
      expect(company).toContain(cls);
    }
  });
});

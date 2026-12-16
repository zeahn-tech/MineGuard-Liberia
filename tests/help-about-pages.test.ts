// Help + About: public, reachable from the shared navigation and footers, and
// never inventing a contact address.
import { describe, expect, test } from "bun:test";
import { appSource } from "./helpers/app-source";

const read = (p: string) => Bun.file(new URL(p, import.meta.url)).text();

describe("help and about pages", () => {
  test("both are public routes (not behind RequireAuth)", async () => {
    const main = appSource();
    for (const path of ["/public/help", "/public/about"]) {
      const line = main.split("\n").find((l) => l.includes(`path="${path}"`));
      expect(line).toBeDefined();
      expect(line).not.toContain("Require");
    }
  });
  test("linked from the public nav and every legal footer", async () => {
    const shell = await read("../src/components/PublicShell.tsx");
    const legal = await read("../src/components/LegalLayout.tsx");
    for (const to of ["/public/help", "/public/about"]) {
      expect(shell).toContain(`"${to}"`);
      expect(legal).toContain(`"${to}"`);
    }
  });
  test("pages use the shared contact line and keep the not-official disclaimer", async () => {
    const help = await read("../src/pages/public/PublicHelp.tsx");
    const about = await read("../src/pages/public/PublicAbout.tsx");
    expect(help).toContain("<ContactLine");
    expect(about).toContain("<ContactLine");
    expect(about).toContain("not an official Government of Liberia system");
    expect(`${help}${about}`).not.toMatch(/mailto:|@[a-z0-9-]+\.[a-z]{2,}/i);
  });
});

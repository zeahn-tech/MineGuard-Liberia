// Every download answers the click, so generated files are handed out in one place only.
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const SRC = join(import.meta.dir, "..", "src");

describe("file downloads", () => {
  test("no screen builds its own download link", () => {
    const own = (readdirSync(SRC, { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && /\.download = |download: name/.test(readFileSync(join(SRC, f), "utf8")))
      .map((f) => f.replace(/\\/g, "/"));
    // signed-link.ts opens server-signed URLs, not files made in the page.
    expect(own.sort()).toEqual(["lib/deliver-file.ts", "lib/signed-link.ts"]);
  });
});

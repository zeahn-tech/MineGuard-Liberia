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

describe("phone sharing", () => {
  test("the shared file has a bare MIME type and the same content", async () => {
    const { shareable } = await import("../src/lib/deliver-file");
    const out = shareable(new File(["a,b\n1,2\n"], "x.csv", { type: "text/csv;charset=utf-8" }));
    expect(out.type.startsWith("text/csv")).toBe(true);
    expect(out.name).toBe("x.csv");
    expect(await out.text()).toBe("a,b\n1,2\n");
  });
});

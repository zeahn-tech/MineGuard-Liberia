import { describe, expect, test } from "bun:test";
import { screenshotProblem } from "../src/lib/help-screenshot";

describe("screenshotProblem", () => {
  test("accepts PNG, JPEG and WebP up to 5 MB", () => {
    for (const type of ["image/png", "image/jpeg", "image/webp"]) {
      expect(screenshotProblem({ type, size: 5 * 1024 * 1024 })).toBeUndefined();
    }
  });
  test("refuses other types (SVG, HTML, PDF) and oversize files", () => {
    for (const type of ["image/svg+xml", "text/html", "application/pdf", ""]) {
      expect(screenshotProblem({ type, size: 1000 })).toMatch(/PNG, JPEG or WebP/);
    }
    expect(screenshotProblem({ type: "image/png", size: 5 * 1024 * 1024 + 1 })).toMatch(/larger than 5 MB/);
  });
});

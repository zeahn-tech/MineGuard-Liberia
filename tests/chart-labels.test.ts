import { describe, expect, test } from "bun:test";
import { wrapLabel } from "../src/lib/chart-labels";

describe("wrapLabel", () => {
  test("splits a two-word label so neighbours do not touch", () => {
    expect(wrapLabel("Awaiting review")).toEqual(["Awaiting", "review"]);
  });
  test("keeps a short label on one line", () => {
    expect(wrapLabel("Approved")).toEqual(["Approved"]);
  });
  test("never returns more than three lines and marks the cut", () => {
    const out = wrapLabel("Grand Cape Mount County Extra Words Here");
    expect(out.length).toBeLessThanOrEqual(3);
    expect(out[out.length - 1].endsWith("…")).toBe(true);
  });
  test("shortens one very long word", () => {
    expect(wrapLabel("Supercalifragilistic")[0].endsWith("…")).toBe(true);
  });
  test("handles empty input", () => {
    expect(wrapLabel("")).toEqual([]);
  });
});

import { describe, expect, test } from "bun:test";
import { communityStatusRows, envAlertBars, sharePct } from "../src/lib/admin-charts";

describe("command center chart data", () => {
  test("environmental alerts count only unresolved measured or verified observations", () => {
    const o = (category: string, status: string, verification: string) => ({ category, status, verification });
    const r = envAlertBars([
      o("water_pollution", "open", "measured"),
      o("water_pollution", "monitoring", "verified"),
      o("water_pollution", "resolved", "measured"),
      o("river_disturbance", "open", "observed"),
      o("river_disturbance", "open", "alleged"),
      o("air", "open", "verified"),
    ]);
    expect(r).toEqual([{ label: "Water pollution", value: 2 }, { label: "Air", value: 1 }]);
    expect(r.reduce((n, x) => n + x.value, 0)).toBe(3);
  });

  test("community statuses stay in workflow order, keep zeros and append unknown statuses", () => {
    const r = communityStatusRows([{ status: "verified" }, { status: "submitted" }, { status: "submitted" }, { status: "mystery" }]);
    expect(r.map((x) => x.key)).toEqual(["submitted", "under_review", "verified", "referred", "dismissed", "mystery"]);
    expect(r.map((x) => x.value)).toEqual([2, 0, 1, 0, 0, 1]);
    expect(r[1].label).toBe("Under review");
  });

  test("share is a rounded whole percent and safe on an empty total", () => {
    expect(sharePct(1, 3)).toBe(33);
    expect(sharePct(2, 3)).toBe(67);
    expect(sharePct(5, 0)).toBe(0);
  });
});

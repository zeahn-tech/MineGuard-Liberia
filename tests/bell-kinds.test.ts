import { expect, test } from "bun:test";
import { isBellKind } from "../src/lib/bell-kinds";

test("the bell shows JSA review notices and keeps the earlier kinds", () => {
  for (const k of ["jsa_review", "org_role", "inspection_decision", "export_ready"]) expect(isBellKind(k)).toBe(true);
  expect(isBellKind("report_status")).toBe(false);
});

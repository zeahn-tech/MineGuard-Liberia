// Regression: on a phone the "This device" row of the push card squeezed its text into a thin column
// beside the "Allow notifications on this device" button (a wrapping flex row with a flex-1 paragraph), and
// only looked right when the button was absent. The row now stacks on small screens.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(join(import.meta.dir, "..", "src", "components", "notifications", "GeneralPushCard.tsx"), "utf8");
const row = src.match(/<div className="([^"]*)" role="group" aria-label="This device">/)?.[1] ?? "";
const para = src.match(/<p className="([^"]*)" aria-live="polite">/)?.[1] ?? "";
const button = src.match(/<Button size="sm" variant="outline" className="([^"]*)" onClick=\{\(\) => void allow\(\)\}/)?.[1] ?? "";

describe("push card: device row layout on phones", () => {
  test("the row stacks on small screens and goes side by side only from sm up", () => {
    expect(row).toContain("flex-col");
    expect(row).toContain("sm:flex-row");
    expect(row).not.toContain("flex-wrap");
  });
  test("the text takes the full width on phones (flex-1 only from sm up)", () => {
    expect(para).toContain("min-w-0");
    expect(para).toContain("sm:flex-1");
    expect(para.split(/\s+/)).not.toContain("flex-1");
  });
  test("the button is full width on phones and its long label may wrap", () => {
    expect(button).toContain("w-full");
    expect(button).toContain("whitespace-normal");
    expect(button).toContain("sm:w-auto");
  });
});

// The device-level push switch silences ALL push on that device (emergency, Worker Voice and general share one
// browser subscription). Both cards must say so plainly, and the button must not read as emergency-only.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(import.meta.dir, "..", "src", "components", p), "utf8");
const emergency = read("emergency/PushSetupCard.tsx");
const general = read("notifications/GeneralPushCard.tsx");

describe("device push switch wording", () => {
  test("the Emergency alerts card names itself and its button for ALL push notifications", () => {
    expect(emergency).toContain("Push notifications on this device");
    expect(emergency).not.toContain("Emergency notifications on this device");
    expect(emergency).toContain("Turn off all push notifications");
    expect(emergency).toMatch(/every<\/strong> push notification on this device/);
  });
  test("it says what is NOT affected: the choices, other devices and the bell", () => {
    expect(emergency).toContain("Your notification choices are kept");
    expect(emergency).toContain("other devices are not affected");
    expect(emergency).toContain("notification bell");
  });
  test("the profile card points at the same button by its real name", () => {
    expect(general).toContain("Turn off all push notifications");
    expect(general).toContain("emergency alerts included");
  });
});

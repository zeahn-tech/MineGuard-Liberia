// Client side of 0116: a second-factor refusal from the server must never park queued field work as dead.
import { describe, expect, test } from "bun:test";
import { classifyFailure } from "../src/lib/offline-retry";

describe("classifyFailure — second-factor refusal", () => {
  test("insufficient_aal (HTTP 403 from the pre-request hook) is retryable, not permanent", () => {
    expect(classifyFailure(new Error("insufficient_aal: this account uses two-factor sign-in")).kind).toBe("retryable");
    expect(classifyFailure(new Error('{"statusCode":403,"message":"insufficient_aal"}')).kind).toBe("retryable");
    expect(classifyFailure(new Error("MFA_REQUIRED")).kind).toBe("retryable");
  });

  test("an ordinary permission refusal is still permanent", () => {
    expect(classifyFailure(new Error("FORBIDDEN")).kind).toBe("permanent");
    expect(classifyFailure(new Error('{"statusCode":403,"message":"nope"}')).kind).toBe("permanent");
  });
});

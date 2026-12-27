// Sign-in accepts a code from any enrolled authenticator, so a spare works when the first device is lost.
import { describe, expect, test } from "bun:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { __testSetSupabaseClient, mfaSignInVerify } from "@/lib/supabase";

function fake(accepting: string | null) {
  const tried: string[] = [];
  const factor = (id: string) => ({ id, factor_type: "totp", status: "verified", friendly_name: id, created_at: null });
  __testSetSupabaseClient({
    auth: {
      mfa: {
        listFactors: async () => ({ data: { totp: [factor("phone"), factor("spare")] }, error: null }),
        challenge: async ({ factorId }: { factorId: string }) => ({ data: { id: `c-${factorId}` }, error: null }),
        verify: async ({ factorId }: { factorId: string }) => {
          tried.push(factorId);
          return { error: factorId === accepting ? null : { message: "Invalid TOTP code entered", code: "mfa_verification_failed" } };
        },
      },
    },
  } as unknown as SupabaseClient);
  return tried;
}

describe("second-factor sign-in with a spare", () => {
  test("a code from the first authenticator is checked once", async () => {
    const tried = fake("phone");
    await mfaSignInVerify("123456");
    expect(tried).toEqual(["phone"]);
  });
  test("a code from the spare is accepted", async () => {
    const tried = fake("spare");
    await mfaSignInVerify("123456");
    expect(tried).toEqual(["phone", "spare"]);
  });
  test("a wrong code is still refused", async () => {
    fake(null);
    await expect(mfaSignInVerify("000000")).rejects.toThrow("MFA_INVALID_CODE");
  });
});

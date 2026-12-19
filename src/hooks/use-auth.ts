import {
  api,
  signInEmail,
  signInGuest,
  signOut as signOutNow,
  signUpEmail,
} from "@/lib/backend";
import { runSignOutFlow } from "@/lib/sign-out-flow";
import { useIsAuthenticated, useQuery } from "@/lib/backend-react";

export function useAuth() {
  const { isLoading: isAuthLoading, isAuthenticated, isGuest } = useIsAuthenticated();
  // Pass the stable query-factory reference (NOT an inline wrapper) so the
  // shared query cache can key it and share one subscription across all
  // components that read the current profile.
  const user = useQuery(api.users.currentUser);

  // undefined until profile loads; null profile = signed in but no doc.
  const isLoading = isAuthLoading || (isAuthenticated && user === undefined);

  return {
    isLoading,
    /** The stored session has been read (the profile may still be loading). With server-side two-factor
     *  enforcement a password-only session of an MFA account cannot read its profile, so the sign-in
     *  code step must not wait for the profile. */
    isSessionLoading: isAuthLoading,
    isAuthenticated,
    /** Anonymous guest session: signed in for data access, but not a person with an account. */
    isGuest,
    user,
    signIn: async (
      _provider: string,
      emailOrOpts?:
        | string
        | { email: string; password: string; name?: string },
      _maybePassword?: string,
    ) => {
      // Convex-style call signature is not used by the new auth page; kept
      // flexible so legacy call sites compile.
      if (typeof emailOrOpts === "object" && emailOrOpts !== null) {
        if (emailOrOpts.email && emailOrOpts.password) {
          return signInEmail(emailOrOpts.email, emailOrOpts.password);
        }
        return signInGuest();
      }
      return signInGuest();
    },
    signInEmail,
    signUpEmail,
    signInGuest,
    /** Asks first when signing out would silently stop push alerts on this device. Resolves false if the person cancelled. */
    signOut: () => runSignOutFlow(signOutNow),
    /** Signs out without any prompt (mid-sign-in flows such as cancelling MFA or a password reset). */
    signOutNow,
  };
}

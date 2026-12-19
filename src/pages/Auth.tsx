import { LegalLinks } from "@/components/LegalLayout";
import { BrandMark } from "@/components/BrandMark";
import { CopyrightLine } from "@/components/CopyrightLine";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/ui/tabs";

import { useAuth } from "@/hooks/use-auth";
import { useRecoveryState } from "@/hooks/use-recovery";
import { clearRecovery, dismissRecoveryLinkError } from "@/lib/recovery";
import { clearSignedOutNotice, peekSignedOutNotice, signedOutCopy } from "@/lib/session-expiry";
import {
  ensureProfileDoc,
  mfaAal,
  mfaSignInVerify,
  resetPasswordEmail,
  signInEmailMfaAware,
  updatePassword,
} from "@/lib/backend";
import { ArrowRight, KeyRound, Loader2, Mail, ShieldCheck, UserX } from "lucide-react";
import { Suspense, useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { FieldError } from "@/components/ui/field";
import { confirmProblem, focusField, passwordProblem } from "@/lib/validation";
import { authFailure } from "@/lib/auth-errors";

interface AuthProps {
  redirectAfterAuth?: string;
}

function resolveRedirectAfterAuth(
  returnTo: string | null,
  fallback = "/portal",
  role?: string | null,
) {
  if (returnTo?.startsWith("/") && !returnTo.startsWith("//")) {
    return returnTo;
  }
  // No explicit returnTo: land each identity in its OWN section (§20).
  if (role === "operator") return "/operate";
  if (role === "registrar") return "/registry";
  return fallback;
}

function Auth({ redirectAfterAuth }: AuthProps = {}) {
  const {
    isLoading: authLoading,
    isSessionLoading,
    isAuthenticated,
    isGuest,
    user,
    signUpEmail,
    signInGuest,
    signOutNow: signOut, // mid-sign-in flows (cancel MFA / password reset): never prompt about push
  } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const redirect = resolveRedirectAfterAuth(
    searchParams.get("returnTo"),
    redirectAfterAuth,
    user?.role ?? null,
  );
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  // Controlled so a sign-in failure can offer a one-tap switch to "Create account".
  const [tab, setTab] = useState<"signin" | "signup">("signin");
  const [offerSignUp, setOfferSignUp] = useState(false);
  // Password problems are shown at the field they belong to, per form.
  const [resetErrors, setResetErrors] = useState<{ password?: string; confirm?: string }>({});
  const [signUpErrors, setSignUpErrors] = useState<{ password?: string; confirm?: string }>({});
  // Why the person is here again, when the app (not they) ended the session.
  // Read purely, cleared once shown, so a refresh does not repeat it.
  const [signedOut] = useState(peekSignedOutNotice);
  useEffect(() => {
    if (signedOut) clearSignedOutNotice();
  }, [signedOut]);

  // Password-recovery mode (deep link from the recovery email) and the
  // "forgot password" request panel are part of this page — Gap #4.
  // The recovery link signs the person in; src/lib/recovery.ts remembers that
  // this session is a RECOVERY one, which is what puts us on the set-password
  // panel (and keeps the "already signed in → go to the portal" redirect from
  // swallowing it).
  const recovery = useRecoveryState();
  const isRecovery = recovery.pending;
  const [showForgot, setShowForgot] = useState(false);
  const [forgotSent, setForgotSent] = useState(false);

  // MFA challenge state: after a password sign-in on an MFA-enrolled account.
  const [mfaRequired, setMfaRequired] = useState(false);
  const [mfaCode, setMfaCode] = useState("");
  const [mfaBusy, setMfaBusy] = useState(false);
  const [mfaError, setMfaError] = useState<string | null>(null);

  // Does this session still owe the second factor? Decided from the session alone (never waits for the
  // profile, which the database withholds from a password-only session of an MFA account).
  const [stepUp, setStepUp] = useState<"unknown" | "needed" | "clear">("unknown");
  useEffect(() => {
    if (isSessionLoading || !isAuthenticated || isGuest || isRecovery) return;
    let cancelled = false;
    mfaAal()
      .then((aal) => {
        if (cancelled) return;
        const needed = aal.next === "aal2" && aal.current !== "aal2";
        setStepUp(needed ? "needed" : "clear");
        if (needed) setMfaRequired(true);
      })
      .catch(() => {
        // The level is read from the local session; a failure is not a reason to strand the person.
        // The database still decides what the session may do.
        if (!cancelled) setStepUp("clear");
      });
    return () => {
      cancelled = true;
    };
  }, [isSessionLoading, isAuthenticated, isGuest, isRecovery, mfaRequired]);

  useEffect(() => {
    // A guest is an anonymous session, not a signed-in person: keep them on this screen so they can
    // sign in or create an account. Only a real account is sent on to its workspace, and only once the
    // second factor (when the account has one) has been proven.
    if (authLoading || !isAuthenticated || isGuest || isRecovery) return;
    if (mfaRequired || stepUp !== "clear") return;
    navigate(redirect);
  }, [authLoading, isAuthenticated, isGuest, isRecovery, mfaRequired, stepUp, navigate, redirect]);

  // An expired / already-used link lands here with the reason; the "request a
  // new link" panel opens by itself so the next step is obvious.
  const forgotOpen = showForgot || recovery.linkError !== null;

  // Auth errors arrive as plain-message Errors from the Supabase layer
  // (src/lib/backend.ts authErrorMessage) — match on message text.
  const authMessage = (err: unknown, fallback: string) => {
    const msg = err instanceof Error ? err.message : "";
    // Credentials / closed account / sign-in service failure: shared, tested copy.
    const failure = authFailure(msg);
    if (failure) return failure.message;
    if (msg.includes("RECOVERY_EXPIRED"))
      return "Your reset link has expired. Request a new one to continue.";
    if (msg.includes("SAME_PASSWORD"))
      return "Choose a password you have not used before.";
    if (msg.includes("MFA_REQUIRED"))
      return "This account uses two-factor sign-in. Sign in normally, then change your password from Security.";
    if (msg.includes("WEAK_PASSWORD"))
      return "Password is too weak (use at least 6 characters).";
    if (msg.includes("EMAIL_IN_USE"))
      return "An account already exists with that email — sign in instead.";
    if (msg.includes("EMAIL_NOT_CONFIRMED"))
      return "Email not confirmed yet. Check your inbox.";
    if (msg.includes("EMAIL_RATE_LIMIT"))
      return "The email service has reached its sending limit. Wait an hour and try again, or ask the administrator to confirm your account.";
    if (msg.includes("TOO_MANY_ATTEMPTS"))
      return "Too many attempts — please wait a moment and try again.";
    if (msg.includes("already exists"))
      return "An account already exists with that email — sign in instead.";
    if (msg.includes("too weak"))
      return "Password is too weak (use at least 6 characters).";
    if (msg.includes("Too many attempts") || msg.includes("rate limit"))
      return "Too many attempts — please wait a moment and try again.";
    if (msg.includes("Email not confirmed"))
      return "Email not confirmed yet. Check your inbox.";
    if (msg.includes("CONFIRM_EMAIL:"))
      return msg.replace("CONFIRM_EMAIL: ", "");
    if (msg.includes("ANON_DISABLED:"))
      return "Guest sign-in is not enabled for this project.";
    return fallback;
  };

  const handleSignIn = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsLoading(true);
    setError(null);
    setOfferSignUp(false);
    setStepUp("unknown"); // a new session: never reuse the previous one's second-factor result
    const fd = new FormData(event.currentTarget);
    try {
      const { mfaRequired: needsMfa } = await signInEmailMfaAware(
        String(fd.get("email") ?? "").trim(),
        String(fd.get("password") ?? ""),
      );
      if (needsMfa) {
        setMfaRequired(true);
        setIsLoading(false);
        return; // the authenticator-code step completes the sign-in
      }
      navigate(redirect);
    } catch (err) {
      console.error("Sign-in error:", err);
      setError(authMessage(err, "Failed to sign in. Please try again."));
      setOfferSignUp(Boolean(authFailure(err instanceof Error ? err.message : "")?.offerSignUp));
      setIsLoading(false);
    }
  };

  const handleMfaVerify = async () => {
    setMfaBusy(true);
    setMfaError(null);
    try {
      // Submit the code to the authenticator factor; only an accepted code lifts the session to aal2.
      await mfaSignInVerify(mfaCode);
      await ensureProfileDoc();
      navigate(redirect);
    } catch (err) {
      console.error("MFA verify error:", err);
      const msg = err instanceof Error ? err.message : "";
      setMfaError(
        msg.includes("TOO_MANY_ATTEMPTS")
          ? "Too many attempts — wait a moment and try again."
          : "That code did not verify — try again.",
      );
      setMfaCode("");
      setMfaBusy(false);
    }
  };

  const handleForgot = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsLoading(true);
    setError(null);
    try {
      await resetPasswordEmail(String(new FormData(event.currentTarget).get("email") ?? "").trim());
      dismissRecoveryLinkError();
      setForgotSent(true);
    } catch (err) {
      console.error("Password reset error:", err);
      setError(authMessage(err, "Could not send the reset email."));
    } finally {
      setIsLoading(false);
    }
  };

  const handleNewPassword = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsLoading(true);
    setError(null);
    const fd = new FormData(event.currentTarget);
    const pw = String(fd.get("password") ?? "");
    const pwProblem = passwordProblem(pw);
    const confirmIssue = pwProblem ? undefined : confirmProblem(pw, String(fd.get("confirm") ?? ""));
    if (pwProblem || confirmIssue) {
      setResetErrors({ password: pwProblem, confirm: confirmIssue });
      focusField(pwProblem ? "np-password" : "np-confirm");
      setIsLoading(false);
      return;
    }
    setResetErrors({});
    try {
      await updatePassword(pw); // also releases the pending-recovery hold
      setSearchParams({}, { replace: true });
      setNotice("Password updated — you are signed in.");
      navigate(redirect, { replace: true });
    } catch (err) {
      console.error("Password set error:", err);
      if (err instanceof Error && err.message.includes("RECOVERY_EXPIRED")) {
        // The one-time session is gone: nothing more can be done on this
        // screen, so hand over to "request a new link".
        clearRecovery();
        setSearchParams({}, { replace: true });
        setShowForgot(true);
        setForgotSent(false);
      }
      setError(authMessage(err, "Could not set the new password."));
      setIsLoading(false);
    }
  };

  const cancelRecovery = async () => {
    // Abandon the reset: end the one-time session and return to sign-in.
    setIsLoading(true);
    try {
      await signOut();
    } finally {
      clearRecovery();
      setSearchParams({}, { replace: true });
      setError(null);
      setIsLoading(false);
    }
  };

  const handleSignUp = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setIsLoading(true);
    setError(null);
    setStepUp("unknown");
    const fd = new FormData(event.currentTarget);
    const password = String(fd.get("password") ?? "");
    const pwProblem = passwordProblem(password);
    const confirmIssue = pwProblem ? undefined : confirmProblem(password, String(fd.get("confirm") ?? ""));
    if (pwProblem || confirmIssue) {
      setSignUpErrors({ password: pwProblem, confirm: confirmIssue });
      focusField(pwProblem ? "su-password" : "su-confirm");
      setIsLoading(false);
      return;
    }
    setSignUpErrors({});
    try {
      await signUpEmail(
        String(fd.get("email") ?? "").trim(),
        password,
        String(fd.get("name") ?? "").trim() || undefined,
      );
      navigate(redirect);
    } catch (err) {
      console.error("Sign-up error:", err);
      setError(authMessage(err, "Failed to create the account."));
      setIsLoading(false);
    }
  };

  const handleGuestLogin = async () => {
    setIsLoading(true);
    setError(null);
    try {
      await signInGuest();
      navigate(redirect);
    } catch (err) {
      console.error("Guest login error:", err);
      setError(
        authMessage(err, "Failed to sign in as guest."),
      );
      setIsLoading(false);
    }
  };

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-background paper-grain">
      <main id="main-content" className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto flex min-h-full w-full max-w-md flex-col justify-center px-4 py-8">
          <Link to="/" className="mb-8 flex items-center justify-center gap-2">
            <BrandMark className="size-6" />
            <span className="display text-xl">MineGuard Liberia</span>
          </Link>

          <Card className="paper rounded-none border-border shadow-none">
            {isRecovery ? (
              /* ------------------------------------------------ recovery link landed */
              <form onSubmit={handleNewPassword}>
                <CardHeader className="pb-2 text-center">
                  <p className="kicker">Account recovery</p>
                  <CardTitle role="heading" aria-level={1} className="display mt-1 text-2xl">Set a new password</CardTitle>
                  <CardDescription>
                    Choose a new password for your account. This link works once
                    and is only for setting a new password.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <Input
                    id="np-password"
                    name="password"
                    type="password"
                    placeholder="New password (min. 6 characters)"
                    aria-label="New password"
                    autoComplete="new-password"
                    aria-invalid={resetErrors.password ? true : undefined}
                    aria-describedby={resetErrors.password ? "np-password-error" : undefined}
                    disabled={isLoading}
                    required
                  />
                  {resetErrors.password && <FieldError id="np-password-error">{resetErrors.password}</FieldError>}
                  <Input
                    id="np-confirm"
                    name="confirm"
                    type="password"
                    placeholder="Confirm new password"
                    aria-label="Confirm new password"
                    autoComplete="new-password"
                    aria-invalid={resetErrors.confirm ? true : undefined}
                    aria-describedby={resetErrors.confirm ? "np-confirm-error" : undefined}
                    disabled={isLoading}
                    required
                  />
                  {resetErrors.confirm && <FieldError id="np-confirm-error">{resetErrors.confirm}</FieldError>}
                  {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
                </CardContent>
                <CardFooter className="flex-col gap-2 pt-3">
                  <Button type="submit" className="w-full" disabled={isLoading}>
                    {isLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <KeyRound className="mr-2 h-4 w-4" strokeWidth={1.5} />}
                    Set password and continue
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    onClick={() => void cancelRecovery()}
                    disabled={isLoading}
                  >
                    Cancel and sign out
                  </Button>
                </CardFooter>
              </form>
            ) : mfaRequired ? (
              /* ------------------------------------------------ MFA challenge step */
              <div>
                <CardHeader className="pb-2 text-center">
                  <p className="kicker">Two-factor verification</p>
                  <CardTitle role="heading" aria-level={1} className="display mt-1 text-2xl">Enter authenticator code</CardTitle>
                  <CardDescription>
                    Your account requires a second factor. Enter the 6-digit code
                    from your authenticator app to finish signing in.
                  </CardDescription>
                </CardHeader>
                <CardContent className="space-y-3">
                  <Input
                    value={mfaCode}
                    onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    placeholder="123456"
                    aria-label="6-digit authenticator code"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    disabled={mfaBusy}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && mfaCode.length === 6) void handleMfaVerify();
                    }}
                  />
                  {mfaError && <p className="text-sm text-destructive">{mfaError}</p>}
                </CardContent>
                <CardFooter className="flex-col gap-2 pt-3">
                  <Button
                    className="w-full"
                    disabled={mfaBusy || mfaCode.length !== 6}
                    onClick={() => void handleMfaVerify()}
                  >
                    {mfaBusy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <ShieldCheck className="mr-2 h-4 w-4" strokeWidth={1.5} />}
                    Verify code
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full"
                    onClick={async () => {
                      await signOut();
                      setStepUp("unknown");
                      setMfaRequired(false);
                      setMfaCode("");
                      setMfaError(null);
                    }}
                  >
                    Back to sign-in
                  </Button>
                </CardFooter>
              </div>
            ) : forgotOpen ? (
              /* ------------------------------------------------ forgot-password request */
              <div>
                <CardHeader className="pb-2 text-center">
                  <p className="kicker">Account recovery</p>
                  <CardTitle role="heading" aria-level={1} className="display mt-1 text-2xl">Reset your password</CardTitle>
                  <CardDescription>
                    Enter your account email. If it exists and email delivery is
                    configured for the project, a recovery link is sent.
                  </CardDescription>
                </CardHeader>
                {forgotSent ? (
                  <CardContent className="space-y-3">
                    <p className="text-sm">
                      If an account exists for that address, a recovery email is
                      on its way. Follow its link to set a new password.
                    </p>
                    <Button variant="outline" className="w-full" onClick={() => { dismissRecoveryLinkError(); setShowForgot(false); }}>
                      Back to sign-in
                    </Button>
                  </CardContent>
                ) : (
                  <form onSubmit={handleForgot}>
                    <CardContent className="space-y-3">
                      <div className="relative">
                        <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                      <Input
                        name="email"
                        type="email"
                        placeholder="name@example.gov"
                        aria-label="Email address"
                        className="pl-9"
                        autoComplete="email"
                        disabled={isLoading}
                        required
                      />
                      </div>
                      {(error ?? recovery.linkError?.message) && (
                        <p className="text-sm text-destructive" role="alert">
                          {error ?? recovery.linkError?.message}
                        </p>
                      )}
                    </CardContent>
                    <CardFooter className="flex-col gap-2 pt-3">
                      <Button type="submit" className="w-full" disabled={isLoading}>
                        {isLoading ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Mail className="mr-2 h-4 w-4" strokeWidth={1.5} />}
                        Send recovery email
                      </Button>
                      <Button type="button" variant="outline" className="w-full" onClick={() => { dismissRecoveryLinkError(); setError(null); setShowForgot(false); }}>
                        Back to sign-in
                      </Button>
                    </CardFooter>
                  </form>
                )}
              </div>
            ) : (
            <Tabs value={tab} onValueChange={(v) => { setTab(v as "signin" | "signup"); setError(null); setOfferSignUp(false); }}>
              <CardHeader className="pb-2 text-center">
                <p className="kicker">Authorized personnel</p>
                <CardTitle role="heading" aria-level={1} className="display mt-1 text-2xl">
                  Staff sign-in
                </CardTitle>
                <CardDescription>
                  Accounts are provisioned by the program office. All sign-ins
                  are attributed in the audit trail.
                </CardDescription>
                {signedOut && (
                  <div
                    role="status"
                    className="mt-3 rounded-sm border border-border bg-muted/50 p-3 text-left text-sm"
                  >
                    <p className="font-medium">{signedOutCopy(signedOut).title}</p>
                    <p className="mt-1 text-muted-foreground">{signedOutCopy(signedOut).body}</p>
                  </div>
                )}
              </CardHeader>
              <TabsList className="mx-auto grid w-[calc(100%-3rem)] grid-cols-2">
                <TabsTrigger value="signin">Sign in</TabsTrigger>
                <TabsTrigger value="signup">Create account</TabsTrigger>
              </TabsList>

              <TabsContent value="signin">
                <form onSubmit={handleSignIn}>
                  <CardContent className="space-y-3">
                    <div className="relative">
                      <Mail className="absolute left-3 top-3 h-4 w-4 text-muted-foreground" />
                      <Input
                        name="email"
                        placeholder="name@example.gov"
                        type="email"
                        aria-label="Email address"
                        className="pl-9"
                        autoComplete="email"
                        disabled={isLoading}
                        required
                      />
                    </div>
                    <Input
                      name="password"
                      placeholder="Password"
                      type="password"
                      aria-label="Password"
                      autoComplete="current-password"
                      disabled={isLoading}
                      required
                    />
                    {error && (
                      <p role="alert" className="text-sm text-destructive">{error}</p>
                    )}
                    {error && offerSignUp && (
                      <Button
                        type="button"
                        variant="outline"
                        className="w-full"
                        onClick={() => {
                          setTab("signup");
                          setError(null);
                          setOfferSignUp(false);
                        }}
                      >
                        Create an account
                      </Button>
                    )}
                  </CardContent>
                  <CardFooter className="flex-col gap-2 pt-3">
                    <Button type="submit" className="w-full" disabled={isLoading}>
                      {isLoading ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Signing in…
                        </>
                      ) : (
                        <>
                          Sign in
                          <ArrowRight className="ml-2 h-4 w-4" />
                        </>
                      )}
                    </Button>
                    <Button
                      type="button"
                      variant="link"
                      className="w-full text-xs text-muted-foreground"
                      onClick={() => {
                        setShowForgot(true);
                        setError(null);
                      }}
                      disabled={isLoading}
                    >
                      Forgot your password?
                    </Button>
                    {isGuest ? (
                      <Button asChild variant="outline" className="w-full">
                        <Link to="/public">
                          <UserX className="mr-2 h-4 w-4" />
                          Keep browsing as a guest
                        </Link>
                      </Button>
                    ) : (
                      <Button
                        type="button"
                        variant="outline"
                        className="w-full"
                        onClick={handleGuestLogin}
                        disabled={isLoading}
                      >
                        <UserX className="mr-2 h-4 w-4" />
                        Continue as guest
                      </Button>
                    )}
                  </CardFooter>
                </form>
              </TabsContent>

              <TabsContent value="signup">
                <form onSubmit={handleSignUp}>
                  <CardContent className="space-y-3">
                    <Input
                      name="name"
                      placeholder="Full name"
                      aria-label="Full name"
                      autoComplete="name"
                      disabled={isLoading}
                      required
                    />
                    <Input
                      name="email"
                      placeholder="name@example.gov"
                      type="email"
                      aria-label="Email address"
                      autoComplete="email"
                      disabled={isLoading}
                      required
                    />
                    <Input
                      id="su-password"
                      name="password"
                      placeholder="Password (min. 6 characters)"
                      type="password"
                      aria-label="Password"
                      autoComplete="new-password"
                      aria-invalid={signUpErrors.password ? true : undefined}
                      aria-describedby={signUpErrors.password ? "su-password-error" : undefined}
                      disabled={isLoading}
                      required
                    />
                    {signUpErrors.password && <FieldError id="su-password-error">{signUpErrors.password}</FieldError>}
                    <Input
                      id="su-confirm"
                      name="confirm"
                      placeholder="Confirm password"
                      aria-label="Confirm password"
                      type="password"
                      autoComplete="new-password"
                      aria-invalid={signUpErrors.confirm ? true : undefined}
                      aria-describedby={signUpErrors.confirm ? "su-confirm-error" : undefined}
                      disabled={isLoading}
                      required
                    />
                    {signUpErrors.confirm && <FieldError id="su-confirm-error">{signUpErrors.confirm}</FieldError>}
                    {error && (
                      <p role="alert" className="text-sm text-destructive">{error}</p>
                    )}
                  </CardContent>
                  <CardFooter className="pt-3">
                    <Button type="submit" className="w-full" disabled={isLoading}>
                      {isLoading ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                          Creating account…
                        </>
                      ) : (
                        <>
                          Create account
                          <ArrowRight className="ml-2 h-4 w-4" />
                        </>
                      )}
                    </Button>
                  </CardFooter>
                </form>
              </TabsContent>
            </Tabs>
            )}

          </Card>
        </div>
      </main>
      <div className="shrink-0 border-t border-border bg-muted px-6 py-3 text-center text-[11px] leading-relaxed text-muted-foreground">
        Access is for authorized oversight operations. By continuing you agree to
        our Terms of Use and Privacy Policy.
        {notice ? ` ${notice}` : ""}
        <LegalLinks className="mt-2 justify-center" />
        <CopyrightLine className="mt-4" />
      </div>
    </div>
  );
}

export default function AuthPage(props: AuthProps) {
  return (
    <Suspense>
      <Auth {...props} />
    </Suspense>
  );
}

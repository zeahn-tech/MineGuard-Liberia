import { lazy, Suspense } from "react";
import { Toaster } from "@/components/ui/sonner";
import { RootErrorBoundary } from "@/components/RootErrorBoundary";
import { RecoveryGate } from "@/components/RecoveryGate";
import { RouteLoading } from "@/components/RouteLoading";
import React, { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter, Route, Routes } from "react-router";
import { RequireAuth, RequirePublicAccount, RequireRegistrar } from "@/components/RequireAuth";
import "./index.css";
import { installChunkRecovery } from "@/lib/chunk-recovery";
import { startInstallPrompt } from "@/lib/install-prompt";
import { startNavDiag } from "@/lib/nav-diag";
import { CookieBanner } from "@/components/CookieBanner";
import { InstallBanner } from "@/components/InstallBanner";
import { operatorRoutes } from "@/routes/operatorRoutes";
import { staffRoutes } from "@/routes/staffRoutes";
import {
  AccountHome,
  AuthPage,
  CommunitySubmit,
  CommunityTrack,
  Companies,
  Cookies,
  DeveloperHelpInbox,
  DeveloperTestData,
  EmergencyRedirect,
  HelpCentre,
  Invitation,
  Join,
  Landing,
  LicenceExpiry,
  ScheduledExports,
  MyFeedback,
  MyReports,
  NotFound,
  OperatorSecurity,
  Privacy,
  ProfileSettings,
  PublicAbout,
  PublicGlossary,
  PublicHelp,
  PublicHub,
  PublicNotices,
  PublicSafety,
  RegistryLayout,
  ReportProblem,
  Security,
  Terms,
  VoicePublic,
  VoiceStatus,
} from "@/routes/pages";

installChunkRecovery();
// Listen for the browser's install event right away — it can fire before React renders.
startInstallPrompt();

const SignOutPushPrompt = lazy(() => import("@/components/notifications/SignOutPushPrompt"));
const AppBadgeAuthSync = lazy(() => import("@/components/notifications/AppBadgeAuthSync"));

// ---------------------------------------------------------------------------
// SERVICE WORKER HYGIENE
//  - production: register the offline app shell (relative scope works at any
//    base path, including GitHub Pages project sites).
//  - dev/preview: unregister any previously installed worker and drop its
//    caches, so an earlier session's cache-first worker can never serve stale
//    modules into the preview (a common cause of a blank/broken preview).
// ---------------------------------------------------------------------------
if ("serviceWorker" in navigator) {
  if (import.meta.env.PROD) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("./sw.js").catch(() => {
        /* offline support is progressive enhancement — ignore failures */
      });
    });
  } else {
    navigator.serviceWorker
      .getRegistrations()
      .then((regs) => Promise.all(regs.map((r) => r.unregister())))
      .catch(() => {});
    if ("caches" in window) {
      caches
        .keys()
        .then((keys) => Promise.all(keys.map((k) => caches.delete(k))))
        .catch(() => {});
    }
  }
}

window.addEventListener("load", () => startNavDiag());

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <RootErrorBoundary>
      {/* HashRouter: static hosts (GitHub Pages) serve only index.html;
          hash routing keeps every deep link (/portal, /report, /auth)
          working with zero server-side rewrite configuration. */}
      <HashRouter>
       <RecoveryGate>
        <Suspense fallback={<RouteLoading />}>
          <Routes>
            {/* Public */}
            <Route path="/" element={<Landing />} />
            <Route
              path="/auth"
              element={<AuthPage redirectAfterAuth="/portal" />}
            />
            {/* Phase B: invitee landing — any signed-in account (no role yet). */}
            <Route path="/invitation" element={<Invitation />} />
            <Route path="/join" element={<Join />} />
            <Route path="/emergency/:alertId" element={<EmergencyRedirect />} />
            <Route path="/terms" element={<Terms />} />
            <Route path="/privacy" element={<Privacy />} />
            <Route path="/cookies" element={<Cookies />} />
            <Route path="/report" element={<CommunitySubmit />} />
            <Route path="/report/track" element={<CommunityTrack />} />
            {/* Public User programme (migration 0049): a verified public account's own reports and
                feedback. Routing convenience only; the database is the access boundary. */}
            {/* Public information area (Phase D): approved, published content only; open to everyone. */}
            <Route path="/public" element={<PublicHub />} />
            <Route path="/public/glossary" element={<PublicGlossary />} />
            <Route path="/public/safety" element={<PublicSafety />} />
            <Route path="/public/notices" element={<PublicNotices />} />
            <Route path="/public/help" element={<PublicHelp />} />
            {/* "Report a problem": any signed-in non-guest account; the inbox is developers only (database-enforced) */}
            <Route path="/help/report" element={<ReportProblem />} />
            <Route path="/developer/help" element={<DeveloperHelpInbox />} />
            <Route path="/developer/test-data" element={<RequireAuth><DeveloperTestData /></RequireAuth>} />
            <Route path="/public/about" element={<PublicAbout />} />
            <Route path="/account" element={<RequirePublicAccount><AccountHome /></RequirePublicAccount>} />
            <Route
              path="/account/profile"
              element={<RequirePublicAccount><div className="mx-auto max-w-3xl px-4 py-6 md:px-8 md:py-8"><ProfileSettings /></div></RequirePublicAccount>}
            />
            <Route path="/account/security" element={<RequirePublicAccount><Security /></RequirePublicAccount>} />
            <Route path="/account/reports" element={<RequirePublicAccount><MyReports /></RequirePublicAccount>} />
            <Route path="/account/feedback" element={<RequirePublicAccount><MyFeedback /></RequirePublicAccount>} />
            <Route path="/voice" element={<VoicePublic />} />
            <Route path="/voice/status" element={<VoiceStatus />} />

            {/* COMPANY REGISTRY — the dedicated Ministry registrar's workspace: the
                companies screen only. Gated by RequireRegistrar (routing); the database
                grants the role nothing but company authorization. */}
            <Route
              path="/registry"
              element={
                <RequireRegistrar>
                  <RegistryLayout />
                </RequireRegistrar>
              }
            >
              <Route index element={<Companies />} />
              <Route path="licences" element={<LicenceExpiry />} />
              <Route path="exports" element={<ScheduledExports />} />
              <Route path="help" element={<HelpCentre />} />
              {/* the registrar's own password + authenticator (MFA) settings */}
              <Route path="security" element={<OperatorSecurity />} />
              <Route path="profile" element={<ProfileSettings />} />
            </Route>

            {/* OPERATOR SECTION — a routed section of its own (Priority B
                §20), gated by RequireOperator. Staff identities are
                redirected to the staff portal; nothing staff-only renders
                inside this subtree. */}
            {operatorRoutes}

            {/* Authenticated STAFF portal — gated by RequireStaff so an
                operator account cannot render (or be navigated into) any
                staff-only surface. */}
            {staffRoutes}

            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>
       </RecoveryGate>
       <CookieBanner />
       <InstallBanner />
       <Suspense fallback={null}><AppBadgeAuthSync /></Suspense>
       <Suspense fallback={null}><SignOutPushPrompt /></Suspense>
      </HashRouter>
      <Toaster />
    </RootErrorBoundary>
  </StrictMode>,
);

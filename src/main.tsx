import { lazy, Suspense } from "react";
import { Toaster } from "@/components/ui/sonner";
import { RootErrorBoundary } from "@/components/RootErrorBoundary";
import { RecoveryGate } from "@/components/RecoveryGate";
import { RouteLoading } from "@/components/RouteLoading";
import React, { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { HashRouter, Route, Routes } from "react-router";
import { RequireAdmin, RequirePublicAccount, RequireRegistrar, RequireStaff } from "@/components/RequireAuth";
import "./index.css";
import { installChunkRecovery } from "@/lib/chunk-recovery";
import { startInstallPrompt } from "@/lib/install-prompt";
import { startNavDiag } from "@/lib/nav-diag";
import { CookieBanner } from "@/components/CookieBanner";
import { InstallBanner } from "@/components/InstallBanner";

installChunkRecovery();
// Listen for the browser's install event right away — it can fire before React renders.
startInstallPrompt();

const SignOutPushPrompt = lazy(() => import("@/components/notifications/SignOutPushPrompt"));
const AppBadgeAuthSync = lazy(() => import("@/components/notifications/AppBadgeAuthSync"));
const Landing = lazy(() => import("./pages/Landing.tsx"));
const AuthPage = lazy(() => import("./pages/Auth.tsx"));
const PortalLayout = lazy(() => import("./pages/PortalLayout.tsx"));
const CommandCenter = lazy(() => import("./pages/CommandCenter.tsx"));
const MyReports = lazy(() => import("./pages/account/MyReports.tsx"));
const MyFeedback = lazy(() => import("./pages/account/MyFeedback.tsx"));
const FeedbackInbox = lazy(() => import("./pages/FeedbackInbox.tsx"));
const PublicHub = lazy(() => import("./pages/public/PublicHub.tsx"));
const PublicGlossary = lazy(() => import("./pages/public/PublicGlossary.tsx"));
const PublicSafety = lazy(() => import("./pages/public/PublicSafety.tsx"));
const PublicNotices = lazy(() => import("./pages/public/PublicNotices.tsx"));
const ReportProblem = lazy(() => import("./pages/ReportProblem.tsx"));
const DeveloperHelpInbox = lazy(() => import("./pages/DeveloperHelpInbox.tsx"));
const PublicHelp = lazy(() => import("./pages/public/PublicHelp.tsx"));
const PublicAbout = lazy(() => import("./pages/public/PublicAbout.tsx"));
const AccountHome = lazy(() => import("./pages/account/AccountHome.tsx"));
const ContentAdmin = lazy(() => import("./pages/ContentAdmin.tsx"));
const MinistryNotices = lazy(() => import("./pages/MinistryNotices.tsx"));
const Companies = lazy(() => import("./pages/Companies.tsx"));
const RegistryLayout = lazy(() => import("./pages/RegistryLayout.tsx"));
const CompanyDetail = lazy(() => import("./pages/CompanyDetail.tsx"));
const ProfileSettings = lazy(() => import("./pages/ProfileSettings.tsx"));
const Oversight = lazy(() => import("./pages/Oversight.tsx"));
const AdminUsers = lazy(() => import("./pages/AdminUsers.tsx"));
const SiteRequests = lazy(() => import("./pages/SiteRequests.tsx"));
const OperatorAnalytics = lazy(() => import("./pages/operate/OperatorAnalytics.tsx"));
const OperatorActivity = lazy(() => import("./pages/operate/OperatorActivity.tsx"));
const OperatorNotices = lazy(() => import("./pages/operate/OperatorNotices.tsx"));
const OperatorCompany = lazy(() => import("./pages/operate/OperatorCompany.tsx"));
const OperatorSiteRequests = lazy(() => import("./pages/operate/OperatorSiteRequests.tsx"));
const Invitation = lazy(() => import("./pages/Invitation.tsx"));
const Join = lazy(() => import("./pages/Join.tsx"));
const OperatorTeam = lazy(() => import("./pages/operate/OperatorTeam.tsx"));
const OperatorImport = lazy(() => import("./pages/operate/OperatorImport.tsx"));
const Sites = lazy(() => import("./pages/Sites.tsx"));
const SiteDetail = lazy(() => import("./pages/SiteDetail.tsx"));
const NationalMap = lazy(() => import("./pages/NationalMap.tsx"));
const Inspections = lazy(() => import("./pages/Inspections.tsx"));
const InspectionDetail = lazy(() => import("./pages/InspectionDetail.tsx"));
const Incidents = lazy(() => import("./pages/Incidents.tsx"));
const IncidentDetail = lazy(() => import("./pages/IncidentDetail.tsx"));
const Environment = lazy(() => import("./pages/Environment.tsx"));
const ObservationDetail = lazy(() => import("./pages/ObservationDetail.tsx"));
const Community = lazy(() => import("./pages/Community.tsx"));
const CommunitySubmit = lazy(() => import("./pages/CommunitySubmit.tsx"));
const CommunityTrack = lazy(() => import("./pages/CommunityTrack.tsx"));
const Audit = lazy(() => import("./pages/Audit.tsx"));
const Reports = lazy(() => import("./pages/Reports.tsx"));
const RiskConfig = lazy(() => import("./pages/RiskConfig.tsx"));
const Security = lazy(() => import("./pages/Security.tsx"));
const TemplateList = lazy(() =>
  import("./pages/Templates.tsx").then((m) => ({ default: m.TemplateList })),
);
const TemplateEditor = lazy(() =>
  import("./pages/Templates.tsx").then((m) => ({ default: m.TemplateEditor })),
);
const Boundaries = lazy(() => import("./pages/Boundaries.tsx"));
const Terms = lazy(() => import("./pages/Terms.tsx"));
const Privacy = lazy(() => import("./pages/Privacy.tsx"));
const Cookies = lazy(() => import("./pages/Cookies.tsx"));
const NotFound = lazy(() => import("./pages/NotFound.tsx"));
const OperatorLayout = lazy(() => import("./pages/operate/OperatorLayout.tsx"));
const OperatorOverview = lazy(() => import("./pages/operate/OperatorOverview.tsx"));
const OperatorSites = lazy(() => import("./pages/operate/OperatorSites.tsx").then((m) => ({ default: m.OperatorSites })));
const SiteActionPack = lazy(() => import("./pages/SiteActionPack.tsx"));
const OperatorSiteDetail = lazy(() => import("./pages/operate/OperatorSites.tsx").then((m) => ({ default: m.OperatorSiteDetail })));
const OperatorFindings = lazy(() => import("./pages/operate/OperatorFindings.tsx"));
const CorrectiveActions = lazy(() => import("./pages/CorrectiveActions.tsx"));
const OperatorCorrectiveActions = lazy(() => import("./pages/operate/OperatorCorrectiveActions.tsx"));
const OperatorIncidents = lazy(() => import("./pages/operate/OperatorIncidents.tsx"));
const VoiceReport = lazy(() => import("./pages/voice/VoiceReport.tsx"));
const VoicePublic = lazy(() => import("./pages/voice/VoicePublic.tsx"));
const VoiceStatus = lazy(() => import("./pages/voice/VoiceStatus.tsx"));
const MinistryRequests = lazy(() => import("./pages/voice/MinistryRequests.tsx"));
const VoiceReview = lazy(() => import("./pages/voice/VoiceReview.tsx"));
const MinistryVoiceReview = lazy(() => import("./pages/voice/MinistryVoiceReview.tsx"));
const SafetyGuidance = lazy(() => import("./pages/safety/SafetyGuidance.tsx"));
const JsaPage = lazy(() => import("./pages/safety/JsaPage.tsx"));
const EmergencyConsole = lazy(() => import("./pages/emergency/EmergencyConsole.tsx"));
const EmergencyAlertPage = lazy(() => import("./pages/emergency/EmergencyAlertPage.tsx"));
const EmergencyRedirect = lazy(() => import("./pages/emergency/EmergencyRedirect.tsx"));
const OperatorSecurity = lazy(() => import("./pages/operate/OperatorSecurity.tsx"));
const InspectionsLocal = lazy(() =>
  import("./pages/Inspections.tsx").then((m) => ({
    default: m.LocalInspectionForm,
  })),
);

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
              {/* the registrar's own password + authenticator (MFA) settings */}
              <Route path="security" element={<OperatorSecurity />} />
              <Route path="profile" element={<ProfileSettings />} />
            </Route>

            {/* OPERATOR SECTION — a routed section of its own (Priority B
                §20), gated by RequireOperator. Staff identities are
                redirected to the staff portal; nothing staff-only renders
                inside this subtree. */}
            <Route
              path="/operate"
              element={<OperatorLayout />}
            >
              <Route index element={<OperatorOverview />} />
              <Route path="sites" element={<OperatorSites />} />
              <Route path="sites/:siteId" element={<OperatorSiteDetail />} />
              <Route path="sites/:siteId/action-pack" element={<SiteActionPack />} />
              <Route path="findings" element={<OperatorFindings />} />
              <Route path="corrective-actions" element={<OperatorCorrectiveActions />} />
              <Route path="incidents" element={<OperatorIncidents />} />
              <Route path="emergency" element={<EmergencyConsole />} />
              <Route path="emergency/:alertId" element={<EmergencyAlertPage />} />
              <Route path="safety" element={<SafetyGuidance />} />
              <Route path="jsa" element={<JsaPage />} />
              <Route path="voice" element={<VoiceReport />} />
              <Route path="voice-review" element={<VoiceReview />} />
              <Route path="ministry-requests" element={<MinistryRequests />} />
              <Route path="team" element={<OperatorTeam />} />
              <Route path="company" element={<OperatorCompany />} />
              <Route path="activity" element={<OperatorActivity />} />
              <Route path="notices" element={<OperatorNotices />} />
              <Route path="analytics" element={<OperatorAnalytics />} />
              <Route path="site-requests" element={<OperatorSiteRequests />} />
              {/* The operator shell leaves each page to own its gutter, but the profile page is
                  shared with the admin and registry shells (whose <main> pads it). Give it the
                  same padding here so it looks identical. */}
              <Route
                path="profile"
                element={
                  <div className="px-4 py-6 md:px-8 md:py-8">
                    <ProfileSettings />
                  </div>
                }
              />
              <Route path="import" element={<OperatorImport />} />
              <Route path="security" element={<OperatorSecurity />} />
            </Route>

            {/* Authenticated STAFF portal — gated by RequireStaff so an
                operator account cannot render (or be navigated into) any
                staff-only surface. */}
            <Route
              path="/portal"
              element={
                <RequireStaff>
                  <PortalLayout />
                </RequireStaff>
              }
            >
              <Route index element={<CommandCenter />} />
              <Route path="companies" element={<Companies />} />
              <Route path="site-requests" element={<SiteRequests />} />
              <Route path="oversight" element={<Oversight />} />
              <Route path="corrective-actions" element={<CorrectiveActions />} />
              <Route path="users" element={<AdminUsers />} />
              <Route path="companies/:companyId" element={<CompanyDetail />} />
              <Route path="sites" element={<Sites />} />
              <Route path="sites/:siteId" element={<SiteDetail />} />
              <Route path="sites/:siteId/action-pack" element={<SiteActionPack />} />
              <Route path="map" element={<NationalMap />} />
              <Route path="inspections" element={<Inspections />} />
              {/* Static segment ranks above :inspectionId — must come as a sibling;
                  this is the offline-capable local draft form. */}
              <Route path="inspections/local/:clientRef" element={<InspectionsLocal />} />
              <Route path="inspections/:inspectionId" element={<InspectionDetail />} />
              <Route path="incidents" element={<Incidents />} />
              <Route path="emergency" element={<EmergencyConsole />} />
              <Route path="emergency/:alertId" element={<EmergencyAlertPage />} />
              <Route path="safety" element={<SafetyGuidance />} />
              <Route path="jsa" element={<JsaPage />} />
              <Route path="incidents/:incidentId" element={<IncidentDetail />} />
              <Route path="environment" element={<Environment />} />
              <Route path="environment/:observationId" element={<ObservationDetail />} />
              <Route path="community" element={<Community />} />
              <Route path="feedback" element={<FeedbackInbox />} />
              <Route path="content" element={<ContentAdmin />} />
              <Route path="notices" element={<MinistryNotices />} />
              {/* Worker Voice → Ministry (0050): reviewers only; the database is the access boundary */}
              <Route path="voice-ministry" element={<MinistryVoiceReview />} />
              <Route path="audit" element={<Audit />} />
              <Route path="reports" element={<Reports />} />
              <Route path="risk-config" element={<RiskConfig />} />
              <Route path="boundaries" element={<Boundaries />} />
              <Route path="templates" element={<RequireAdmin><TemplateList /></RequireAdmin>} />
              <Route path="templates/new" element={<RequireAdmin><TemplateEditor /></RequireAdmin>} />
              <Route path="templates/:templateId" element={<RequireAdmin><TemplateEditor /></RequireAdmin>} />
              <Route path="security" element={<Security />} />
              <Route path="profile" element={<ProfileSettings />} />
            </Route>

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

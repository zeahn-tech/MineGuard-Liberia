/**
 * Company-operator portal route tree (/operate/*). Extracted from main.tsx so
 * operator features and staff features stop editing the same lines.
 */
import { Route } from "react-router";
import {
  EmergencyAlertPage,
  EmergencyConsole,
  HelpCentre,
  JsaPage,
  MinistryRequests,
  OperatorActivity,
  OperatorAnalytics,
  OperatorCompany,
  OperatorCorrectiveActions,
  OperatorFindings,
  OperatorImport,
  OperatorIncidents,
  OperatorLayout,
  OperatorNotices,
  OperatorOverview,
  OperatorSecurity,
  OperatorSiteDetail,
  OperatorSiteRequests,
  OperatorSites,
  OperatorTeam,
  ProfileSettings,
  SafetyGuidance,
  SiteActionPack,
  VoiceReport,
  VoiceReview,
} from "./pages";

export const operatorRoutes = (
            <Route
              path="/operate"
              element={<OperatorLayout />}
            >
              <Route index element={<OperatorOverview />} />
              <Route path="sites" element={<OperatorSites />} />
              <Route path="sites/:siteId" element={<OperatorSiteDetail />} />
              <Route path="help" element={<HelpCentre />} />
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
);

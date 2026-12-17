/**
 * Ministry staff portal route tree (/portal/*). Extracted from main.tsx so
 * operator features and staff features stop editing the same lines.
 */
import { Route } from "react-router";
import { RequireAdmin, RequireStaff } from "@/components/RequireAuth";
import {
  AdminUsers,
  Audit,
  Boundaries,
  CommandCenter,
  Community,
  Companies,
  CompanyDetail,
  ContentAdmin,
  CorrectiveActions,
  EmergencyAlertPage,
  EmergencyConsole,
  Environment,
  FeedbackInbox,
  HelpCentre,
  LicenceExpiry,
  ScheduledExports,
  IncidentDetail,
  Incidents,
  InspectionDetail,
  Inspections,
  InspectionsLocal,
  JsaPage,
  MinistryNotices,
  MinistryVoiceReview,
  NationalMap,
  ObservationDetail,
  Oversight,
  PortalLayout,
  ProfileSettings,
  Reports,
  RiskConfig,
  SafetyGuidance,
  Security,
  SiteActionPack,
  SiteDetail,
  SiteRequests,
  Sites,
  TemplateEditor,
  TemplateList,
} from "./pages";

export const staffRoutes = (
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
              <Route path="licences" element={<LicenceExpiry />} />
              <Route path="exports" element={<ScheduledExports />} />
              <Route path="site-requests" element={<SiteRequests />} />
              <Route path="oversight" element={<Oversight />} />
              <Route path="corrective-actions" element={<CorrectiveActions />} />
              <Route path="users" element={<AdminUsers />} />
              <Route path="companies/:companyId" element={<CompanyDetail />} />
              <Route path="sites" element={<Sites />} />
              <Route path="sites/:siteId" element={<SiteDetail />} />
              <Route path="help" element={<HelpCentre />} />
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
);

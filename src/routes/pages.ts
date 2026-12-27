/**
 * Lazy page registry. ONE page per line, kept ALPHABETICAL.
 *
 * Why this file exists: these declarations used to live at the bottom of
 * main.tsx, where every feature branch appended to the same spot and every PR
 * after the first hit a merge conflict. Alphabetical order means two features
 * add lines in different places, so git merges them cleanly. Keep it sorted.
 */
import { lazy } from "react";

export const AccountHome = lazy(() => import("@/pages/account/AccountHome.tsx"));
export const AdminUsers = lazy(() => import("@/pages/AdminUsers.tsx"));
export const Audit = lazy(() => import("@/pages/Audit.tsx"));
export const AuthPage = lazy(() => import("@/pages/Auth.tsx"));
export const Boundaries = lazy(() => import("@/pages/Boundaries.tsx"));
export const CommandCenter = lazy(() => import("@/pages/CommandCenter.tsx"));
export const Community = lazy(() => import("@/pages/Community.tsx"));
export const CommunitySubmit = lazy(() => import("@/pages/CommunitySubmit.tsx"));
export const CommunityTrack = lazy(() => import("@/pages/CommunityTrack.tsx"));
export const Companies = lazy(() => import("@/pages/Companies.tsx"));
export const CompanyDetail = lazy(() => import("@/pages/CompanyDetail.tsx"));
export const ContentAdmin = lazy(() => import("@/pages/ContentAdmin.tsx"));
export const Cookies = lazy(() => import("@/pages/Cookies.tsx"));
export const CorrectiveActions = lazy(() => import("@/pages/CorrectiveActions.tsx"));
export const DeveloperHelpInbox = lazy(() => import("@/pages/DeveloperHelpInbox.tsx"));
export const DeveloperTestData = lazy(() => import("@/pages/DeveloperTestData.tsx"));
export const EmergencyAlertPage = lazy(() => import("@/pages/emergency/EmergencyAlertPage.tsx"));
export const EmergencyConsole = lazy(() => import("@/pages/emergency/EmergencyConsole.tsx"));
export const EmergencyRedirect = lazy(() => import("@/pages/emergency/EmergencyRedirect.tsx"));
export const Environment = lazy(() => import("@/pages/Environment.tsx"));
export const FeedbackInbox = lazy(() => import("@/pages/FeedbackInbox.tsx"));
export const HelpCentre = lazy(() => import("@/pages/HelpCentre.tsx"));
export const IncidentDetail = lazy(() => import("@/pages/IncidentDetail.tsx"));
export const Incidents = lazy(() => import("@/pages/Incidents.tsx"));
export const InspectionDetail = lazy(() => import("@/pages/InspectionDetail.tsx"));
export const Inspections = lazy(() => import("@/pages/Inspections.tsx"));
export const InspectionsLocal = lazy(() =>
  import("@/pages/Inspections.tsx").then((m) => ({
    default: m.LocalInspectionForm,
  })),
);
export const Invitation = lazy(() => import("@/pages/Invitation.tsx"));
export const Join = lazy(() => import("@/pages/Join.tsx"));
export const JsaPage = lazy(() => import("@/pages/safety/JsaPage.tsx"));
export const Landing = lazy(() => import("@/pages/Landing.tsx"));
export const LicenceExpiry = lazy(() => import("@/pages/LicenceExpiry.tsx"));
export const MinistryNotices = lazy(() => import("@/pages/MinistryNotices.tsx"));
export const MinistryRequests = lazy(() => import("@/pages/voice/MinistryRequests.tsx"));
export const MinistryVoiceReview = lazy(() => import("@/pages/voice/MinistryVoiceReview.tsx"));
export const MyFeedback = lazy(() => import("@/pages/account/MyFeedback.tsx"));
export const MyReports = lazy(() => import("@/pages/account/MyReports.tsx"));
export const NationalMap = lazy(() => import("@/pages/NationalMap.tsx"));
export const NotFound = lazy(() => import("@/pages/NotFound.tsx"));
export const ObservationDetail = lazy(() => import("@/pages/ObservationDetail.tsx"));
export const OperatorActivity = lazy(() => import("@/pages/operate/OperatorActivity.tsx"));
export const OperatorAnalytics = lazy(() => import("@/pages/operate/OperatorAnalytics.tsx"));
export const OperatorCompany = lazy(() => import("@/pages/operate/OperatorCompany.tsx"));
export const OperatorCorrectiveActions = lazy(() => import("@/pages/operate/OperatorCorrectiveActions.tsx"));
export const OperatorFindings = lazy(() => import("@/pages/operate/OperatorFindings.tsx"));
export const OperatorImport = lazy(() => import("@/pages/operate/OperatorImport.tsx"));
export const OperatorIncidents = lazy(() => import("@/pages/operate/OperatorIncidents.tsx"));
export const OperatorLayout = lazy(() => import("@/pages/operate/OperatorLayout.tsx"));
export const OperatorNotices = lazy(() => import("@/pages/operate/OperatorNotices.tsx"));
export const OperatorOverview = lazy(() => import("@/pages/operate/OperatorOverview.tsx"));
export const OperatorSecurity = lazy(() => import("@/pages/operate/OperatorSecurity.tsx"));
export const OperatorSiteDetail = lazy(() => import("@/pages/operate/OperatorSites.tsx").then((m) => ({ default: m.OperatorSiteDetail })));
export const OperatorSiteRequests = lazy(() => import("@/pages/operate/OperatorSiteRequests.tsx"));
export const OperatorSites = lazy(() => import("@/pages/operate/OperatorSites.tsx").then((m) => ({ default: m.OperatorSites })));
export const OperatorTeam = lazy(() => import("@/pages/operate/OperatorTeam.tsx"));
export const Oversight = lazy(() => import("@/pages/Oversight.tsx"));
export const PortalLayout = lazy(() => import("@/pages/PortalLayout.tsx"));
export const Privacy = lazy(() => import("@/pages/Privacy.tsx"));
export const ProfileSettings = lazy(() => import("@/pages/ProfileSettings.tsx"));
export const PublicAbout = lazy(() => import("@/pages/public/PublicAbout.tsx"));
export const PublicGlossary = lazy(() => import("@/pages/public/PublicGlossary.tsx"));
export const PublicHelp = lazy(() => import("@/pages/public/PublicHelp.tsx"));
export const PublicHub = lazy(() => import("@/pages/public/PublicHub.tsx"));
export const PublicNotices = lazy(() => import("@/pages/public/PublicNotices.tsx"));
export const PublicSafety = lazy(() => import("@/pages/public/PublicSafety.tsx"));
export const RegistryLayout = lazy(() => import("@/pages/RegistryLayout.tsx"));
export const ReportProblem = lazy(() => import("@/pages/ReportProblem.tsx"));
export const Reports = lazy(() => import("@/pages/Reports.tsx"));
export const RiskConfig = lazy(() => import("@/pages/RiskConfig.tsx"));
export const SafetyGuidance = lazy(() => import("@/pages/safety/SafetyGuidance.tsx"));
export const ScheduledExports = lazy(() => import("@/pages/ScheduledExports.tsx"));
export const Security = lazy(() => import("@/pages/Security.tsx"));
export const SiteActionPack = lazy(() => import("@/pages/SiteActionPack.tsx"));
export const SiteDetail = lazy(() => import("@/pages/SiteDetail.tsx"));
export const SiteRequests = lazy(() => import("@/pages/SiteRequests.tsx"));
export const Sites = lazy(() => import("@/pages/Sites.tsx"));
export const TemplateEditor = lazy(() =>
  import("@/pages/Templates.tsx").then((m) => ({ default: m.TemplateEditor })),
);
export const TemplateList = lazy(() =>
  import("@/pages/Templates.tsx").then((m) => ({ default: m.TemplateList })),
);
export const Terms = lazy(() => import("@/pages/Terms.tsx"));
export const VoicePublic = lazy(() => import("@/pages/voice/VoicePublic.tsx"));
export const VoiceReport = lazy(() => import("@/pages/voice/VoiceReport.tsx"));
export const VoiceReview = lazy(() => import("@/pages/voice/VoiceReview.tsx"));
export const VoiceStatus = lazy(() => import("@/pages/voice/VoiceStatus.tsx"));

// ---------------------------------------------------------------------------
// SHARED DOMAIN TYPES + AUTHORIZATION MODEL (client-side mirror)
//
// These types and helpers mirror the server-side authorization rules that are
// enforced by Postgres RLS + guard triggers (supabase/migrations). The client-side
// checks exist only to shape the UI and give immediate feedback; the RULES
// are the real authorization boundary.
// ---------------------------------------------------------------------------

export const ROLES = {
  ADMIN: "admin",
  SUPERVISOR: "supervisor",
  INSPECTOR: "inspector",
  OPERATOR: "operator",
  /** Ministry licensing office: authorizes companies; no safety records, accounts or workforce data. */
  REGISTRAR: "registrar",
} as const;

export type Role = (typeof ROLES)[keyof typeof ROLES];

export type Scope =
  | "national"
  | "regional"
  | "county"
  | "district"
  | "site"
  | "operator";

export interface UserProfile {
  uid: string;
  email: string | null;
  name: string | null;
  role?: Role;
  jobTitle?: string;
  organization?: string;
  scope?: Scope;
  county?: string;
  operatorName?: string;
  /** Tenant key (migration 0010): organization UUID. operatorName is the
   *  display/compatibility mirror of organizations.name. */
  organizationId?: string;
  profileComplete?: boolean;
  /** Private profile photo (migration 0035); shown through a short-lived signed URL. */
  avatarPath?: string;
  createdAt: number;
}

/** Company lifecycle (migration 0025). */
export type CompanyStatus = "pending_review" | "approved" | "suspended" | "deactivated";

export interface CompanyInvitation {
  id: string;
  organizationId: string;
  email: string;
  orgRole: string;
  /** pending | accepted | revoked | expired — `expired` is also derived from expiresAt. */
  status: "pending" | "accepted" | "revoked" | "expired";
  expiresAt: number;
  lastSentAt?: number;
  sendCount: number;
  createdAt: number;
}

export interface CompanyAdminMember {
  userId: string;
  email: string | null;
  name: string | null;
  orgRole: string;
  status: string;
}

export interface Company {
  id: string;
  name: string;
  status: CompanyStatus;
  statusReason?: string;
  siteCount: number;
  /** Counted, never listed: the registry does not expose worker identities. */
  activeMembers: number;
  pendingRequests: number;
  invitations: CompanyInvitation[];
  /** Company administrators only. */
  members: CompanyAdminMember[];
}

/** Result of the registrar's pre-registration check (migration 0065). */
export interface CompanyRegistrationCheck {
  licenceError: string | null;
  /** null = no licence typed yet (or it is invalid); false = shape not recognised (a warning, never a block). */
  formatRecognised: boolean | null;
  duplicates: {
    id: string;
    name: string;
    status: string;
    licenceNumber: string | null;
    reason: "same_licence" | "same_name" | "similar_name";
  }[];
}

/** One row of the Ministry's cross-company oversight summary (migration 0039). */
export interface CompanyOversightRow {
  organizationId: string;
  name: string;
  status: CompanyStatus;
  sites: number;
  openActions: number;
  overdueActions: number;
  incidents30d: number;
  lastInspection?: number;
}

/** A person as an administrator sees them when finding someone to remove (migration 0039). */
export interface AdminUserRow {
  userId: string;
  email: string | null;
  name: string | null;
  role?: string;
  company?: string;
  orgRole?: string;
  memberId?: string;
  createdAt: number;
  removed: boolean;
}

/** One line of a company's / site's activity history (migration 0038). Curated: no emails, ids or raw records. */
export interface ActivityItem {
  id: string;
  /** The server's own timestamp text (microsecond precision) — the paging cursor travels as this. */
  atRaw: string;
  at: number;
  who: string;
  subject: string;
  what: string;
  detail?: string;
}

/** The company's own contact details (migration 0037). Name and status are Ministry-only. */
export interface CompanyProfile {
  id: string;
  name: string;
  status: CompanyStatus;
  contactEmail?: string;
  contactPhone?: string;
  address?: string;
  website?: string;
  description?: string;
}

export interface SiteRequest {
  id: string;
  organizationId: string;
  companyName: string;
  name: string;
  county: string;
  district?: string;
  community?: string;
  mineralType?: string;
  latitude?: number;
  longitude?: number;
  notes?: string;
  status: "pending" | "approved" | "rejected" | "cancelled";
  decisionNote?: string;
  siteId?: string;
  createdAt: number;
  decidedAt?: number;
  /** County/position agreement of the requested position (migration 0070). */
  positionCheck?: "match" | "near" | "mismatch" | "unknown";
  positionCounty?: string;
}

/** What the Ministry may change while approving a site request (migration 0068). A field that is
 *  left out keeps the requested value; an optional field set to "" is cleared. */
export interface SiteRequestApprovalEdits {
  name?: string;
  county?: string;
  district?: string;
  community?: string;
  mineralType?: string;
  /** Latitude and longitude are sent together or not at all. null clears the position. */
  latitude?: number | null;
  longitude?: number | null;
  /** The SITE's own notes (shown on the site record). The company's request note is NOT copied to the site (migration 0069). */
  notes?: string;
  /** Optional note the company sees with the decision (the database adds a "changed: ..." line when none is given). */
  decisionNote?: string;
  /** The Ministry confirms that the position is right although it lies outside the county (migration 0070). */
  acceptCountyMismatch?: boolean;
}

/** One row of a company's workforce (migration 0026). */
export interface WorkforceMember {
  memberId: string;
  userId: string;
  email: string | null;
  name: string | null;
  orgRole: string;
  status: "pending" | "active" | "suspended";
  createdAt: number;
  /** Suspended members only (migration 0054): why, when, and who suspended them. */
  statusReason?: string;
  statusChangedAt?: number;
  statusChangedByName?: string | null;
}

/** A person blocked from a company (migration 0054). Visible to company administrators only. */
export interface CompanyBlock {
  blockId: string;
  email: string;
  name: string | null;
  reason: string;
  blockedAt: number;
  blockedByName: string | null;
}

/** The signed-in person's own live membership (active, or a pending request). */
export interface MyMembership {
  memberId: string;
  organizationId: string;
  organizationName: string;
  orgRole: string;
  memberStatus: "pending" | "active";
  companyStatus: CompanyStatus;
}

/** One person in a site's roster (migration 0027). `assigned` = actively assigned to this site. */
export interface SiteRosterMember {
  memberId: string;
  userId: string;
  email: string | null;
  name: string | null;
  orgRole: string;
  assigned: boolean;
}

/** What removing or moving a person from a site would affect (migration 0082). */
export interface SiteImpact {
  role: string;
  /** their other active sites in this company */
  otherSites: number;
  /** removing this site would leave them with none (= company-wide access for workers) */
  lastSite: boolean;
  draftJsas: number;
  pendingJsas: number;
  /** site managers and safety officers lose JSA auto-approval at this site */
  losesAutoApproval: boolean;
}

/** Server verdict for one imported row (migrations 0029). */
export interface ImportOutcome {
  row: number;
  outcome: "ok" | "invited" | "already_invited" | "already_member" | "duplicate_in_file" | "error";
  message: string;
}

export interface ImportStatus {
  status: "processing" | "completed" | "completed_with_errors";
  total: number;
  processed: number;
  invited: number;
  alreadyInvited: number;
  alreadyMember: number;
  duplicates: number;
  errors: number;
  unsent: number;
}

export interface CompanySearchResult {
  id: string;
  name: string;
}

/** An invitation addressed to the signed-in person's own verified email. */
export interface PendingInvitation {
  id: string;
  organizationId: string;
  organizationName: string;
  orgRole: string;
  expiresAt: number;
}

export interface Site {
  _id: string;
  code: string;
  name: string;
  operatorName: string;
  /** Tenant key (migration 0010): isolation keys on this UUID, never on the
   *  display string. */
  organizationId?: string;
  mineralType?: string;
  county: string;
  district?: string;
  community?: string;
  status: "active" | "suspended" | "closed" | "pending_verification";
  latitude?: number;
  longitude?: number;
  notes?: string;
  createdBy: string;
  createdAt: number;
  // Computed client-side for the registry view:
  openActions?: number;
  // GIS provenance (Session 6): where this point position came from, how
  // accurate it is, and whether an authorized administrator verified it.
  // Boundary outlines live in the validated-GeoJSON boundary tables.
  geoSource?: string;
  geoAccuracyM?: number;
  geoVerified?: boolean;
  /** Does the position lie in the registered county? (migration 0070; absent before it is applied or without a position) */
  positionCheck?: "match" | "near" | "mismatch" | "unknown";
  /** The county that actually holds the position (null/absent: none). */
  positionCounty?: string;
}

export type GeoLayer =
  | "sites"
  | "site_boundaries"
  | "admin_boundaries"
  | "incidents"
  | "inspections"
  | "observations"
  | "community_reports"
  | "risk_indicators";

export interface MapLayerConfig {
  id: GeoLayer;
  label: string;
  /** Defaults drive the legend + initial toggles; the UI may override per session. */
  defaultVisible: boolean;
  /** False for point layers only; used by the cluster path. */
  supportsClustering: boolean;
}

/** How far the GEOGRAPHIC claim of a feature is trusted (GIS-3/GIS-4). Fail-safe:
 *  anything not explicitly verified is NOT "verified".
 *  - verified   — geo_verified = true with a recorded source (geo.write act)
 *  - unverified — staff/registry/device position, source recorded, not verified
 *  - reported   — supplied by the public; never vetted (community reports) */
export type GeoVerificationLevel = "verified" | "unverified" | "reported";

/** One point feature shown on the map. Polygon outlines are not features:
 *  they are loaded separately as `AdminBoundary` / `SiteBoundary`. Every
 *  feature carries the same trust metadata so styling, clustering and the
 *  legend are driven from real data. */
export interface MapFeature {
  id: string;
  layer: GeoLayer;
  /** Trust level of the position — drives styling, legend and clustering. */
  verification: GeoVerificationLevel;
  /** Scope/filter facets (denormalized from the row or its site). */
  county?: string;
  district?: string;
  status?: string;
  severity?: string;
  riskScore?: number;
  riskLevel?: "low" | "moderate" | "high" | "critical";
  label: string;
  lng: number;
  lat: number;
  /** The site this feature belongs to (if any), for site-scoped filtering. */
  siteId?: string;
  /** Verification metadata for the GEOGRAPHIC claim, distinct from record
   *  lifecycle status. A site can be "active" but its coordinates still
   *  "unverified" until an authoritative source is attached. */
  geoSource?: string;
  geoAccuracyM?: number;
  geoVerified?: boolean;
  /** County/position agreement of the site this feature sits on (migration 0070). */
  positionCheck?: "match" | "near" | "mismatch" | "unknown";
  positionCounty?: string;
}

export interface AdminBoundary {
  _id: string;
  name: string;
  level: "national" | "region" | "county" | "district" | "community";
  parentId?: string;
  geometryGeoJson: string;
  source: string;
  accuracyM?: number;
  geoVerified: boolean;
  createdAt: number;
}

export interface SiteBoundary {
  _id: string;
  siteId: string;
  geometryGeoJson: string;
  source: string;
  accuracyM?: number;
  geoVerified: boolean;
  createdAt: number;
}

export interface TemplateQuestion {
  label: string;
  answerType: "boolean" | "text" | "select" | "number" | "date" | "multiselect" | "photo" | "signature";
  options?: string[];
  required: boolean;
}

export interface TemplateSection {
  title: string;
  questions: TemplateQuestion[];
}

export interface InspectionTemplate {
  _id: string;
  name: string;
  description?: string;
  active: boolean;
  sections: TemplateSection[];
  /** Bumped by the server whenever `sections` changes (migration 0078). */
  version: number;
  /** Minerals this template may be used for; empty/absent = every site (0079). */
  mineralTypes?: string[];
  createdBy: string;
  createdAt: number;
}

/** One immutable layout of a template — what an inspection was answered on. */
export interface InspectionTemplateVersion {
  templateId: string;
  version: number;
  name: string;
  sections: TemplateSection[];
}

export type InspectionStatus =
  | "draft"
  | "submitted"
  | "under_review"
  | "approved"
  | "rejected";

export interface Inspection {
  _id: string;
  siteId: string;
  templateId: string;
  /** The template layout this inspection was started on; never changes. */
  templateVersion?: number;
  /** The assignment this inspection fulfils, if it was started from one (0079). */
  assignmentId?: string;
  inspectorId: string;
  status: InspectionStatus;
  answers?: Record<string, unknown>;
  notes?: string;
  latitude?: number;
  longitude?: number;
  gpsAccuracyM?: number;
  clientRef?: string;
  submittedAt?: number;
  reviewedAt?: number;
  reviewerId?: string;
  reviewNote?: string;
  /** The rejected inspection this one corrects (0095); never set on a first attempt. */
  revisionOf?: string;
  /** 1 for a first attempt, 2 for the first revision, and so on (0095). */
  revisionNumber?: number;
  createdAt: number;
}

export type Severity = "low" | "medium" | "high" | "critical";

export interface Finding {
  _id: string;
  inspectionId: string;
  siteId: string;
  title: string;
  description?: string;
  severity: Severity;
  status: "open" | "acknowledged" | "resolved" | "verified";
  createdById: string;
  createdAt: number;
}

export interface CorrectiveAction {
  _id: string;
  findingId: string;
  siteId: string;
  description: string;
  status:
    | "open"
    | "in_progress"
    | "submitted"
    | "verified"
    | "closed"
    | "escalated";
  dueAt: number;
  openedById: string;
  operatorNote?: string;
  verifiedById?: string;
  closedAt?: number;
  createdAt: number;
  /** Optimistic-concurrency token (migration 0009, server-maintained).
   *  Writes that pass it get 409 CONFLICT detection when another user
   *  changed the row first (OFF-4). */
  rowVersion?: number;
}

export type IncidentType =
  | "fatality"
  | "injury"
  | "near_miss"
  | "equipment_accident"
  | "vehicle_accident"
  | "fire"
  | "structural_failure"
  | "chemical_exposure"
  | "environmental"
  | "other";

export interface Incident {
  _id: string;
  siteId: string;
  type: IncidentType;
  severity: Severity;
  description: string;
  occurredAt: number;
  fatalities?: number;
  injured?: number;
  status: "reported" | "investigating" | "closed";
  reportedById: string;
  reportSource: "inspector" | "operator";
  createdAt: number;
  // Joined client-side:
  siteCode?: string;
  siteName?: string;
  county?: string;
}

export type EnvCategory =
  | "water_pollution"
  | "river_disturbance"
  | "river_diversion"
  | "deforestation"
  | "soil_degradation"
  | "waste"
  | "tailings"
  | "chemical_handling"
  | "rehabilitation"
  | "land_impact";

export type Verification =
  | "observed"
  | "measured"
  | "verified"
  | "unverified"
  | "alleged";

export interface EnvironmentalObservation {
  _id: string;
  siteId: string;
  category: EnvCategory;
  verification: Verification;
  description: string;
  observedAt: number;
  latitude?: number;
  longitude?: number;
  status: "open" | "monitoring" | "resolved";
  reportedById: string;
  createdAt: number;
  // Joined client-side:
  siteCode?: string;
  siteName?: string;
  county?: string;
}

export type ReportCategory =
  | "suspected_illegal_mining"
  | "pollution"
  | "environmental_damage"
  | "safety_concern"
  | "land_concern"
  | "unauthorized_activity"
  | "other";

export type ReportStatus =
  | "submitted"
  | "under_review"
  | "verified"
  | "dismissed"
  | "referred";

export interface CommunityReport {
  _id: string;
  trackingCode: string;
  category: ReportCategory;
  description: string;
  county: string;
  district?: string;
  community?: string;
  latitude?: number;
  longitude?: number;
  contactPhone?: string;
  status: ReportStatus;
  triageNote?: string;
  reviewedById?: string;
  reviewedAt?: number;
  createdAt: number;
}

export interface AuditEntry {
  _id: string;
  actorId?: string;
  actorLabel: string;
  action: string;
  entityType: string;
  entityId?: string;
  summary: string;
  createdAt: number;
}

export type EvidenceKind = "photo" | "video" | "audio" | "document";

/** Records evidence may attach to. community_report / corrective_action were
 *  added by migration 0013 (EVD-1): staff triage attachments for public
 *  reports (site-less) and operator documents on a CA response. */
export type EvidenceParentType =
  | "inspection"
  | "incident"
  | "observation"
  | "community_report"
  | "corrective_action";

export interface Evidence {
  _id: string;
  storagePath: string;
  parentType: EvidenceParentType;
  parentId: string;
  siteId?: string;
  kind: EvidenceKind;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  caption?: string;
  capturedAt?: number;
  uploadedById: string;
  createdAt: number;
  /** Lowercase-hex SHA-256 of the bytes (EVD-1), null for legacy rows. */
  sha256?: string;
  /** A withdrawn file is kept, never deleted: who, when and why (0096). */
  withdrawnAt?: number;
  withdrawnById?: string;
  withdrawnReason?: string;
}

/** A file sent by the person who made a community report (migration 0077). Unverified; staff-only. No original file
 *  name or uploader identity exists: `label` is a generic server-made name such as "photo-1.jpg". */
export interface ReporterFile {
  _id: string;
  kind: EvidenceKind;
  label: string;
  mimeType: string;
  sizeBytes: number;
  /** True when the server removed embedded metadata (GPS, device, time) from this photo. */
  metadataRemoved: boolean;
  scanStatus: "unscanned" | "clean" | "quarantined";
  /** Which checks produced scanStatus: "none", "builtin-v1" (content checks, not an antivirus) or "builtin-v1+external". */
  scanEngine: string;
  createdAt: number;
}

// ---------------------------------------------------------------------------
// Client-side mirror of the rule logic (UI shaping only — rules enforce it).
// ---------------------------------------------------------------------------

export function isStaffRole(role?: Role | string | null): boolean {
  return (
    role === ROLES.ADMIN || role === ROLES.SUPERVISOR || role === ROLES.INSPECTOR
  );
}

/** Administrators and supervisors decide statuses (incidents, reviews); mirrors mg_is_reviewer. */
export function isReviewerRole(role?: Role | string | null): boolean {
  return role === ROLES.ADMIN || role === ROLES.SUPERVISOR;
}

/**
 * The single source of truth for per-user LIST scoping. Postgres RLS filters
 * every list per row; the data layer additionally constrains its queries with
 * exactly the constraint this returns so the client never asks for rows the
 * policies would hide (county/operator list scoping is enforced by RLS, not
 * merely by client-side filtering).
 *
 *   "all"      admin / national scope — unconstrained (rules allow any doc)
 *   { field }  county-scoped staff (county) or operator (operatorName)
 *   "none"     unassigned / scope-less account — no readable records
 */
export type ScopeConstraint =
  | "all"
  | { field: "county" | "operatorName"; value: string }
  | "none";

export function scopeConstraintForUser(
  user: Pick<UserProfile, "role" | "scope" | "county" | "operatorName">,
): ScopeConstraint {
  if (user.role === ROLES.ADMIN) return "all";
  if (isStaffRole(user.role)) {
    if (user.scope === "national") return "all";
    if (user.scope === "county" && user.county)
      return { field: "county", value: user.county };
    return "none";
  }
  if (user.role === ROLES.OPERATOR && user.operatorName) {
    return { field: "operatorName", value: user.operatorName };
  }
  return "none";
}

/** Denormalized scope fields stamped on every site-scoped record at write
 *  time. They are what makes rules-level list scoping possible (doc 04 gap 5). */
export function siteScopeStamp(site: {
  county?: string;
  operatorName?: string;
}): { county: string; operatorName: string } {
  return {
    county: site.county ?? "Unknown",
    operatorName: site.operatorName ?? "Unknown",
  };
}

export const MAP_LAYER_CONFIGS: MapLayerConfig[] = [
  { id: "sites", label: "Registered sites", defaultVisible: true, supportsClustering: true },
  { id: "site_boundaries", label: "Site boundaries", defaultVisible: false, supportsClustering: false },
  { id: "admin_boundaries", label: "Administrative boundaries", defaultVisible: true, supportsClustering: false },
  { id: "incidents", label: "Incidents", defaultVisible: true, supportsClustering: true },
  { id: "inspections", label: "Inspections", defaultVisible: false, supportsClustering: true },
  { id: "observations", label: "Environmental observations", defaultVisible: true, supportsClustering: true },
  { id: "community_reports", label: "Community reports", defaultVisible: false, supportsClustering: true },
  { id: "risk_indicators", label: "Risk indicators", defaultVisible: true, supportsClustering: false },
];

export function canAccessSite(
  user: Pick<UserProfile, "role" | "scope" | "county" | "operatorName" | "organizationId">,
  site: Pick<Site, "county" | "operatorName" | "organizationId">,
): boolean {
  if (user.role === ROLES.ADMIN) return true;
  if (user.role === ROLES.OPERATOR) {
    // Tenancy keys on organization UUIDs (migration 0010); the name compare
    // is the legacy fallback for rows not yet bound to an organization.
    if (user.organizationId && site.organizationId)
      return user.organizationId === site.organizationId;
    return !!user.operatorName && site.operatorName === user.operatorName;
  }
  if (user.scope === "national") return true;
  if (user.scope === "county") return user.county === site.county;
  // regional / district / site scopes are resolved server-side (region
  // hierarchy, site_assignments) — the client mirror cannot evaluate them,
  // and every row reaching the client was already filtered by the RLS
  // policy that can. Fail open here rather than hiding authorized rows.
  if (user.scope === "regional" || user.scope === "district" || user.scope === "site")
    return true;
  return false;
}

// Public community-report tracking code. Uniqueness matters: the code is the
// ONLY key a reporter has to look up their report, so a collision would expose
// the wrong record's status. Time component (base36 ms) + 8 high-entropy
// characters (crypto-backed when available) keeps collisions negligible.
export function makeTrackingCode(): string {
  const t = Date.now().toString(36).toUpperCase();
  const c = globalThis.crypto as Crypto | undefined;
  const r =
    c && typeof c.randomUUID === "function"
      ? c.randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()
      : Math.random().toString(36).slice(2, 10).toUpperCase();
  return `CR-${t}${r}`;
}

export type AssignmentStatus = "open" | "completed" | "cancelled";

/** A site + template a reviewer asked a named staff member to inspect by a date. */
export interface InspectionAssignment {
  _id: string;
  siteId: string;
  templateId: string;
  assigneeId: string;
  assignedBy: string;
  dueAt: number;
  note?: string;
  /** Set when a rejection opened this assignment: the rejected inspection to revise (0095). */
  revisesInspectionId?: string;
  status: AssignmentStatus;
  completedAt?: number;
  cancelledAt?: number;
  createdAt: number;
}

/** Open and past its due date. Computed from the clock, never stored. */
export function isAssignmentOverdue(a: Pick<InspectionAssignment, "status" | "dueAt">, now: number): boolean {
  return a.status === "open" && a.dueAt < now;
}

export interface AssignableStaff {
  id: string;
  name?: string;
  email?: string;
  role: Role;
  scope?: Scope;
  county?: string;
}

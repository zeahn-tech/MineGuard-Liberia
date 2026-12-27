// ---------------------------------------------------------------------------
// MINEGUARD LIBERIA — SUPABASE DATA LAYER
//
// Every function re-derives authorization from the caller's profile BEFORE touching
// data (defense in depth); Postgres RLS + guard triggers + security-definer
// RPCs (supabase/migrations/0001_initial_schema.sql) are the authoritative
// server-side boundary. Every consequential write is appended to audit_log
// by the SERVER (mg_audit_row() SECURITY DEFINER triggers — migration
// 0009_audit_integrity.sql): clients hold no INSERT privilege on the audit
// trail, so nothing in this file can forge or lose an audit row.
//
// Timestamp contract: the UI speaks epoch-ms numbers. Postgres timestamptz values are mapped to ms numbers at this edge,
// and ms numbers back to ISO strings on write — pages need no changes.
// Column contract: Postgres snake_case rows are mapped to the camelCase
// domain types in ./types.ts (with `_id` for the primary key) at this edge.
// ---------------------------------------------------------------------------

import { isBellKind } from "./bell-kinds";
import { deathsOf } from "./incident-rules";
import { auditActivityFrom, parseAuditActivity, type AuditActivity } from "./workflow-charts";
import { parsePushAdoption, parsePushByType, type PushAdoptionSummary } from "./workflow-charts";
import {
  parseNavAttention,
  parseOperatorAttention,
  SEEN_SITE_REQUESTS,
  type NavAttentionCounts,
  type OperatorAttentionCounts,
} from "@/lib/nav-attention";
import {
  authUserId,
  backendError,
  bumpProfileVersion,
  mfaAal,
  supabase,
  uploadWithProgress,
} from "./supabase";
import { mayAttachToInspection, mayRecordFinding } from "./evidence-governance";
import { clearRecovery } from "./recovery";
import { markDeliberateSignOut, setSignedOutNotice } from "./session-expiry";
import { normalizeMineralTypes, validateTemplateSections } from "./template-schema";
import {
  validateRiskSettings,
  type RiskConfigVersion,
  type RiskWeights,
} from "./risk-config";
import {
  computeRiskFactors,
  factorsFromBuilt,
  type RiskFactor,
} from "./risk-model";
import { sha256Hex } from "./sha256";
import {
  mapMyRatings,
  mapRatingsSummary,
  type HelpfulPage,
  type MyRating,
  type RatingKind,
  type RatingsSummary,
} from "./ratings";
import {
  mapSummaryReport,
  mapTrendGeo,
  mapTrendSeries,
  type SummaryReport,
  type TrendBucket,
  type TrendGeo,
  type TrendMetric,
  type TrendSeries,
} from "./reporting";

/** doc 08: AI output is labeled as assistance — this label ships with every
 *  AI payload so no surface can present it as fact without the marker. */
const AI_DISCLAIMER =
  "AI-assisted explanation — generated from the recorded risk factors only; decision support, not a determination.";
import {
  adminBoundaryFromRow,
  communityReportFeature,
  incidentFeature,
  indexSites,
  inspectionFeature,
  observationFeature,
  parseBoundaryGeometry,
  riskIndicatorFeature,
  siteBoundaryFromRow,
  siteFeature,
  validateGeoJsonPolygon,
} from "./gis";
import {
  accuracyProblem,
  isSitePositionSource,
  liberiaPositionProblem,
  type SitePositionSource,
} from "./site-position";
import {
  MAP_LAYER_CONFIGS,
  canAccessSite,
  isStaffRole,
  makeTrackingCode,
  type AdminBoundary,
  type AuditEntry,
  type CommunityReport,
  type GeoLayer,
  type CorrectiveAction,
  type EnvironmentalObservation,
  type Evidence,
  type EvidenceKind,
  type ReporterFile,
  type Finding,
  type Incident,
  type Inspection,
  type InspectionTemplate,
  type InspectionTemplateVersion,
  type InspectionAssignment,
  type AssignableStaff,
  type MapFeature,
  type MapLayerConfig,
  type Role,
  type Scope,
  type Site,
  type SiteBoundary,
  type UserProfile,
  type Company,
  type ActivityItem,
  type AdminUserRow,
  type CompanyOversightRow,
  type CompanyRegistrationCheck,
  type CompanyProfile,
  type CompanySearchResult,
  type SiteRequest,
  type SiteRequestApprovalEdits,
  type ImportOutcome,
  type ImportStatus,
  type MyMembership,
  type SiteImpact,
  type SiteRosterMember,
  type WorkforceMember,
  type CompanyBlock,
  type CompanyInvitation,
  type CompanyStatus,
  type PendingInvitation,
  ROLES,
} from "./types";
import type { ImportRow } from "./csv-import";
import type { SiteStatusInputs } from "./site-status";

// ---------------------------------------------------------------------------
// QUERY HANDLES — a Convex useQuery-compatible subscription surface
// ---------------------------------------------------------------------------

/** A site's point position must be inside Liberia (the same rule the form and
 *  the map apply — see site-position.ts). A position that could never be
 *  mapped is refused up front, with an actionable message, instead of being
 *  saved and then silently missing from the map. */
function assertSitePosition(
  lat: number | null | undefined,
  lng: number | null | undefined,
): void {
  const problem = liberiaPositionProblem(lat, lng);
  if (problem) throw new Error(`${problem.code}: ${problem.message}`);
}

/** Provenance of a position the caller is writing. */
function assertPositionProvenance(args: {
  geoSource?: string;
  geoAccuracyM?: number | null;
}): void {
  if (args.geoSource !== undefined && !isSitePositionSource(args.geoSource))
    throw new Error(
      "INVALID_SOURCE: position source must be device_gps, map_pick or manual_entry.",
    );
  if (accuracyProblem(args.geoAccuracyM))
    throw new Error(
      "INVALID_ACCURACY: accuracy must be a non-negative number of metres.",
    );
}

export interface QueryHandle<T> {
  /** True when the result depends on the signed-in user. Consumed by the
   *  React cache layer to re-derive subscriptions after auth changes. */
  authBound?: boolean;
  subscribe(cb: (value: T | undefined) => void): () => void;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyRow = Record<string, any>;

// ---------------------------------------------------------------------------
// TIME HELPERS — timestamptz <-> epoch-ms
// ---------------------------------------------------------------------------

function toMs(v: unknown): number {
  if (v == null) return 0;
  if (typeof v === "number") return v;
  const t = Date.parse(String(v));
  return Number.isNaN(t) ? 0 : t;
}
function toMsOrNull(v: unknown): number | undefined {
  if (v == null) return undefined;
  const t = toMs(v);
  return t === 0 ? undefined : t;
}
function iso(ms: number): string {
  return new Date(ms).toISOString();
}

// ---------------------------------------------------------------------------
// ROW MAPPERS — public.* (snake_case) -> domain types (camelCase, _id)
// ---------------------------------------------------------------------------

function mapProfile(r: AnyRow): UserProfile {
  return {
    uid: r.id as string,
    email: (r.email as string) ?? null,
    name: (r.name as string) ?? null,
    role: (r.role as Role) ?? undefined,
    jobTitle: (r.job_title as string) ?? undefined,
    organization: (r.organization as string) ?? undefined,
    scope: (r.scope as Scope) ?? undefined,
    county: (r.county as string) ?? undefined,
    operatorName: (r.operator_name as string) ?? undefined,
    organizationId: (r.organization_id as string) ?? undefined,
    profileComplete: r.profile_complete === true,
    avatarPath: (r.avatar_path as string) ?? undefined,
    createdAt: toMs(r.created_at),
  };
}

function mapSite(r: AnyRow): Site {
  return {
    _id: r.id as string,
    code: r.code,
    name: r.name,
    operatorName: r.operator_name,
    organizationId: r.organization_id ?? undefined,
    mineralType: r.mineral_type ?? undefined,
    county: r.county,
    district: r.district ?? undefined,
    community: r.community ?? undefined,
    status: r.status,
    latitude: r.latitude ?? undefined,
    longitude: r.longitude ?? undefined,
    notes: r.notes ?? undefined,
    createdBy: r.created_by,
    createdAt: toMs(r.created_at),
    geoSource: (r.geo_source as string | null) ?? undefined,
    geoAccuracyM:
      r.geo_accuracy_m === null || r.geo_accuracy_m === undefined
        ? undefined
        : Number(r.geo_accuracy_m),
    geoVerified: r.geo_verified === true,
    positionCheck: (r.position_check as Site["positionCheck"] | null) ?? undefined,
    positionCounty: (r.position_county as string | null) ?? undefined,
  };
}

function mapTemplate(r: AnyRow): InspectionTemplate {
  return {
    _id: r.id as string,
    name: r.name,
    description: r.description ?? undefined,
    active: r.active === true,
    sections: (r.sections ?? []) as InspectionTemplate["sections"],
    version: typeof r.version === "number" ? r.version : 1,
    mineralTypes: Array.isArray(r.mineral_types) ? (r.mineral_types as string[]) : undefined,
    createdBy: r.created_by,
    createdAt: toMs(r.created_at),
  };
}

function mapAssignment(r: AnyRow): InspectionAssignment {
  return {
    _id: r.id as string,
    siteId: r.site_id,
    templateId: r.template_id,
    assigneeId: r.assignee_id,
    assignedBy: r.assigned_by,
    dueAt: toMs(r.due_at),
    note: r.note ?? undefined,
    revisesInspectionId: r.revises_inspection_id ?? undefined,
    status: r.status,
    completedAt: toMsOrNull(r.completed_at) ?? undefined,
    cancelledAt: toMsOrNull(r.cancelled_at) ?? undefined,
    createdAt: toMs(r.created_at),
  };
}

function mapInspection(r: AnyRow): Inspection {
  return {
    _id: r.id as string,
    siteId: r.site_id,
    templateId: r.template_id,
    templateVersion: typeof r.template_version === "number" ? r.template_version : undefined,
    assignmentId: r.assignment_id ?? undefined,
    inspectorId: r.inspector_id,
    status: r.status,
    answers: (r.answers ?? undefined) as Inspection["answers"],
    notes: r.notes ?? undefined,
    latitude: r.latitude ?? undefined,
    longitude: r.longitude ?? undefined,
    gpsAccuracyM: r.gps_accuracy_m ?? undefined,
    clientRef: r.client_ref ?? undefined,
    submittedAt: toMsOrNull(r.submitted_at),
    reviewedAt: toMsOrNull(r.reviewed_at),
    reviewerId: r.reviewer_id ?? undefined,
    reviewNote: r.review_note ?? undefined,
    revisionOf: r.revision_of ?? undefined,
    revisionNumber: typeof r.revision_number === "number" ? r.revision_number : undefined,
    createdAt: toMs(r.created_at),
  };
}

function mapFinding(r: AnyRow): Finding {
  return {
    _id: r.id as string,
    inspectionId: r.inspection_id,
    siteId: r.site_id,
    title: r.title,
    description: r.description ?? undefined,
    severity: r.severity,
    status: r.status,
    createdById: r.created_by_id,
    createdAt: toMs(r.created_at),
  };
}

function mapCA(r: AnyRow): CorrectiveAction {
  return {
    _id: r.id as string,
    findingId: r.finding_id,
    incidentId: r.incident_id ?? undefined,
    siteId: r.site_id,
    description: r.description,
    status: r.status,
    dueAt: toMs(r.due_at),
    openedById: r.opened_by_id,
    operatorNote: r.operator_note ?? undefined,
    verifiedById: r.verified_by_id ?? undefined,
    closedAt: toMsOrNull(r.closed_at),
    createdAt: toMs(r.created_at),
    rowVersion: r.row_version == null ? undefined : Number(r.row_version),
  };
}

function mapIncident(r: AnyRow): Incident {
  return {
    _id: r.id as string,
    siteId: r.site_id,
    type: r.type,
    severity: r.severity,
    description: r.description,
    occurredAt: toMs(r.occurred_at),
    fatalities: r.fatalities ?? undefined,
    injured: r.injured ?? undefined,
    status: r.status,
    reportedById: r.reported_by_id,
    reportSource: r.report_source,
    jsaId: r.jsa_id ?? undefined,
    jsaNotApplicableReason: r.jsa_not_applicable_reason ?? undefined,
    createdAt: toMs(r.created_at),
  };
}

function mapObservation(r: AnyRow): EnvironmentalObservation {
  return {
    _id: r.id as string,
    siteId: r.site_id,
    category: r.category,
    verification: r.verification,
    description: r.description,
    observedAt: toMs(r.observed_at),
    latitude: r.latitude ?? undefined,
    longitude: r.longitude ?? undefined,
    status: r.status,
    reportedById: r.reported_by_id,
    createdAt: toMs(r.created_at),
  };
}

function mapReport(r: AnyRow): CommunityReport {
  return {
    _id: r.id as string,
    trackingCode: r.tracking_code,
    category: r.category,
    description: r.description,
    county: r.county,
    district: r.district ?? undefined,
    community: r.community ?? undefined,
    latitude: r.latitude ?? undefined,
    longitude: r.longitude ?? undefined,
    contactPhone: r.contact_phone ?? undefined,
    status: r.status,
    triageNote: r.triage_note ?? undefined,
    reviewedById: r.reviewed_by_id ?? undefined,
    reviewedAt: toMsOrNull(r.reviewed_at),
    createdAt: toMs(r.created_at),
  };
}

function mapAudit(r: AnyRow): AuditEntry {
  return {
    _id: r.id as string,
    actorId: r.actor_id ?? undefined,
    actorLabel: r.actor_label,
    action: r.action,
    entityType: r.entity_type,
    entityId: r.entity_id ?? undefined,
    summary: r.summary,
    createdAt: toMs(r.created_at),
  };
}

function mapEvidence(r: AnyRow): Evidence {
  return {
    _id: r.id as string,
    storagePath: r.storage_path,
    parentType: r.parent_type,
    parentId: r.parent_id,
    siteId: r.site_id ?? undefined,
    kind: r.kind,
    fileName: r.file_name,
    mimeType: r.mime_type,
    sizeBytes: Number(r.size_bytes ?? 0),
    caption: r.caption ?? undefined,
    capturedAt: toMsOrNull(r.captured_at),
    uploadedById: r.uploaded_by_id,
    createdAt: toMs(r.created_at),
    sha256: r.sha256 ?? undefined,
    withdrawnAt: toMsOrNull(r.withdrawn_at) ?? undefined,
    withdrawnById: r.withdrawn_by_id ?? undefined,
    withdrawnReason: r.withdrawn_reason ?? undefined,
  };
}

// ---------------------------------------------------------------------------
// INTERNAL HELPERS
// ---------------------------------------------------------------------------

async function getProfile(uid: string): Promise<UserProfile | null> {
  const { data, error } = await supabase
    .from("profiles")
    .select("*")
    .eq("id", uid)
    .maybeSingle();
  if (error) throw backendError(error);
  return data ? mapProfile(data) : null;
}

// Short-TTL profile cache: list queries re-derive authorization on every run;
// without this, one dashboard render costs a profiles read per query. TTL is
// intentionally short (5s) so role changes surface quickly. Auth mutations
// always use a fresh read (cached=false default).
let profileCache: {
  uid: string;
  profile: UserProfile | null;
  at: number;
} | null = null;
const PROFILE_TTL_MS = 5_000;

async function getProfileCached(uid: string): Promise<UserProfile | null> {
  if (
    profileCache &&
    profileCache.uid === uid &&
    Date.now() - profileCache.at < PROFILE_TTL_MS
  ) {
    return profileCache.profile;
  }
  const profile = await getProfile(uid);
  profileCache = { uid, profile, at: Date.now() };
  return profile;
}

async function requireAuthed(cached = false): Promise<UserProfile> {
  const uid = authUserId();
  if (!uid) throw new Error("UNAUTHENTICATED");
  const profile = cached ? await getProfileCached(uid) : await getProfile(uid);
  if (!profile) throw new Error("UNREGISTERED_USER");
  return profile;
}

async function requireStaffUser(cached = false): Promise<UserProfile> {
  const user = await requireAuthed(cached);
  if (!isStaffRole(user.role)) throw new Error("FORBIDDEN");
  return user;
}

async function requireAdminUser(cached = false): Promise<UserProfile> {
  const user = await requireAuthed(cached);
  if (user.role !== ROLES.ADMIN) throw new Error("FORBIDDEN");
  return user;
}

/** Company authority: the full administrator OR the dedicated Company registrar.
 *  (Convenience only — every company RPC re-checks organizations.write in the database.) */
async function requireCompanyAuthority(cached = false): Promise<UserProfile> {
  const user = await requireAuthed(cached);
  if (user.role !== ROLES.ADMIN && user.role !== ROLES.REGISTRAR) throw new Error("FORBIDDEN");
  return user;
}

/** Licence expiry authority (0111): the administrator, the registrar or the supervisor. Convenience only: the database
 *  re-checks licence_expiry.write in every function. */
async function requireLicenceExpiryUser(cached = false): Promise<UserProfile> {
  const user = await requireAuthed(cached);
  if (user.role !== ROLES.ADMIN && user.role !== ROLES.REGISTRAR && user.role !== ROLES.SUPERVISOR) throw new Error("FORBIDDEN");
  return user;
}

async function requireReviewerUser(cached = false): Promise<UserProfile> {
  const user = await requireAuthed(cached);
  if (user.role !== ROLES.ADMIN && user.role !== ROLES.SUPERVISOR)
    throw new Error("FORBIDDEN");
  return user;
}

async function actorLabel(user: UserProfile): Promise<string> {
  return user.email ?? user.name ?? user.uid;
}

/** NON-AUTHORITATIVE breadcrumb (SEC-1, migration 0009).
 *  The authoritative audit trail is written by the server: every mutation
 *  fires mg_audit_row(), which records the session actor (auth.uid(), never
 *  client-supplied), entity, timestamp and before/after diff in the SAME
 *  transaction as the write — so a client crash can neither lose nor forge a
 *  row. audit_log INSERT/UPDATE/DELETE is revoked from all client roles.
 *  This helper now only leaves a DEV-ONLY console trace of what the UI
 *  intended — nothing is written to the console in a production build. */
async function logAudit(entry: {
  actorId?: string;
  actorLabel: string;
  action: string;
  entityType: string;
  entityId?: string;
  summary: string;
}) {
  if (!import.meta.env?.DEV) return;
  console.debug(
    "[audit:breadcrumb]",
    entry.action,
    `${entry.entityType}:${entry.entityId ?? "-"}`,
    entry.summary,
    `(${entry.actorLabel})`,
  );
}

async function getSite(siteId: string): Promise<Site | null> {
  const { data, error } = await supabase
    .from("sites")
    .select("*")
    .eq("id", siteId)
    .maybeSingle();
  if (error) throw backendError(error);
  return data ? mapSite(data) : null;
}

async function insertReturningId(
  table: string,
  values: AnyRow,
): Promise<string> {
  const { data, error } = await supabase
    .from(table)
    .insert(values)
    .select("id")
    .single();
  if (error) throw backendError(error);
  return data.id as string;
}

/** Site-write errors the Ministry can act on (migrations 0033, 0065, 0066, 0068). The database writes a readable sentence after
 *  a stable token ("DUPLICATE_SITE: this company already has ..."), but the generic error describer hides any message that starts
 *  with a token, so the person would only see "We couldn't register the site". Unwrap those here; anything else keeps its
 *  normal handling. */
const SITE_ERROR_TEXT: Record<string, string | null> = {
  // null = use the database's own sentence
  DUPLICATE_SITE: null,
  COMPANY_NOT_APPROVED: null,
  INVALID_POSITION: null,
  INVALID_NAME: null,
  INVALID_TEXT: null,
  INVALID_NOTE: null,
  INVALID_SOURCE: null,
  INVALID_COUNTY: null,
  COUNTY_POSITION_MISMATCH: null,
  REQUEST_NOT_PENDING: "This request has already been decided. Reload the page to see its current state.",
  UNKNOWN_COMPANY: "That company is not registered. Register it in Companies first.",
  NOT_FOUND: "That request could not be found. Reload the page.",
};
function rawErrorMessage(err: unknown): string {
  const m =
    err instanceof Error
      ? err.message
      : typeof err === "object" && err !== null && "message" in err
        ? String((err as { message: unknown }).message ?? "")
        : "";
  // backendError() turns a plain PostgREST error object into an Error whose message is the JSON text of that object
  if (m.startsWith("{")) {
    try {
      const inner = (JSON.parse(m) as { message?: unknown }).message;
      if (typeof inner === "string") return inner;
    } catch {
      /* not JSON: use as is */
    }
  }
  return m;
}
function siteWriteError(err: unknown): Error {
  const raw = rawErrorMessage(err).trim();
  const m = /^([A-Z][A-Z_]+):\s*([\s\S]+)$/.exec(raw);
  if (m && m[1] in SITE_ERROR_TEXT) {
    const own = SITE_ERROR_TEXT[m[1]];
    if (own) return new Error(own);
    const text = m[2].trim();
    return new Error(/[.!?]$/.test(text) ? text[0].toUpperCase() + text.slice(1) : `${text[0].toUpperCase()}${text.slice(1)}.`);
  }
  if (/could not find the function|PGRST202/i.test(raw) || (typeof err === "object" && err !== null && (err as { code?: string }).code === "PGRST202")) {
    return new Error("This action needs a database update that has not been applied yet. Ask the platform owner to apply migration 0068.");
  }
  return backendError(err);
}

/** Like insertReturningId, plus the columns the database fills in itself (e.g. sites.code, allocated by 0065). */
async function insertReturningRow<T extends AnyRow>(
  table: string,
  values: AnyRow,
  columns: string,
): Promise<T> {
  const { data, error } = await supabase
    .from(table)
    .insert(values)
    .select(columns)
    .single();
  if (error) throw backendError(error);
  return data as unknown as T;
}

// ---------------------------------------------------------------------------
// SEC-4 — paged reads: hosted PostgREST caps an unranged response
// (db-max-rows, default 1,000 rows). A bare `select("*")` therefore
// SILENTLY TRUNCATES past that size and every statistic, risk score and
// export computed from it is quietly wrong — the defect this section closes.
// ---------------------------------------------------------------------------

/** The hosted PostgREST default row cap — the size of one wire page. */
const POSTGREST_MAX_ROWS = 1000;

type PagedPage = PromiseLike<{
  data: unknown;
  error: { message: string; code?: string } | null;
}>;

/** Fetch EVERY row a query yields by paging with an explicit ordered Range
 *  until a short page comes back. Correctness never depends on the server's
 *  row cap, at any table size. (An error on any page throws — truncation is
 *  never an acceptable outcome here.) */
async function pagedRows<T>(
  page: (from: number, to: number) => PagedPage,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += POSTGREST_MAX_ROWS) {
    const { data, error } = await page(from, from + POSTGREST_MAX_ROWS - 1);
    if (error) throw backendError(error);
    const rows = (data ?? []) as T[];
    out.push(...rows);
    if (rows.length < POSTGREST_MAX_ROWS) return out;
  }
}

/** Fetch all rows of a table the caller can see (RLS enforces the scope) —
 *  paged, ordered by primary key so the Range windows are stable across
 *  requests (SEC-4). */
async function allRows<T>(table: string): Promise<T[]> {
  return pagedRows<T>((from, to) =>
    supabase
      .from(table)
      .select("*")
      .order("id", { ascending: true })
      .range(from, to),
  );
}

/** Paged read of one parent's children (or any eq-filtered slice) — the
 *  same ordered Range windows as allRows; correctness never depends on the
 *  server's row cap, however deep the slice grows (SEC-4). */
async function pagedEqRows<T>(
  table: string,
  column: string,
  value: unknown,
): Promise<T[]> {
  return pagedRows<T>((from, to) =>
    supabase
      .from(table)
      .select("*")
      .eq(column, value)
      .order("id", { ascending: true })
      .range(from, to),
  );
}

// ---------------------------------------------------------------------------
// SEC-4 v2 — keyset pages: the list pages' and the exports' row sources.
//
// Rows arrive in (sort_at DESC, id DESC) windows driven by a (cursorAt,
// cursorId) keyset predicate computed in Postgres by the SECURITY INVOKER
// RPCs of migration 0014. Unlike offset windows, a keyset window CANNOT skip
// or repeat rows when the table grows underneath the pager: the predicate is
// "everything strictly before the last row the caller actually received".
// Each page carries the cursor of its own last row, so the next request
// resumes exactly where the previous one stopped.
// ---------------------------------------------------------------------------

export type KeysetCursor = { at: number; id: string };

export interface KeysetPage<T> {
  rows: T[];
  /** Cursor of the page's last row — null when the feed is exhausted. */
  nextCursor: KeysetCursor | null;
  /** How this page was produced: "rpc" (SQL keyset page, migration 0014) or
   *  "fallback" (the full authorized feed in one page — pre-0014 lineage). */
  source: "rpc" | "fallback";
}

/** The list pages' window size — well under the hosted row cap, deep enough
 *  that a normal session never taps "Load more" twice. */
const KEYSET_PAGE_SIZE = 500;

/** Coerce one RPC jsonb field to a finite number (mapCommandCenterStats
 *  discipline: no downstream UI math may ever see undefined/NaN). */
function numOf(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}

/** Coerce one RPC jsonb field to a string array (id arrays from
 *  mg_risk_explanation). */
function strArr(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => String(x));
}

/** One keyset page through a 0014 RPC. Returns null when the RPC is not on
 *  this lineage (error) — the caller falls back to the exact full-feed path
 *  instead of guessing what a half-page means. */
async function keysetPageRpc<T>(
  fn: string,
  before: KeysetCursor | null,
  limit: number,
  mapRow: (raw: AnyRow) => T,
): Promise<KeysetPage<T> | null> {
  const { data, error } = await supabase.rpc(fn, {
    p_before: before ? iso(before.at) : null,
    p_before_id: before ? before.id : null,
    p_limit: limit,
  });
  if (error || !Array.isArray(data)) return null;
  const raw = data as AnyRow[];
  const last = raw.length > 0 ? raw[raw.length - 1] : null;
  return {
    rows: raw.map(mapRow),
    // A full page MIGHT have a successor; a short page cannot.
    nextCursor:
      last && raw.length >= limit
        ? { at: numOf(last.cursorAt), id: String(last.cursorId) }
        : null,
    source: "rpc",
  };
}

/** Stream a keyset feed page by page to exhaustion — the exports' row
 *  source. Each page is serialized (and released) before the next is
 *  fetched, so the export's memory tracks one page, not the table. */
function keysetPages<T>(
  fetch: (before: KeysetCursor | null) => Promise<KeysetPage<T>>,
): AsyncGenerator<T[]> {
  return (async function* () {
    let before: KeysetCursor | null = null;
    for (;;) {
      const page = await fetch(before);
      yield page.rows;
      if (!page.nextCursor) return;
      before = page.nextCursor;
    }
  })();
}

/** Retired (migration 0051): the live, all-company public counts are no longer published, so there
 *  is nothing to refresh. Public figures are now approved "statistics" content. Kept as a no-op so
 *  the write paths that called it stay unchanged. */
async function refreshPublicStats(): Promise<void> {}

// ---------------------------------------------------------------------------
// SEC-4 v2 — full-feed fetchers (the live lists and the keyset pages'
// fallback both consume them; single body per feed so the two paths cannot
// diverge) and the RPC row mappers.
// ---------------------------------------------------------------------------

/** The caller-visible incidents feed, enriched — the exact body of the old
 *  records.listIncidents fetcher. */
async function fetchIncidents(
  user: UserProfile,
): Promise<
  (Incident & { siteCode: string; siteName: string; county: string })[]
> {
  const [incRaw, siteRaw] = await Promise.all([
    allRows<AnyRow>("incidents"),
    allRows<AnyRow>("sites"),
  ]);
  const byId = new Map(siteRaw.map((r) => [r.id as string, mapSite(r)]));
  const out: (Incident & {
    siteCode: string;
    siteName: string;
    county: string;
  })[] = [];
  for (const r of incRaw) {
    const inc = mapIncident(r);
    const site = byId.get(inc.siteId);
    if (!site) continue;
    if (user.role === ROLES.OPERATOR) {
      if (!user.operatorName || site.operatorName !== user.operatorName)
        continue;
    }
    out.push({
      ...inc,
      siteCode: site.code,
      siteName: site.name,
      county: site.county,
    });
  }
  out.sort((a, b) => b.occurredAt - a.occurredAt);
  return out;
}

/** The caller-visible inspections feed, enriched — the exact body of the old
 *  inspections.list fetcher. */
/** One row of the keyset incident page (feed + CSV export). */
export type IncidentPageRow = Incident & {
  siteCode: string;
  siteName: string;
  county: string;
};

/** Lineage of a revised inspection (migration 0098). */
export type RevisionContext = {
  previous?: {
    _id: string;
    status: string;
    reviewNote?: string;
    reviewedAt?: number;
    revisionNumber: number;
  };
  next?: { _id: string; status: string; revisionNumber: number };
};

/** What carries over when an inspection is started to revise a rejected one. */
export type RevisionSeed = {
  previousId: string;
  templateVersion?: number;
  answers: Record<string, unknown>;
  notes?: string;
  reason?: string;
};

export type InspectionListRow = {
  _id: string;
  siteId: string;
  siteCode: string;
  siteName: string;
  county: string;
  status: Inspection["status"];
  submittedAt?: number;
  createdAt: number;
  inspectorId: string;
  /** Started from an assignment? Undefined until the list function reports it
   *  (migration 0089), so an unknown is never shown as "unassigned". */
  assigned?: boolean;
  /** 1 = first attempt; 2+ = a revision of a rejected inspection (0095). */
  revisionNumber?: number;
};

async function fetchInspections(
  user: UserProfile,
): Promise<InspectionListRow[]> {
  const [inspRaw, siteRaw] = await Promise.all([
    allRows<AnyRow>("inspections"),
    allRows<AnyRow>("sites"),
  ]);
  const byId = new Map(siteRaw.map((r) => [r.id as string, mapSite(r)]));
  const out: InspectionListRow[] = [];
  for (const r of inspRaw) {
    const insp = mapInspection(r);
    const site = byId.get(insp.siteId);
    if (!site) continue;
    if (!canAccessSite(user, site)) continue;
    if (
      user.role === ROLES.INSPECTOR &&
      user.scope !== "national" &&
      insp.inspectorId !== user.uid
    ) {
      continue;
    }
    out.push({
      _id: insp._id,
      siteId: insp.siteId,
      siteCode: site.code,
      siteName: site.name,
      county: site.county,
      status: insp.status,
      submittedAt: insp.submittedAt,
      createdAt: insp.createdAt,
      inspectorId: insp.inspectorId,
      assigned: insp.assignmentId !== undefined,
      revisionNumber: insp.revisionNumber,
    });
  }
  out.sort((a, b) => b.createdAt - a.createdAt);
  return out;
}

/** The caller-visible compliance feed, enriched — the exact body of the old
 *  inspections.listMyCorrectiveActions fetcher. */
export type ComplianceListRow = CorrectiveAction & {
  findingTitle: string;
  findingSeverity: Finding["severity"];
  siteCode: string;
  siteName: string;
  county: string;
};

/** May the signed-in company member work corrective actions? true / false from
 *  the database rule (migration 0046); null when the rule is not deployed yet
 *  (release order) — callers then fall back to the older server checks. */
async function memberMayWorkCorrectiveActions(): Promise<boolean | null> {
  const { data, error } = await supabase.rpc("mg_can_work_corrective_actions");
  if (error) {
    if (error.code === "PGRST202" || /could not find the function/i.test(error.message ?? "")) return null;
    throw backendError(error);
  }
  return data === true;
}

async function fetchCompliance(
  user: UserProfile,
): Promise<ComplianceListRow[]> {
  const [caRaw, findingRaw, siteRaw] = await Promise.all([
    allRows<AnyRow>("corrective_actions"),
    allRows<AnyRow>("findings"),
    allRows<AnyRow>("sites"),
  ]);
  const findings = new Map(
    findingRaw.map((r) => [r.id as string, mapFinding(r)]),
  );
  const sites = new Map(siteRaw.map((r) => [r.id as string, mapSite(r)]));
  const out: ComplianceListRow[] = [];
  for (const r of caRaw) {
    const ca = mapCA(r);
    const site = sites.get(ca.siteId);
    if (!site || !canAccessSite(user, site)) continue;
    const finding = findings.get(ca.findingId);
    out.push({
      ...ca,
      findingTitle: finding?.title ?? "Compliance finding",
      findingSeverity: finding?.severity ?? "medium",
      siteCode: site.code,
      siteName: site.name,
      county: site.county,
    });
  }
  // Openest obligations first: open/in_progress/submitted before decided
  // ones, then by soonest deadline.
  const openRank = (s: CorrectiveAction["status"]) =>
    s === "open"
      ? 0
      : s === "in_progress"
        ? 1
        : s === "submitted"
          ? 2
          : s === "escalated"
            ? 3
            : 4;
  out.sort(
    (a, b) => openRank(a.status) - openRank(b.status) || a.dueAt - b.dueAt,
  );
  return out;
}

// --- SEC-4 v2 mappers: 0014 RPC payloads (camelCase jsonb) → feed shapes ---

/** mg_incidents_page row → the enriched incident shape listIncidents returns
 *  (fields coerced; the cursor pair stays in the raw row). */
function mapIncidentPageRow(r: AnyRow): Incident & {
  siteCode: string;
  siteName: string;
  county: string;
} {
  return {
    _id: String(r._id),
    siteId: r.siteId as string,
    type: r.type as Incident["type"],
    severity: r.severity as Incident["severity"],
    description: r.description as string,
    occurredAt: numOf(r.occurredAt),
    fatalities: r.fatalities == null ? undefined : Number(r.fatalities),
    injured: r.injured == null ? undefined : Number(r.injured),
    status: r.status as Incident["status"],
    reportedById: r.reportedById as string,
    reportSource: r.reportSource as Incident["reportSource"],
    createdAt: numOf(r.createdAt),
    siteCode: r.siteCode as string,
    siteName: r.siteName as string,
    county: r.county as string,
  };
}

/** mg_inspections_page row → the InspectionListRow shape. */
function mapInspectionPageRow(r: AnyRow): InspectionListRow {
  return {
    _id: String(r._id),
    siteId: r.siteId as string,
    siteCode: r.siteCode as string,
    siteName: r.siteName as string,
    county: r.county as string,
    status: r.status as Inspection["status"],
    submittedAt: r.submittedAt == null ? undefined : numOf(r.submittedAt),
    createdAt: numOf(r.createdAt),
    inspectorId: r.inspectorId as string,
    // Absent key = the database has not been updated yet (0089): unknown.
    assigned: "assignmentId" in r ? r.assignmentId != null : undefined,
    // Absent key = the database has not been updated yet (0095): unknown.
    revisionNumber: typeof r.revisionNumber === "number" ? r.revisionNumber : undefined,
  };
}

/** mg_compliance_page row → the export/feed page shape (the exact columns
 *  the §9 compliance export serializes; the live feed keeps its richer
 *  ComplianceListRow). */
export type CompliancePageRow = {
  _id: string;
  siteId: string;
  findingId: string;
  description: string;
  status: CorrectiveAction["status"];
  dueAt: number;
  operatorNote?: string;
  createdAt: number;
  findingTitle: string;
  findingSeverity: Finding["severity"];
  siteCode: string;
  siteName: string;
  county: string;
};

function mapCompliancePageRow(r: AnyRow): CompliancePageRow {
  return {
    _id: String(r._id),
    findingId: r.findingId as string,
    siteId: r.siteId as string,
    description: r.description as string,
    status: r.status as CorrectiveAction["status"],
    dueAt: numOf(r.dueAt),
    operatorNote:
      r.operatorNote == null ? undefined : (r.operatorNote as string),
    createdAt: numOf(r.createdAt),
    findingTitle:
      r.findingTitle == null
        ? "Compliance finding"
        : (r.findingTitle as string),
    findingSeverity: (r.findingSeverity ?? "medium") as Finding["severity"],
    siteCode: r.siteCode as string,
    siteName: r.siteName as string,
    county: r.county as string,
  };
}

// --- SEC-4 v2: the explainer's sentence builder + the mg_risk_explanation
// mapper (shared by the RPC path; the fallback builds the same response
// inline from computeRiskFactors' factors).

/** The explainer's sentence list — the fixed, factor-grounded text (doc 08:
 *  cite-or-abstain; every sentence names the records it is grounded in). */
function explanationSentences(factors: RiskFactor[]): {
  factor: string;
  points: number;
  recordIds: string[];
  text: string;
}[] {
  return factors.map((f) => ({
    factor: f.label,
    points: f.points,
    recordIds: f.recordIds,
    text: `${f.label} contribute${f.points === 1 ? "s" : ""} ${f.points} point${f.points === 1 ? "" : "s"} to the indicator at this site.`,
  }));
}

/** mg_risk_explanation payload → the explainer response. The factors are the
 *  ones the DATABASE built under the selected config version (mg_risk_build);
 *  the id arrays become the per-sentence citations. Nothing here multiplies a
 *  weight — the config is read, never re-derived. */
function explanationFromRow(row: AnyRow): {
  siteId: string;
  generatedAt: number;
  abstained: boolean;
  summary: string | null;
  citations: string[];
  sentences: {
    factor: string;
    points: number;
    recordIds: string[];
    text: string;
  }[];
  disclaimer: string;
  configVersion: number | null;
  configEffectiveFrom: number | null;
} {
  const { score, factors } = factorsFromBuilt(
    { score: row.score, factors: row.factors },
    {
      allFindingIds: strArr(row.allFindingIds),
      lowIds: strArr(row.lowIds),
      mediumIds: strArr(row.mediumIds),
      highIds: strArr(row.highIds),
      criticalIds: strArr(row.criticalIds),
      overdueCaIds: strArr(row.overdueCaIds),
      lateClosedCaIds: strArr(row.lateClosedCaIds),
      fatalityIds: strArr(row.fatalityIds),
      seriousIncidentIds: strArr(row.seriousIncidentIds),
      envAlertIds: strArr(row.envAlertIds),
    },
  );
  const citations = [...new Set(factors.flatMap((f) => f.recordIds))].sort();
  const configVersion =
    row.configVersion == null ? null : numOf(row.configVersion);
  const configEffectiveFrom = toMsOrNull(row.configEffectiveFrom) ?? null;
  // Cite-or-abstain: with no factors there is nothing to explain — abstain
  // rather than invent a narrative.
  if (factors.length === 0) {
    return {
      siteId: String(row.siteId),
      generatedAt: Date.now(),
      abstained: true,
      summary: null,
      citations: [],
      sentences: [],
      disclaimer: AI_DISCLAIMER,
      configVersion,
      configEffectiveFrom,
    };
  }
  return {
    siteId: String(row.siteId),
    generatedAt: Date.now(),
    abstained: false,
    summary: `The risk indicator of ${score} for ${row.name} (${row.code}) is the sum of ${factors.length} recorded factor${factors.length === 1 ? "" : "s"}; each sentence below names the record it is grounded in.`,
    citations,
    sentences: explanationSentences(factors),
    disclaimer: AI_DISCLAIMER,
    configVersion,
    configEffectiveFrom,
  };
}

function mapRiskConfigVersion(r: AnyRow): RiskConfigVersion {
  return {
    id: String(r.id),
    version: numOf(r.version),
    weights: r.weights as RiskWeights,
    lookbackDays: numOf(r.historical_lookback_days),
    effectiveFrom: toMsOrNull(r.effective_from) ?? 0,
    changeNote: String(r.change_note ?? ""),
    createdBy: r.created_by == null ? null : String(r.created_by),
    createdAt: toMsOrNull(r.created_at) ?? 0,
  };
}

/** Strip path separators / control chars so a name can never create sub-paths or
 *  break the `{rowId}__{fileName}` join the storage read policy parses. */
export function sanitizeEvidenceFileName(name: string): string {
  const base = (name ?? "").split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .replace(/[^\w.\- ()]/g, "_")
    .replace(/\.{2,}/g, ".")
    .trim()
    .slice(-120);
  return cleaned.replace(/^\.+/, "") || "file";
}

function evidenceKindByMime(mime: string): EvidenceKind {
  const m = mime.toLowerCase();
  if (m.startsWith("image/")) return "photo";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  return "document";
}

export interface CommandCenterStats {
  scope: string;
  sites: number;
  activeSites: number;
  inspectionsTotal: number;
  inspectionsUnderReview: number;
  findingsTotal: number;
  findingsCriticalOpen: number;
  correctiveActionsOpen: number;
  correctiveActionsOverdue: number;
  incidentsTotal: number;
  fatalities: number;
  envAlerts: number;
  envByCategory: Record<string, number>;
  communityReports: number;
  communityReportsPending: number;
  inspectionCoveragePct: number;
  countyCounts: Record<string, number>;
  incidentTypes: Record<string, number>;
  // From migration 0110; absent on a database that has not had it applied yet.
  findingsOpen?: number;
  correctiveActionsAwaitingReview?: number;
  envAlertsByCategory?: Record<string, number>;
  communityByStatus?: Record<string, number>;
  communityByCategory?: Record<string, number>;
}

/** SEC-4 — field-by-field coercion for the mg_command_center_stats RPC
 *  payload (jsonb arrives as plain JSON). Every figure becomes a finite
 *  number and every group-by a number map, so no downstream UI math can
 *  ever see undefined/NaN. Key names match the SQL jsonb_build_object
 *  keys exactly; the scope falls back to the caller's profile only if the
 *  RPC somehow omitted it. */
function mapCommandCenterStats(
  raw: unknown,
  scope: string | null | undefined,
): CommandCenterStats {
  const r = (raw ?? {}) as Record<string, unknown>;
  const n = (v: unknown): number => {
    const x = typeof v === "number" ? v : Number(v);
    return Number.isFinite(x) ? x : 0;
  };
  const m = (v: unknown): Record<string, number> => {
    const out: Record<string, number> = {};
    if (v && typeof v === "object") {
      for (const [k, val] of Object.entries(v as Record<string, unknown>))
        out[k] = n(val);
    }
    return out;
  };
  return {
    scope:
      typeof r.scope === "string" && r.scope ? r.scope : (scope ?? "national"),
    sites: n(r.sites),
    activeSites: n(r.activeSites),
    inspectionsTotal: n(r.inspectionsTotal),
    inspectionsUnderReview: n(r.inspectionsUnderReview),
    findingsTotal: n(r.findingsTotal),
    findingsCriticalOpen: n(r.findingsCriticalOpen),
    correctiveActionsOpen: n(r.correctiveActionsOpen),
    correctiveActionsOverdue: n(r.correctiveActionsOverdue),
    incidentsTotal: n(r.incidentsTotal),
    fatalities: n(r.fatalities),
    envAlerts: n(r.envAlerts),
    envByCategory: m(r.envByCategory),
    communityReports: n(r.communityReports),
    communityReportsPending: n(r.communityReportsPending),
    inspectionCoveragePct: n(r.inspectionCoveragePct),
    countyCounts: m(r.countyCounts),
    incidentTypes: m(r.incidentTypes),
    ...(r.findingsOpen === undefined
      ? {}
      : {
          findingsOpen: n(r.findingsOpen),
          correctiveActionsAwaitingReview: n(r.correctiveActionsAwaitingReview),
          envAlertsByCategory: m(r.envAlertsByCategory),
          communityByStatus: m(r.communityByStatus),
          communityByCategory: m(r.communityByCategory),
        }),
  };
}

// ---------------------------------------------------------------------------
// LIVE QUERIES — fetch once, then push-refresh via Postgres realtime
//
// PERF CONTRACT:
//  - The fetcher runs ONCE on subscribe, then at most once per burst of
//    realtime events (300ms trailing debounce), never concurrently.
//  - authBound (default true): the result depends on the signed-in user, so
//    the shared cache re-derives it after sign-in/out or profile changes.
//  - RLS scopes every list server-side; the client adds no correctness
//    filters of its own.
// ---------------------------------------------------------------------------

/** In-process "this client just wrote to these tables" signal.
 *
 *  Realtime (postgres_changes) is best-effort: it can be disabled for a
 *  project, not yet connected, or delayed — and the shared query cache keeps a
 *  screen's last result for 90 s after you leave it. Without this, saving a
 *  site's position and going straight back to the map replays the OLD map
 *  until an event that may never arrive. A write made by THIS client therefore
 *  tells every live query watching those tables to re-read right away
 *  (realtime still covers changes made by other people). */
const localWriteListeners = new Set<(tables: readonly string[]) => void>();

function onLocalWrite(
  listener: (tables: readonly string[]) => void,
): () => void {
  localWriteListeners.add(listener);
  return () => {
    localWriteListeners.delete(listener);
  };
}

export function notifyLocalWrite(...tables: string[]): void {
  for (const listener of [...localWriteListeners]) listener(tables);
}

/** Tables the National map reads — a manual "Refresh" re-reads all of them. */
const MAP_TABLES = [
  "sites",
  "incidents",
  "inspections",
  "environmental_observations",
  "community_reports",
  "admin_boundaries",
  "site_boundaries",
] as const;

/** Every table a live() query watches — a global manual refresh re-reads all
 *  of them. Each screen's watcher debounces (300 ms) and single-flights, so
 *  this only re-fetches data that is currently on screen. */
const ALL_LIVE_TABLES = [
  "admin_boundaries",
  "audit_log",
  "community_reports",
  "corrective_actions",
  "emergency_alerts",
  "environmental_observations",
  "evidence",
  "findings",
  "incidents",
  "inspection_assignments",
  "inspection_templates",
  "inspections",
  "notifications",
  "organizations",
  "profiles",
  "public_feedback",
  "report_tracking",
  "risk_config_versions",
  "site_boundaries",
  "site_registration_requests",
  "sites",
] as const;

/** Force every mounted screen to re-read its data from the server now (the
 *  header's refresh button). */
export function refreshAllData(): void {
  notifyLocalWrite(...ALL_LIVE_TABLES);
}

/** Force the map's data to re-read now (the page's Refresh button). */
export function refreshMapFeatures(): void {
  notifyLocalWrite(...MAP_TABLES);
}

// ---------------------------------------------------------------------------
// READ RELIABILITY — a stalled request must never leave a screen waiting forever
//
// On mobile data, captive Wi-Fi, a tab resuming from the background or a held
// auth lock, a request can STALL: it neither succeeds nor fails. The retry
// loops below only re-ran after a thrown error, so a stalled first read left
// `inFlight` set forever — one request, no retry, a permanent "Still loading
// your account". Every read now has a time limit, the real reason is recorded
// for the screen to show (a phone has no console), and a returning tab or a
// restored connection re-reads immediately instead of waiting out a backoff.
// ---------------------------------------------------------------------------

const DOC_READ_TIMEOUT_MS = 15_000; // one small row (profile, site)
const LIST_READ_TIMEOUT_MS = 30_000; // paged lists / multi-table feeds
/** Re-read on resume only when the last good read is older than this. */
const RESUME_STALE_MS = 60_000;
/** A read already in flight for this long when the tab returns is presumed
 *  dead (the OS froze the page and its sockets) and is replaced, not awaited. */
const RESUME_STALL_MS = 5_000;

let testReadTimeoutMs: number | null = null;
/** TEST HOOK ONLY: shrink every read time limit so a stall is observable. */
export function __testSetReadTimeout(ms: number | null): void {
  testReadTimeoutMs = ms;
}
const readTimeout = (fallback: number, requested?: number) =>
  testReadTimeoutMs ?? requested ?? fallback;

export class ReadTimeoutError extends Error {
  constructor(ms: number) {
    super(
      `The server did not answer within ${ms >= 1000 ? Math.round(ms / 1000) : ms / 1000} seconds.`,
    );
    this.name = "ReadTimeoutError";
  }
}

/** Lets the caller give up on an attempt early (see the resume handlers). */
interface Abandonable {
  abandon?: () => void;
}

/** Race `work` against a time limit. `onTimeout` should cancel the request
 *  (abort its signal) so the socket is freed, not just abandoned. */
/** One readable line for any thrown value (Error, Supabase error object, string). */
function describeError(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (typeof e === "string") return e;
  const m = (e as { message?: unknown } | null)?.message;
  return typeof m === "string" && m ? m : "unknown error";
}

function withReadTimeout<T>(
  work: PromiseLike<T>,
  ms: number,
  onTimeout?: () => void,
  handle?: Abandonable,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let done = false;
    const finish = (settle: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      settle();
    };
    const timer = setTimeout(
      () =>
        finish(() => {
          onTimeout?.();
          reject(new ReadTimeoutError(ms));
        }),
      ms,
    );
    if (handle) {
      handle.abandon = () =>
        finish(() => {
          onTimeout?.();
          reject(
            new Error(
              "The request was interrupted (the app was in the background or the connection changed).",
            ),
          );
        });
    }
    Promise.resolve(work).then(
      (v) => finish(() => resolve(v)),
      (e) => finish(() => reject(e)),
    );
  });
}

// ---- what went wrong, for the screen -------------------------------------

export interface LoadProblem {
  /** The table(s) being read, e.g. "profiles". */
  scope: string;
  /** Plain message — never a URL or a credential. */
  message: string;
  at: number;
}

const loadProblems = new Map<string, LoadProblem>();
let loadProblemSnapshot: readonly LoadProblem[] = [];
const loadProblemListeners = new Set<() => void>();

function emitLoadProblems(): void {
  // A NEW array each change: useSyncExternalStore needs a stable snapshot
  // identity between changes and a different one after.
  loadProblemSnapshot = [...loadProblems.values()].sort((a, b) => b.at - a.at);
  for (const l of [...loadProblemListeners]) l();
}

function describeProblem(err: unknown): string {
  let raw =
    err instanceof Error
      ? err.message
      : typeof err === "string"
        ? err
        : "Unknown error";
  const text = raw.trim();
  if (text.startsWith("{")) {
    // A server error body that arrived as text: show its message (and code),
    // not the JSON.
    try {
      const body = JSON.parse(text) as { message?: unknown; code?: unknown };
      if (typeof body.message === "string" && body.message.trim()) {
        raw =
          typeof body.code === "string" && body.code
            ? `${body.message} (${body.code})`
            : body.message;
      }
    } catch {
      /* not JSON after all — fall through with the text as is */
    }
  } else if (/^<(!doctype|html|\?xml)/i.test(text)) {
    // A gateway/CDN error page: never paste markup onto a phone screen.
    raw = "The server returned an error page instead of data.";
  }
  return raw.replace(/\s+/g, " ").trim().slice(0, 200) || "Unknown error";
}

function reportLoadProblem(scope: string, err: unknown): void {
  loadProblems.set(scope, {
    scope,
    message: describeProblem(err),
    at: Date.now(),
  });
  emitLoadProblems();
}

function clearLoadProblem(scope: string): void {
  if (loadProblems.delete(scope)) emitLoadProblems();
}

export function getLoadProblems(): readonly LoadProblem[] {
  return loadProblemSnapshot;
}

export function subscribeLoadProblems(listener: () => void): () => void {
  loadProblemListeners.add(listener);
  return () => {
    loadProblemListeners.delete(listener);
  };
}

// ---- resume: tab visible again / connection restored ---------------------

const resumeListeners = new Set<() => void>();

function onResume(listener: () => void): () => void {
  resumeListeners.add(listener);
  return () => {
    resumeListeners.delete(listener);
  };
}

export function notifyResume(): void {
  for (const l of [...resumeListeners]) l();
}

if (typeof window !== "undefined" && typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible") notifyResume();
  });
  window.addEventListener("online", notifyResume);
  // Restored from the back/forward cache: timers were frozen, sockets are dead.
  window.addEventListener("pageshow", (e) => {
    if ((e as PageTransitionEvent).persisted) notifyResume();
  });
}

function live<T>(
  fetcher: () => Promise<T>,
  watch: string[],
  opts?: { authBound?: boolean; timeoutMs?: number },
): QueryHandle<T> {
  const authBound = opts?.authBound !== false;
  const scope = watch.join(",") || "data";
  return {
    authBound,
    subscribe(cb) {
      let cancelled = false;
      let inFlight = false;
      let dirty = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      let attempts = 0;
      let failing = false;
      let lastOkAt = 0;
      let inFlightSince = 0;
      const attemptHandle: Abandonable = {};
      const unsubs: (() => void)[] = [];
      let watchersReady = false;

      const onWatchEvent = () => {
        if (cancelled) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          void run();
        }, 300);
      };
      const offLocalWrite = onLocalWrite((tables) => {
        if (tables.some((t) => watch.includes(t))) onWatchEvent();
      });
      // Tab visible again / connection restored: don't wait out a backoff (or a
      // dead request) — re-read now if the last read failed or has gone stale.
      const offResume = onResume(() => {
        if (cancelled) return;
        const stalled =
          inFlight &&
          Date.now() - inFlightSince >
            Math.min(
              RESUME_STALL_MS,
              readTimeout(LIST_READ_TIMEOUT_MS, opts?.timeoutMs) / 3,
            );
        if (!stalled && !failing && Date.now() - lastOkAt < RESUME_STALE_MS)
          return;
        attempts = 0;
        if (retryTimer) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        if (stalled) {
          // Replace the dead attempt: abandoning it ends the in-flight run, and
          // `dirty` makes that run start the fresh one straight away.
          dirty = true;
          attemptHandle.abandon?.();
          return;
        }
        void run();
      });

      const setupWatchers = () => {
        if (watchersReady || cancelled || watch.length === 0) return;
        watchersReady = true;
        try {
          const uid = authUserId();
          let channel = supabase.channel(
            `mg:${watch.join("|")}:${uid ?? "anon"}`,
          );
          for (const table of watch) {
            channel = channel.on(
              "postgres_changes",
              { event: "*", schema: "public", table },
              onWatchEvent,
            );
          }
          channel.subscribe();
          unsubs.push(() => {
            void supabase.removeChannel(channel);
          });
        } catch {
          // Realtime is best-effort; the initial fetch already ran.
        }
      };

      const run = async () => {
        if (cancelled) return;
        if (inFlight) {
          dirty = true;
          return;
        }
        inFlight = true;
        inFlightSince = Date.now();
        try {
          const value = await withReadTimeout(
            fetcher(),
            readTimeout(LIST_READ_TIMEOUT_MS, opts?.timeoutMs),
            undefined,
            attemptHandle,
          );
          if (!cancelled) {
            attempts = 0;
            failing = false;
            lastOkAt = Date.now();
            clearLoadProblem(scope);
            cb(value);
          }
        } catch (err) {
          console.error("[backend] query failed:", err);
          if (!cancelled) {
            failing = true;
            reportLoadProblem(scope, err);
            cb(undefined); // no value yet — consumers stay in "loading"
            // SELF-HEAL: without this retry the FIRST failure bricked the
            // screen forever — the shared cache reads the error's
            // `undefined` as "still loading" and nothing ever re-ran the
            // fetcher (the "loads forever" failure mode). Capped backoff:
            // 1s, 2s, 4s, 8s, 16s, then every 30s.
            attempts += 1;
            const delay = Math.min(30_000, 1_000 * 2 ** Math.min(attempts, 5));
            // A re-run is already queued (`dirty`): don't also schedule a backoff.
            // `cb(undefined)` above may itself have unsubscribed (a one-shot
            // reader): scheduling a retry then would leak a loop that keeps
            // reading for a subscriber that no longer exists.
            if (!dirty && !cancelled) {
              retryTimer = setTimeout(() => {
                retryTimer = null;
                void run();
              }, delay);
            }
          }
        } finally {
          inFlight = false;
          if (!cancelled) setupWatchers();
          if (dirty && !cancelled) {
            dirty = false;
            timer = setTimeout(() => {
              timer = null;
              void run();
            }, 100);
          }
        }
      };
      void run();
      return () => {
        cancelled = true;
        offLocalWrite();
        offResume();
        if (timer) clearTimeout(timer);
        if (retryTimer) clearTimeout(retryTimer);
        for (const u of unsubs) u();
      };
    },
  };
}

/** Single-row live query: true push reactivity via a filtered realtime
 *  subscription. Used for the user profile and public stats. */
function liveDoc<T>(
  getTarget: () => { table: string; column: string; value: string } | null,
  mapRow: (r: AnyRow) => T,
  opts?: { authBound?: boolean },
): QueryHandle<T | null> {
  const authBound = opts?.authBound !== false;
  return {
    authBound,
    subscribe(cb) {
      let cancelled = false;
      const target = getTarget();
      if (!target) {
        cb(null);
        return () => {};
      }
      const { table, column, value } = target;

      const unsubs: (() => void)[] = [];
      let timer: ReturnType<typeof setTimeout> | null = null;
      let inFlight = false;
      let dirty = false;
      let retryTimer: ReturnType<typeof setTimeout> | null = null;
      let attempts = 0;
      let failing = false;
      let lastOkAt = 0;
      let inFlightSince = 0;
      const attemptHandle: Abandonable = {};

      const onWatchEvent = () => {
        if (cancelled) return;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          void run();
        }, 300);
      };
      // NOT kept in `unsubs`: its emptiness means "realtime channel not set up".
      const offLocalWrite = onLocalWrite((tables) => {
        if (tables.includes(table)) onWatchEvent();
      });
      // Tab visible again / connection restored: re-read now if the last read
      // failed or has gone stale, instead of waiting out a backoff.
      const offResume = onResume(() => {
        if (cancelled) return;
        const stalled =
          inFlight &&
          Date.now() - inFlightSince >
            Math.min(RESUME_STALL_MS, readTimeout(DOC_READ_TIMEOUT_MS) / 3);
        if (!stalled && !failing && Date.now() - lastOkAt < RESUME_STALE_MS)
          return;
        attempts = 0;
        if (retryTimer) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        if (stalled) {
          // Replace the dead attempt: abandoning it ends the in-flight run, and
          // `dirty` makes that run start the fresh one straight away.
          dirty = true;
          attemptHandle.abandon?.();
          return;
        }
        void run();
      });

      const run = async () => {
        if (inFlight) {
          dirty = true;
          return;
        }
        inFlight = true;
        inFlightSince = Date.now();
        // The request is CANCELLED on timeout (not merely abandoned), so a
        // stalled socket is freed and the retry starts clean.
        const abort = new AbortController();
        try {
          const { data, error } = await withReadTimeout(
            supabase
              .from(table)
              .select("*")
              .eq(column, value)
              .abortSignal(abort.signal)
              .maybeSingle(),
            readTimeout(DOC_READ_TIMEOUT_MS),
            () => abort.abort(),
            attemptHandle,
          );
          if (error) throw backendError(error);
          const v = data ? mapRow(data) : null;
          if (!cancelled) {
            attempts = 0;
            failing = false;
            lastOkAt = Date.now();
            clearLoadProblem(table);
            cb(v);
          }
        } catch (err) {
          console.error("[backend] doc query failed:", err);
          if (!cancelled) {
            failing = true;
            reportLoadProblem(table, err);
            // An ERROR is not "no row": emitting null here pushed signed-in
            // users into the wrong empty state ("no portal role assigned")
            // on a transient failure. Stay silent — the document keeps
            // loading — and retry with the same capped backoff.
            attempts += 1;
            const delay = Math.min(30_000, 1_000 * 2 ** Math.min(attempts, 5));
            // A re-run is already queued (`dirty`): don't also schedule a backoff.
            if (!dirty) {
              retryTimer = setTimeout(() => {
                retryTimer = null;
                void run();
              }, delay);
            }
          }
        } finally {
          inFlight = false;
          if (!cancelled && unsubs.length === 0) {
            try {
              let channel = supabase.channel(`mg:${table}:${column}:${value}`);
              channel = channel.on(
                "postgres_changes",
                {
                  event: "*",
                  schema: "public",
                  table,
                  filter: `${column}=eq.${value}`,
                },
                onWatchEvent,
              );
              channel.subscribe();
              unsubs.push(() => {
                void supabase.removeChannel(channel);
              });
            } catch {
              /* best-effort */
            }
          }
          if (dirty && !cancelled) {
            dirty = false;
            void run();
          }
        }
      };
      void run();
      return () => {
        cancelled = true;
        offLocalWrite();
        offResume();
        if (timer) clearTimeout(timer);
        if (retryTimer) clearTimeout(retryTimer);
        for (const u of unsubs) u();
      };
    },
  };
}

// ---------------------------------------------------------------------------
// AUTH
// ---------------------------------------------------------------------------

/** Map Supabase auth errors to the stable message tokens Auth.tsx renders. */
export function authErrorMessage(
  err: { message?: string; status?: number; code?: string } | null | undefined,
): string {
  const m = (err?.message ?? "").toLowerCase();
  if (m.includes("invalid login credentials")) return "INCORRECT_CREDENTIALS";
  if (m.includes("email not confirmed")) return "EMAIL_NOT_CONFIRMED";
  if (m.includes("already registered") || m.includes("already exists"))
    return "EMAIL_IN_USE";
  if (m.includes("password should be at least") || m.includes("weak_password"))
    return "WEAK_PASSWORD";
  if (m.includes("over_email_send_rate_limit") || m.includes("email rate limit"))
    return "EMAIL_RATE_LIMIT";
  if (m.includes("over_request_rate_limit") || m.includes("too many"))
    return "TOO_MANY_ATTEMPTS";
  if (m.includes("anonymous sign-ins are disabled") || m.includes("anonymous"))
    return "ANON_DISABLED";
  if (m.includes("signups not allowed")) return "SIGNUPS_DISABLED";
  // Password-recovery failures (set-new-password step).
  if (m.includes("auth session missing") || m.includes("session_not_found") || m.includes("jwt expired"))
    return "RECOVERY_EXPIRED";
  if (m.includes("different from the old password") || m.includes("same_password"))
    return "SAME_PASSWORD";
  if (m.includes("aal2") || m.includes("insufficient_aal")) return "MFA_REQUIRED";
  // A login that exists but has been closed (account deletion with records kept).
  if (m.includes("banned") || err?.code === "user_banned") return "ACCOUNT_DISABLED";
  // The auth service itself failed (e.g. "Database error querying schema"): never
  // pass its internals on to the screen.
  if (
    m.includes("database error") ||
    m.includes("querying schema") ||
    err?.code === "unexpected_failure" ||
    (typeof err?.status === "number" && err.status >= 500)
  )
    return "AUTH_SERVICE_ERROR";
  return err?.message ?? "AUTH_FAILED";
}

// ---------------------------------------------------------------------------
// ACCOUNT RECOVERY + MFA — Gap Closure Directive Gap #4 (docs/04 gap 2).
// Password reset (request + set) and TOTP factor lifecycle over the GoTrue
// helpers in src/lib/supabase.ts. Recovery CODES and WebAuthn/phone factors
// are NOT implemented (documented residual).
// ---------------------------------------------------------------------------

export {
  mfaAal,
  mfaEnrollStart,
  mfaEnrollVerify,
  mfaListFactors,
  mfaSignInVerify,
  mfaUnenroll,
} from "./supabase";
export { validateTemplateSections } from "./template-schema";
export type { MfaAal, MfaEnrollStart, MfaFactor } from "./supabase";

/** Request a password-reset email. Response and timing are identical for
 *  known and unknown addresses (no account enumeration) — Supabase does the
 *  same server-side. The redirect lands on the app ROOT (not a hash route):
 *  supabase-js exchanges the recovery token in the URL fragment before the
 *  router sees it. src/lib/recovery.ts remembers that the session came from a
 *  recovery link and <RecoveryGate> holds the person on the /auth?mode=reset
 *  panel until a new password is set (or they cancel). */
export async function resetPasswordEmail(email: string) {
  // Bun/SSR-safe: tests run the data layer without a DOM.
  const base =
    typeof window !== "undefined"
      ? `${window.location.origin}${window.location.pathname}`
      : "http://localhost:5173/";
  const { error } = await supabase.auth.resetPasswordForEmail(email, {
    redirectTo: base,
  });
  if (error) throw new Error(authErrorMessage(error));
}

/** Set a new password from a recovery session (the email link restores a
 *  privileged session GoTrue treats as aal1 for password update). On success
 *  the pending-recovery hold is released and every OTHER signed-in device is
 *  signed out — the point of a reset is that whoever held the old password
 *  loses access. */
export async function updatePassword(newPassword: string) {
  const { error } = await supabase.auth.updateUser({ password: newPassword });
  if (error) throw new Error(authErrorMessage(error));
  clearRecovery();
  try {
    await supabase.auth.signOut({ scope: "others" });
  } catch {
    /* best effort: the password is already changed */
  }
}

/** Create the profile row for a fresh account (idempotent; the
 *  on_auth_user_created trigger normally does this first). */
/** Approved public content (migration 0051). */
export type PublicContentKind = "glossary_term" | "safety_guidance" | "announcement" | "statistics";
export type ContentStatus = "draft" | "pending_review" | "approved" | "published" | "archived";

export interface PublicContentItem {
  id: string;
  kind: PublicContentKind;
  slug: string;
  language: string;
  title: string;
  summary?: string;
  body: string;
  category?: string;
  data?: { items: { label: string; value: number; as_of: string }[] };
  version: number;
  publishedAt?: number;
}

export interface ContentListItem {
  id: string;
  kind: PublicContentKind;
  slug: string;
  language: string;
  title: string;
  summary?: string;
  category?: string;
  status: ContentStatus;
  version: number;
  authorName?: string;
  editedByName?: string;
  /** true when the signed-in person wrote or last edited it (from mg_content_mine); undefined if unknown. */
  mine?: boolean;
  source?: string;
  publishAt?: number;
  expiresAt?: number;
  publishedAt?: number;
  createdAt: number;
}

export interface ContentDetail {
  id: string;
  kind: PublicContentKind;
  slug: string;
  language: string;
  title: string;
  summary: string | null;
  body: string;
  category: string | null;
  data: { items: { label: string; value: number; as_of: string }[] } | null;
  status: ContentStatus;
  version: number;
  source: string | null;
  publishAt: string | null;
  expiresAt: string | null;
  publishedAt: string | null;
  authorId: string | null;
  editedBy: string | null;
  events: {
    action: string;
    from: string | null;
    to: string | null;
    note: string | null;
    checks: Record<string, boolean> | null;
    at: string;
    actor: string;
  }[];
}

function mapPublicContent(r: AnyRow): PublicContentItem {
  return {
    id: r.id as string,
    kind: r.kind as PublicContentKind,
    slug: r.slug as string,
    language: r.language as string,
    title: r.title as string,
    summary: (r.summary as string | null) ?? undefined,
    body: (r.body as string) ?? "",
    category: (r.category as string | null) ?? undefined,
    data: (r.data as PublicContentItem["data"] | null) ?? undefined,
    version: Number(r.version),
    publishedAt: r.published_at ? Date.parse(r.published_at as string) : undefined,
  };
}

/** One of an account's own linked reports (migration 0049, mg_my_community_reports). */
export interface MyReport {
  id: string;
  trackingCode: string;
  category: string;
  description: string;
  county: string;
  district?: string;
  community?: string;
  status: string;
  createdAt: number;
  reviewedAt?: number;
}

/** An account's own feedback/inquiry with the Ministry's answer (mg_my_feedback). */
export interface MyFeedback {
  id: string;
  kind: "feedback" | "inquiry";
  subject: string;
  message: string;
  status: string;
  response?: string;
  respondedAt?: number;
  createdAt: number;
}

/** Reviewer's view of a feedback item (mg_feedback_queue). */
export interface FeedbackQueueItem extends MyFeedback {
  submitterId?: string;
  internalNote?: string;
}

/** Server-derived session class (migration 0048, mg_my_access_class). */
export type AccessClass =
  | "none"
  | "anonymous_guest"
  | "unregistered"
  | "public_user"
  | "public_user_unverified"
  | "restricted"
  | "company_member"
  | "staff"
  | "unknown";

export async function ensureProfileDoc() {
  const uid = authUserId();
  if (!uid) return;
  const { error } = await supabase
    .from("profiles")
    .upsert({ id: uid }, { onConflict: "id", ignoreDuplicates: true });
  if (error) console.warn("[backend] profile ensure skipped:", error.message);
}

export async function signInEmail(email: string, password: string) {
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw new Error(authErrorMessage(error));
  await ensureProfileDoc();
}

/** Sign in and return whether the account requires a second step. GoTrue's
 *  assurance contract: when a VERIFIED factor exists, a fresh password
 *  session is aal1 while the account requires aal2 — MFA_CHALLENGE_REQUIRED
 *  tells the UI to run the authenticator-code step. profileVersion is
 *  intentionally NOT bumped here (ensureProfileDoc runs post-challenge). */
export async function signInEmailMfaAware(email: string, password: string) {
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw new Error(authErrorMessage(error));
  const aal = await mfaAal();
  if (aal.next === "aal2" && aal.current !== "aal2") {
    return { mfaRequired: true };
  }
  await ensureProfileDoc();
  return { mfaRequired: false };
}

export async function signUpEmail(
  email: string,
  password: string,
  name?: string,
) {
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { data: { name: name ?? null, full_name: name ?? null, display_name: name ?? null } },
  });
  if (error) throw new Error(authErrorMessage(error));
  if (!data.session) {
    throw new Error(
      "CONFIRM_EMAIL: account created — check your inbox to confirm the address before signing in.",
    );
  }
  await ensureProfileDoc();
}

/** Invitee "create your account" step: sets the password and the full name on the
 *  auth account (all metadata keys Supabase clients read) and on the profile row. */
export async function completeInviteAccount(args: { name: string; password: string }) {
  const name = args.name.trim();
  if (name.length < 2) throw new Error("Enter your full name.");
  const { error } = await supabase.auth.updateUser({
    password: args.password,
    data: { name, full_name: name, display_name: name },
  });
  if (error) throw new Error(authErrorMessage(error));
  const uid = authUserId();
  if (uid) {
    const { error: pErr } = await supabase.from("profiles").update({ name }).eq("id", uid);
    if (pErr) throw backendError(pErr);
  }
  bumpProfileVersion();
}

export async function signInGuest() {
  const { error } = await supabase.auth.signInAnonymously();
  if (error)
    throw new Error(
      `ANON_DISABLED: ${authErrorMessage(error)} — guest sign-in requires anonymous sign-ins to be enabled for this Supabase project.`,
    );
  await ensureProfileDoc();
}

export async function signOut() {
  markDeliberateSignOut();
  clearRecovery(); // a deliberate sign-out also abandons a pending password reset
  const leavingUserId = authUserId();
  // Push on sign-out (migration 0090): the server keeps a PERSONAL device reachable (signed out, content-free messages only) and
  // revokes a SHARED one; this runs while the session is still valid.
  await import("./push-lifecycle").then((m) => m.pushSignOutCleanup({ reason: "deliberate" })).catch(() => {});
  await supabase.auth.signOut();
  profileCache = null;
  // Shared-device hygiene: remove cached offline data unless unsynced work is
  // still waiting (never destroy field data that has not reached the server).
  // In-progress report forms follow the same rule as inspection drafts.
  try {
    const m = await import("./offline-queue");
    const wiped = await m.wipeOfflineDataIfSynced();
    if (wiped && leavingUserId) {
      const d = await import("./form-drafts");
      await d.clearAllFormDrafts(leavingUserId);
    }
  } catch {
    /* best effort — never block sign-out */
  }
}

/**
 * Sign out because the person has been inactive (see session-expiry.ts).
 *
 * Unlike signOut(), this deliberately KEEPS everything on the device: the
 * offline queue, inspection drafts and in-progress report forms. The whole
 * point is that a timeout must never cost anyone their work; the sign-in
 * screen says so, and the work is there when they sign back in. (An explicit
 * "Sign out" still follows the shared-device rule above.)
 */
export async function signOutIdle() {
  setSignedOutNotice("idle");
  markDeliberateSignOut();
  clearRecovery();
  // Idle timeout: the device stays registered but is marked signed out, so it only receives content-free messages (emergency
  // alerts without a title) until the same person signs back in. Never costs a field worker the safety channel.
  await import("./push-lifecycle").then((m) => m.pushSignOutCleanup({ reason: "idle" })).catch(() => {});
  await supabase.auth.signOut();
  profileCache = null;
}

// ---------------------------------------------------------------------------
// API SURFACE — identical shape to the previous layer
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// NOTIFICATIONS (§1, Session 9 NTF-1) — derive, then persist state.
//
// CONTENT is still derived at request time from records the caller can read
// (RLS + the client mirror), exactly as in v1. STATE (read / dismissed) is
// persisted per user in public.notifications (migration 0021):
//   * mg_notifications_sync stores each derived item once per source_key and
//     resolves deadline items that are no longer true;
//   * the list returned is the DERIVED set joined to the stored state, minus
//     dismissed items — so nothing the caller can no longer see (reassigned
//     scope, closed CA) can resurface from storage;
//   * a lineage without 0021 degrades to the v1 derived list (everything
//     unread, nothing persisted) with a console warning.
// Delivery channels (email/push/SMS) remain NOT IMPLEMENTED.
// ---------------------------------------------------------------------------

type DerivedNotification = {
  id: string;
  kind:
    | "ca_deadline"
    | "ca_decision"
    | "report_status"
    // created by the database from company-administration events (migration 0034)
    | "org_invitation"
    | "org_request"
    | "org_decision"
    | "org_role"
    | "org_status"
    | "org_site_request"
    | "worker_voice"
    // created by the database when an inspection is assigned (migration 0082)
    | "inspection_assignment"
    | "inspection_decision"
    // a Ministry notice to company administrators (migration 0098)
    | "ministry_notice"
    // a problem report sent to the developers (migration 0108)
    | "help_ticket"
    // a scheduled export is ready to download in the app (migration 0113)
    | "export_ready"
    | "jsa_review";
  /** Deadline notifications are state; the state is part of the stored key so
   *  due-soon → overdue is a NEW (unread, urgent) notification. */
  state?: "overdue" | "soon";
  severity: "info" | "warning" | "urgent";
  title: string;
  body: string;
  linkTo: string;
  at: number;
};

export type NotificationItem = DerivedNotification & {
  /** Persisted row id (equals `id` when persistence is unavailable). */
  notificationId: string;
  read: boolean;
};

const clip = (v: string, n: number) =>
  v.length > n ? v.slice(0, n - 1) + "…" : v;
const notifKey = (d: DerivedNotification) =>
  d.state ? `${d.id}:${d.state}` : d.id;

async function persistNotifications(
  derived: DerivedNotification[],
  user?: Pick<UserProfile, "role">,
): Promise<NotificationItem[]> {
  // Without the database's role check (sync unavailable) a company account gets no corrective-action items rather than
  // items the database never approved for its role (migration 0118).
  const fallback = () =>
    derived
      .filter((d) => !(user?.role === ROLES.OPERATOR && (d.kind === "ca_deadline" || d.kind === "ca_decision")))
      .map((d) => ({ ...d, notificationId: d.id, read: false }));
  if (derived.length === 0) {
    // Still sync so resolved deadline rows are closed out.
    await supabase.rpc("mg_notifications_sync", { p_items: [] });
    return [];
  }
  const capped = derived.slice(0, 500);
  const { error: syncError } = await supabase.rpc("mg_notifications_sync", {
    p_items: capped.map((d) => ({
      source_key: notifKey(d),
      kind: d.kind,
      severity: d.severity,
      title: clip(d.title, 300),
      body: clip(d.body, 1000),
      link_to: d.linkTo,
      event_at: new Date(d.at).toISOString(),
    })),
  });
  if (syncError) {
    console.warn(
      "[backend] mg_notifications_sync unavailable — derived notifications only:",
      syncError.message ?? String(syncError),
    );
    return fallback();
  }
  const rows = await allRows<AnyRow>("notifications");
  const byKey = new Map(rows.map((r) => [r.source_key as string, r]));
  const out: NotificationItem[] = [];
  for (const d of capped) {
    const row = byKey.get(notifKey(d));
    if (!row || row.dismissed_at) continue;
    out.push({
      ...d,
      notificationId: row.id as string,
      read: Boolean(row.read_at),
    });
  }
  return out;
}

/** Notifications the DATABASE created for this account (invitations, join requests,
 *  decisions, role and status changes — migration 0034). Private to the recipient;
 *  text carries company names and role labels only. Tolerates a database that has
 *  not received 0034 (no such rows). */
async function loadOrgNotifications(): Promise<NotificationItem[]> {
  try {
    const rows = await allRows<AnyRow>("notifications");
    return rows
      .filter((r) => isBellKind(String(r.kind ?? "")) && !r.dismissed_at && !r.resolved_at)
      .map((r) => ({
        id: String(r.source_key),
        notificationId: r.id as string,
        kind: r.kind as DerivedNotification["kind"],
        severity: r.severity as DerivedNotification["severity"],
        title: String(r.title),
        body: String(r.body ?? ""),
        linkTo: String(r.link_to),
        at: toMs(r.event_at),
        read: Boolean(r.read_at),
      }));
  } catch {
    return [];
  }
}

async function deriveNotifications(
  user: UserProfile,
): Promise<DerivedNotification[]> {
  const now = Date.now();
  const DAY = 86_400_000;
  const out: DerivedNotification[] = [];

  // 1. Corrective-action deadlines in the caller's scope. For operators
  //    this is their tenant's obligations; for staff their own scope —
  //    the same scoped feeds the portal pages use.
  const [caRaw, findingRaw, siteRaw] = await Promise.all([
    allRows<AnyRow>("corrective_actions"),
    allRows<AnyRow>("findings"),
    allRows<AnyRow>("sites"),
  ]);
  const findings = new Map(
    findingRaw.map((r) => [r.id as string, mapFinding(r)]),
  );
  const sites = new Map(siteRaw.map((r) => [r.id as string, mapSite(r)]));
  for (const r of caRaw) {
    const ca = mapCA(r);
    if (ca.status !== "open" && ca.status !== "in_progress") continue;
    const site = sites.get(ca.siteId);
    if (!site || !canAccessSite(user, site)) continue;
    const finding = findings.get(ca.findingId);
    const dueMs = ca.dueAt - now;
    const isOverdue = dueMs < 0;
    if (!isOverdue && dueMs > 3 * DAY) continue; // due-soon window: ≤3d
    const siteLabel = `${site.code} ${site.name}`;
    out.push({
      id: `ca-${ca._id}`,
      kind: "ca_deadline",
      state: isOverdue ? "overdue" : "soon",
      severity: isOverdue ? "urgent" : "warning",
      title: isOverdue
        ? `Overdue corrective action at ${siteLabel}`
        : `Corrective action due soon at ${siteLabel}`,
      body: `${finding?.title ?? "Compliance finding"} — ${ca.description}`,
      linkTo:
        user.role === ROLES.OPERATOR
          ? "/operate/corrective-actions"
          : `/portal/sites/${site._id}`,
      at: ca.dueAt,
    });
  }

  // 2. Reviewer decisions on corrective actions the caller opened —
  //    the operator learns their response was verified/closed/escalated.
  if (user.role === ROLES.OPERATOR && user.operatorName) {
    for (const r of caRaw) {
      const ca = mapCA(r);
      if (ca.openedById !== user.uid) continue;
      if (
        ca.status !== "verified" &&
        ca.status !== "closed" &&
        ca.status !== "escalated"
      )
        continue;
      // Persisted inbox: decisions older than 30 days are history (the audit
      // log serves it), not notifications.
      if (now - (ca.closedAt ?? ca.dueAt) > 30 * DAY) continue;
      const site = sites.get(ca.siteId);
      if (!site) continue;
      out.push({
        id: `cad-${ca._id}`,
        kind: "ca_decision",
        severity: ca.status === "escalated" ? "urgent" : "info",
        title:
          ca.status === "escalated"
            ? `Corrective action ESCALATED at ${site.code} ${site.name}`
            : `Corrective action ${ca.status} at ${site.code} ${site.name}`,
        body: ca.description,
        linkTo: "/operate/corrective-actions",
        at: ca.closedAt ?? ca.dueAt,
      });
    }
  }

  // 3. Community-report status changes — staff queue only (RLS-scoped).
  if (isStaffRole(user.role)) {
    const repRaw = await allRows<AnyRow>("community_reports");
    for (const r of repRaw) {
      const rep = mapReport(r);
      if (rep.status === "submitted") continue; // untouched — not news
      const reviewedAt = rep.reviewedAt ?? rep.createdAt;
      if (now - reviewedAt > 7 * DAY) continue; // recent window only
      out.push({
        id: `rep-${rep._id}`,
        kind: "report_status",
        severity: rep.status === "verified" ? "info" : "warning",
        title: `Community report ${rep.trackingCode} → ${rep.status.replace("_", " ")}`,
        body: rep.description,
        linkTo: "/portal/community",
        at: reviewedAt,
      });
    }
  }

  // Urgent first, then newest.
  const sevRank = { urgent: 0, warning: 1, info: 2 } as const;
  out.sort((a, b) => sevRank[a.severity] - sevRank[b.severity] || b.at - a.at);
  return out;
}

// ---------------------------------------------------------------------------
// COMPANIES & INVITATIONS (migration 0025, Phase B). Every privileged step is a
// narrow server-side RPC / edge function; the client never sends a role, a
// company binding or a status directly.
// ---------------------------------------------------------------------------
export interface GraceStatus {
  until: string | null;
  isActive: boolean;
  daysLeft: number | null;
  companiesWithoutLicence: number;
}
export interface CompanyLicenceStatus {
  organizationName: string;
  hasLicence: boolean;
  licenceNumber: string | null;
  state: "licensed" | "grace_active" | "grace_ended";
  until: string | null;
  daysLeft: number | null;
  /** 0111: the last valid day of the licence (YYYY-MM-DD), or null when the Ministry has not recorded one. */
  expiresOn: string | null;
  expiryState: "none" | "valid" | "expiring_soon" | "expired";
  expiryDaysLeft: number | null;
}
/** A scheduled CSV export delivered to the owner's own sign-in email (0112) or, as a notification they open in the app (0113). */
export type ExportReport = "company_oversight" | "licence_expiry";
export interface ExportSchedule {
  id: string;
  report: ExportReport;
  frequency: "weekly" | "monthly";
  /** ISO weekday, 1 = Monday ... 7 = Sunday (weekly only). */
  weekday: number | null;
  /** Day of the month, 1-28 (monthly only). */
  monthDay: number | null;
  enabled: boolean;
  nextRunAt: number;
  lastRunAt: number | null;
  lastStatus: "sending" | "sent" | "failed" | "blocked" | null;
  lastError: string | null;
  /** 0113: "email" (the 0112 behaviour) or "in_app" (a notification, then a download inside the signed-in app). */
  delivery: ExportDelivery;
}
export type ExportDelivery = "email" | "in_app";
/** The file an in-app export download returns (the same columns and rows the email would carry). */
export interface ExportFile { filename: string; columns: string[]; rows: (string | number | null)[][] }
/** One row of the Ministry's licence expiry register (0111). */
export interface LicenceExpiryRow {
  organizationId: string;
  name: string;
  status: string;
  licenceNumber: string;
  expiresOn: string | null;
  daysLeft: number | null;
  state: "none" | "valid" | "expiring_soon" | "expired";
}
export type GraceStatusResult = { state: "ok"; status: GraceStatus } | { state: "forbidden" } | { state: "error" };

const INVITE_ERRORS: Record<string, string> = {
  FORBIDDEN: "You do not have permission to do that.",
  MFA_REQUIRED: "Sign in again and enter your authenticator code to continue.",
  CONFLICT: "The person is not assigned to that site any more. Refresh and try again.",
  INVALID_EMAIL: "Enter a valid email address.",
  INVALID_NAME: "Enter a company name of 2–200 characters.",
  DUPLICATE_ORGANIZATION: "A company with this name already exists.",
  DUPLICATE_LICENCE: "This licence number is already registered to another company.",
  LICENCE_REQUIRED: "Enter the Ministry licence number.",
  INVALID_LICENCE: "That is not a valid Ministry licence number.",
  INVALID_COUNTY: "Choose one of the 15 counties of Liberia.",
  LICENCE_CLEAR_BLOCKED: "A licence number cannot be removed; correct it with a reason instead.",
  LICENCE_VIA_FUNCTION_ONLY: "Licence numbers are changed through the registrar screen, which records who and why.",
  NOT_FOUND: "That company could not be found.",
  INVALID: "Check the schedule details and try again.",
  LIMIT: "You can keep at most 5 scheduled exports. Delete one first.",
  DUPLICATE: "You already have that schedule.",
  NO_LICENCE: "Record the company's licence number first. An expiry date belongs to a licence.",
  INVALID_DATE: "Choose a date within the last 5 years and the next 20 years.",
  ORG_NOT_APPROVED: "Only an approved company can receive an administrator.",
  INELIGIBLE_ACCOUNT: "Government accounts cannot be company administrators.",
  ALREADY_MEMBER_OTHER_ORG: "This account already belongs to another company.",
  INVITATION_NOT_PENDING: "This invitation is no longer pending.",
  INVITATION_EXPIRED: "This invitation has expired. Ask for a new one.",
  INVITATION_INVALID: "This invitation is not valid for your account.",
  EMAIL_NOT_VERIFIED: "Verify your email address before accepting.",
  RESEND_TOO_SOON: "Wait a minute before resending.",
  SEND_LIMIT: "Too many sends. Revoke this invitation and create a new one.",
  REASON_REQUIRED: "Record a reason (at least 5 characters).",
  PAST_DATE: "The date cannot be in the past. To end the grace period, use Switch off grace period.",
  MAX_GRACE_EXCEEDED: "The date is too far ahead. Choose a date within 365 days from today.",
  EMAIL_FAILED: "The invitation was saved but the email could not be sent. Try resending.",
  NOT_CONFIGURED: "Invitation email is not configured yet. Contact the platform operator.",
  INVALID_TARGET: "That person does not work on sites.",
  INVALID_IMPORT: "The import could not be processed. Check the file and try again.",
  INVALID_SITE: "That site does not belong to this company.",
  INVALID_ROLE: "That role cannot be assigned here. Company administrators are appointed by the Ministry.",
  MEMBERSHIP_NOT_PENDING: "This request has already been decided.",
  MEMBERSHIP_NOT_ACTIVE: "This person is no longer an active member.",
  PENDING_REQUEST_EXISTS: "You already have a pending request. Cancel it before asking another company.",
  REQUEST_COOLDOWN: "Your last request was declined. You can ask again after 24 hours.",
  UNREGISTERED_USER: "Your account is not fully set up yet. Sign out and back in, then try again.",
  BLOCKED_FROM_COMPANY: "This person is blocked from the company. Unblock them first.",
  BLOCK_NOT_ACTIVE: "This block has already been lifted.",
};

/** Maps a PostgREST / edge-function failure to a short, safe message. */
function friendlyInviteError(raw: string): Error {
  const code = /([A-Z][A-Z_]{3,})/.exec(raw)?.[1] ?? "";
  // FORBIDDEN carries a server-authored reason after the colon ("you cannot change your own role").
  const reason = code === "FORBIDDEN" ? /FORBIDDEN:\s*([^\n]{3,120})/.exec(raw)?.[1] : undefined;
  if (reason) return new Error(reason.charAt(0).toUpperCase() + reason.slice(1) + ".");
  // 0065: these carry a server-authored explanation (which company holds the number, what is wrong with it)
  if (code === "INVALID_LICENCE" || code === "DUPLICATE_LICENCE" || code === "DUPLICATE_ORGANIZATION" || code === "LICENCE_REQUIRED" || code === "REASON_REQUIRED" || code === "LAST_SITE" || code === "PAST_DATE" || code === "MAX_GRACE_EXCEEDED") {
    const why = new RegExp(`${code}:\\s*([^\\n]{3,260})`).exec(raw)?.[1];
    if (why) return new Error(why.charAt(0).toUpperCase() + why.slice(1).replace(/\.?$/, "."));
  }
  return new Error(INVITE_ERRORS[code] ?? "The request could not be completed. Try again.");
}

async function inviteFunction(body: Record<string, unknown>): Promise<{ invitationId: string; delivery: string }> {
  return (await invokeInviteFunction(body)) as { invitationId: string; delivery: string };
}

async function invokeInviteFunction(body: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await supabase.functions.invoke("company-admin-invite", { body });
  if (error) {
    let code = "";
    try {
      const ctx = (error as { context?: Response }).context;
      const parsed = ctx ? ((await ctx.json()) as { error?: string }) : null;
      code = parsed?.error ?? "";
    } catch {
      /* not JSON */
    }
    throw friendlyInviteError(code || error.message || "");
  }
  return data;
}

// Company registry mapping (migration 0031). The directory returns administrators and
// invitations individually and everyone else only as counts.
function mapDirectory(rows: AnyRow[]): Company[] {
  return rows.map((o) => ({
    id: o.id as string,
    name: o.name as string,
    status: ((o.status as CompanyStatus) ?? "approved") as CompanyStatus,
    statusReason: (o.statusReason as string) ?? undefined,
    siteCount: Number(o.siteCount ?? 0),
    activeMembers: Number(o.activeMembers ?? 0),
    pendingRequests: Number(o.pendingRequests ?? 0),
    invitations: ((o.invitations ?? []) as AnyRow[]).map((i) => ({
      id: i.id as string,
      organizationId: o.id as string,
      email: i.email as string,
      orgRole: i.orgRole as string,
      status: i.status as CompanyInvitation["status"],
      expiresAt: Date.parse(i.expiresAt as string),
      lastSentAt: i.lastSentAt ? Date.parse(i.lastSentAt as string) : undefined,
      sendCount: Number(i.sendCount ?? 0),
      createdAt: Date.parse(i.createdAt as string),
    })),
    members: ((o.admins ?? []) as AnyRow[]).map((m) => ({
      userId: m.userId as string,
      email: (m.email as string) ?? null,
      name: (m.name as string) ?? null,
      orgRole: "company_admin",
      status: "active",
    })),
  }));
}

/** Pre-0031 path (admin only): the same shape built from direct table reads. */
async function legacyCompanyList(): Promise<Company[]> {
  const [orgs, invs, members, profiles, sites] = await Promise.all([
    allRows<AnyRow>("organizations"),
    allRows<AnyRow>("organization_invitations"),
    allRows<AnyRow>("organization_members"),
    allRows<AnyRow>("profiles"),
    allRows<AnyRow>("sites"),
  ]);
  const byId = new Map(profiles.map((p) => [p.id as string, p]));
  return orgs
    .map((o) => {
      const live = members.filter((m) => m.organization_id === o.id && (m.status === "active" || m.status === "pending"));
      return {
        id: o.id as string,
        name: o.name as string,
        status: ((o.status as CompanyStatus) ?? "approved") as CompanyStatus,
        statusReason: (o.status_reason as string) ?? undefined,
        siteCount: sites.filter((s) => s.organization_id === o.id).length,
        activeMembers: live.filter((m) => m.status === "active").length,
        pendingRequests: live.filter((m) => m.status === "pending").length,
        invitations: invs
          .filter((i) => i.organization_id === o.id && i.org_role === "company_admin")
          .map((i) => ({
            id: i.id as string,
            organizationId: o.id as string,
            email: i.email as string,
            orgRole: i.org_role as string,
            status: i.status as CompanyInvitation["status"],
            expiresAt: Date.parse(i.expires_at as string),
            lastSentAt: i.last_sent_at ? Date.parse(i.last_sent_at as string) : undefined,
            sendCount: Number(i.send_count ?? 0),
            createdAt: Date.parse(i.created_at as string),
          }))
          .sort((a, b) => b.createdAt - a.createdAt),
        members: live
          .filter((m) => m.org_role === "company_admin" && m.status === "active")
          .map((m) => ({
            userId: m.user_id as string,
            email: (byId.get(m.user_id as string)?.email as string) ?? null,
            name: (byId.get(m.user_id as string)?.name as string) ?? null,
            orgRole: m.org_role as string,
            status: m.status as string,
          })),
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}


// ---------------------------------------------------------------------------
// MINISTRY NOTICES (migration 0098) — one notice to every company administrator.
// The database enforces who may send (permission notices.broadcast), who receives (active
// administrators of approved companies, optionally only companies with a site in chosen counties),
// all-or-nothing delivery, retry safety and the hourly limit. This layer only calls it.
// ---------------------------------------------------------------------------
export type NoticeSeverity = "info" | "warning" | "urgent";

export interface NoticeAudiencePreview {
  companies: number;
  recipients: number;
}

export interface NoticeSendResult extends NoticeAudiencePreview {
  id: string;
  /** true when this request id had already been sent and nothing new was delivered */
  duplicate: boolean;
}

export interface SentNotice {
  id: string;
  title: string;
  body: string;
  severity: NoticeSeverity;
  /** undefined = every county */
  counties?: string[];
  companyCount: number;
  recipientCount: number;
  readCount: number;
  sentAt: number;
  sentByName: string;
}

export interface ReceivedNotice {
  notificationId: string;
  noticeId: string;
  title: string;
  body: string;
  severity: NoticeSeverity;
  receivedAt: number;
  read: boolean;
}

const asCounties = (v: string[] | undefined): string[] | null => (v && v.length > 0 ? v : null);

export type HelpRequestStatus = "new" | "in_progress" | "resolved" | "wont_fix";
/** Ticket categories of the "Report a problem" form (migration 0105 enforces the same list). */
export const HELP_CATEGORIES = [
  { value: "account_login", label: "Account or sign-in" },
  { value: "map_sites", label: "Map or mining sites" },
  { value: "inspections", label: "Inspections" },
  { value: "incidents_emergency", label: "Incidents or emergency" },
  { value: "community_reports", label: "Community reports" },
  { value: "notifications", label: "Notifications" },
  { value: "slow_or_crashing", label: "Slow, freezing or crashing" },
  { value: "display_layout", label: "Display or layout" },
  { value: "other", label: "Something else" },
] as const;
export type HelpCategory = (typeof HELP_CATEGORIES)[number]["value"];
export type HelpRequest = {
  id: string;
  reporterName?: string;
  reporterRole?: string;
  summary?: string;
  category?: HelpCategory;
  contactName?: string;
  contactEmail?: string;
  description: string;
  pagePath?: string;
  userAgent?: string;
  screenshotPath?: string;
  status: HelpRequestStatus;
  developerNote?: string;
  createdAt: number;
};
export const HELP_SCREENSHOT_MAX_BYTES = 5 * 1024 * 1024;
export const HELP_SCREENSHOT_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

export interface TestDataSummary {
  counts: { kind: string; item_table: string; class: string; reason: string | null; n: number }[];
  item_total: number;
  blockers: { reason: string; table: string; parent?: string; count?: number }[];
  protected_tables: string[];
  log_rows_removed_by_cascade: number;
}
export interface TestDataManifest { id: string; cutoff: string; item_count: number; summary: TestDataSummary }
export interface TestDataStatus {
  state: { sealed_at: string | null; enrolment_closed_at: string | null };
  enrolled: number;
  latest_manifest: TestDataManifest | null;
  refusals: { email: string | null; function_name: string; reason: string; attempts: number; last_at: string }[];
  developers: { email: string; active: boolean; confirmed: boolean; mfa: boolean }[];
}
export interface TestDataItem { seq: number; kind: string; item_table: string; label: string; detail: string; class: string; enrolled: boolean }
export interface TestDataPage { total: number; seqs: number[]; items: TestDataItem[] }
export interface TestDataPlan { count: number; all: number[]; extra: TestDataItem[] }

async function testDataRpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  await requireAuthed(true);
  const { data, error } = await supabase.rpc(fn, args);
  if (error) throw backendError(error);
  return data as T;
}

export const api = {
  // ----------------------------------------------------------------- users
  /** Ministry cross-company oversight (migration 0039): numbers are scoped by the database to the caller. */
  oversight: {
    list: () =>
      live<CompanyOversightRow[]>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase.rpc("mg_company_oversight");
          if (error) throw backendError(error);
          return ((data ?? []) as AnyRow[]).map((r) => ({
            organizationId: r.organization_id as string,
            name: r.name as string,
            status: ((r.status as CompanyStatus) ?? "approved") as CompanyStatus,
            sites: Number(r.sites ?? 0),
            openActions: Number(r.open_actions ?? 0),
            overdueActions: Number(r.overdue_actions ?? 0),
            incidents30d: Number(r.incidents_30d ?? 0),
            lastInspection: r.last_inspection ? Date.parse(r.last_inspection as string) : undefined,
          }));
        },
        ["organizations", "sites", "corrective_actions", "incidents", "inspections"],
      ),
  },

  /** Scheduled exports by email (migration 0112). Everything is the caller's own; every call is re-checked by the database. */
  exportSchedules: {
    mine: () =>
      live<ExportSchedule[]>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase.rpc("mg_export_schedules_mine");
          if (error) throw backendError(error);
          return ((data ?? []) as AnyRow[]).map((r) => ({
            id: String(r.id),
            report: r.report === "licence_expiry" ? "licence_expiry" : "company_oversight",
            frequency: r.frequency === "monthly" ? "monthly" : "weekly",
            weekday: typeof r.weekday === "number" ? r.weekday : null,
            monthDay: typeof r.month_day === "number" ? r.month_day : null,
            enabled: r.enabled === true,
            nextRunAt: Date.parse(String(r.next_run_at)),
            lastRunAt: r.last_run_at ? Date.parse(String(r.last_run_at)) : null,
            lastStatus: r.last_status === "sending" || r.last_status === "sent" || r.last_status === "failed" || r.last_status === "blocked" ? r.last_status : null,
            lastError: typeof r.last_error === "string" ? r.last_error : null,
            delivery: r.delivery === "in_app" ? "in_app" : "email",
          }));
        },
        ["export_schedules"],
      ),
    create: async (args: { report: ExportReport; frequency: "weekly" | "monthly"; weekday?: number; monthDay?: number; delivery?: ExportDelivery }): Promise<void> => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_export_schedule_save", {
        p_report: args.report, p_frequency: args.frequency, p_weekday: args.weekday ?? null, p_month_day: args.monthDay ?? null,
        p_delivery: args.delivery ?? "email",
      });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("export_schedules");
    },
    setEnabled: async (args: { id: string; enabled: boolean }): Promise<void> => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_export_schedule_set_enabled", { p_id: args.id, p_enabled: args.enabled });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("export_schedules");
    },
    remove: async (args: { id: string }): Promise<void> => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_export_schedule_delete", { p_id: args.id });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("export_schedules");
    },
    /** 0113: build the file for one of the caller's own in-app schedules, from the latest data. Owner only; the database re-checks the
     *  role, writes an audit entry and limits the rate. Nothing is stored: the file exists only in this browser once downloaded. */
    download: async (args: { id: string }): Promise<ExportFile> => {
      await requireAuthed();
      const { data, error } = await supabase.rpc("mg_export_download", { p_schedule_id: args.id });
      if (error) throw friendlyInviteError(error.message);
      const d = (data ?? {}) as { filename?: unknown; columns?: unknown; rows?: unknown };
      return {
        filename: typeof d.filename === "string" ? d.filename : "export.csv",
        columns: Array.isArray(d.columns) ? d.columns.map(String) : [],
        rows: Array.isArray(d.rows) ? (d.rows as unknown[][]).map((r) => r.map((c) => (typeof c === "number" ? c : c == null ? null : String(c)))) : [],
      };
    },
  },

  /** Administrators finding and removing people (migration 0039). Every call is re-checked by the database. */
  adminUsers: {
    search: async (args: { query: string; offset?: number }): Promise<AdminUserRow[]> => {
      await requireAdminUser();
      const { data, error } = await supabase.rpc("mg_admin_user_directory", {
        p_query: args.query || null,
        p_limit: 25,
        p_offset: args.offset ?? 0,
      });
      if (error) throw new Error("People could not be loaded.");
      return ((data ?? []) as AnyRow[]).map((r) => ({
        userId: r.user_id as string,
        email: (r.email as string) ?? null,
        name: (r.name as string) ?? null,
        role: (r.role as string) ?? undefined,
        company: (r.company as string) ?? undefined,
        orgRole: (r.org_role as string) ?? undefined,
        memberId: (r.member_id as string) ?? undefined,
        createdAt: Date.parse(r.created_at as string),
        removed: Boolean(r.removed),
      }));
    },
    blockers: async (args: { userId: string }): Promise<{ code: string; message: string }[]> => {
      await requireAdminUser();
      const { data, error } = await supabase.rpc("mg_admin_account_deletion_blockers", { p_target: args.userId });
      if (error) throw new Error(error.message.replace(/^[A-Z_]+:\s*/, "") || "Could not check.");
      return (data ?? []) as { code: string; message: string }[];
    },
    /** Ends the person's company membership only; the account stays. */
    removeFromCompany: async (args: { memberId: string }) => {
      await requireAdminUser();
      const { error } = await supabase.rpc("mg_revoke_member", { p_member_id: args.memberId });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organization_members", "organization_invitations", "organization_member_blocks", "site_assignments", "audit_log", "notifications", "organizations");
    },
    /** Re-checks the administrator's password on the server, then removes / anonymizes the account. */
    deleteAccount: async (args: { userId: string; confirmEmail: string; password: string }): Promise<{ mode: "removed" | "anonymized" }> => {
      await requireAdminUser();
      const { data, error } = await supabase.functions.invoke("account-delete", {
        body: { confirm: "DELETE", targetUserId: args.userId, confirmEmail: args.confirmEmail, password: args.password },
      });
      if (error) {
        let message = "The account could not be removed. Nothing was changed.";
        try {
          const ctx = (error as { context?: Response }).context;
          const parsed = ctx ? ((await ctx.json()) as { message?: string }) : null;
          if (parsed?.message) message = parsed.message;
        } catch {
          /* not JSON */
        }
        throw new Error(message);
      }
      return { mode: (data as { mode: "removed" | "anonymized" }).mode };
    },
  },

  /** Curated activity history for a company, or for one site (migration 0038). */
  activity: {
    PAGE: 25,
    page: async (args: {
      organizationId: string;
      siteId?: string;
      before?: { atRaw: string; id: string };
    }): Promise<{ items: ActivityItem[]; next: { atRaw: string; id: string } | null }> => {
      await requireAuthed();
      const limit = 25;
      const { data, error } = await supabase.rpc("mg_company_activity", {
        p_org: args.organizationId,
        p_site: args.siteId ?? null,
        p_limit: limit,
        p_before: args.before?.atRaw ?? null,
        p_before_id: args.before?.id ?? null,
      });
      if (error) throw new Error("The history could not be loaded.");
      const items = ((data ?? []) as AnyRow[]).map((r) => ({
        id: r.id as string,
        atRaw: r.at as string,
        at: Date.parse(r.at as string),
        who: r.who as string,
        subject: r.subject as string,
        what: r.what as string,
        detail: (r.detail as string) ?? undefined,
      }));
      const last = items[items.length - 1];
      return { items, next: items.length === limit && last ? { atRaw: last.atRaw, id: last.id } : null };
    },
  },

  /** A company's own contact details (migration 0037). */
  companyProfile: {
    get: (args: { organizationId: string }) =>
      live<CompanyProfile | null>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase
            .from("organizations")
            .select("id,name,status,contact_email,contact_phone,address,website,description")
            .eq("id", args.organizationId)
            .maybeSingle();
          if (error) throw backendError(error);
          if (!data) return null;
          const r = data as AnyRow;
          return {
            id: r.id as string,
            name: r.name as string,
            status: ((r.status as CompanyStatus) ?? "approved") as CompanyStatus,
            contactEmail: (r.contact_email as string) ?? undefined,
            contactPhone: (r.contact_phone as string) ?? undefined,
            address: (r.address as string) ?? undefined,
            website: (r.website as string) ?? undefined,
            description: (r.description as string) ?? undefined,
          };
        },
        ["organizations"],
      ),
    update: async (args: {
      organizationId: string;
      contactEmail: string;
      contactPhone: string;
      address: string;
      website: string;
      description: string;
    }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_update_company_profile", {
        p_org: args.organizationId,
        p_contact_email: args.contactEmail,
        p_contact_phone: args.contactPhone,
        p_address: args.address,
        p_website: args.website,
        p_description: args.description,
      });
      if (error) throw new Error(error.message.replace(/^[A-Z_]+:\s*/, "") || "Could not save.");
      notifyLocalWrite("organizations");
    },
  },

  /** "Needs attention" counts for the staff menu (migration 0092): one call, scoped by the caller's own RLS.
   *  Watches the tables behind the badges so a new request moves its badge without a refresh. */
  pushAdoption: {
    /** Aggregate push reachability for administrators (migration 0099, split by account type in 0117); counts only. */
    summary: () =>
      live<PushAdoptionSummary | null>(
        async () => {
          const user = await requireAuthed(true);
          if (user.role !== "admin") return null;
          const [all, split] = await Promise.all([supabase.rpc("mg_push_adoption_summary"), supabase.rpc("mg_push_adoption_by_type")]);
          // Before migration 0099 is applied (or on any failure) the chart is simply not drawn.
          if (all.error) return null;
          const summary = parsePushAdoption(all.data);
          // Before migration 0117 is applied the split is simply missing and the screen shows the single chart.
          if (summary && !split.error) summary.byType = parsePushByType(split.data);
          return summary;
        },
        ["push_subscriptions"],
      ),
  },
  navAttention: {
    /** Company (operator) menu counts (migration 0094). */
    operatorCounts: () =>
      live<OperatorAttentionCounts>(
        async () => {
          const user = await requireAuthed(true);
          if (!user.role) return parseOperatorAttention(null);
          const { data, error } = await supabase.rpc("mg_operator_nav_attention_counts");
          if (error) throw backendError(error);
          return parseOperatorAttention(data);
        },
        [
          "organization_members",
          "findings",
          "corrective_actions",
          "emergency_alerts",
          "worker_voice_reports",
          "site_registration_requests",
          "nav_seen",
        ],
      ),
    /** "I have opened this menu item" — clears its badge for this person only (nav_seen, migration 0094). */
    markSeen: async (args: { key: typeof SEEN_SITE_REQUESTS }) => {
      await requireAuthed(true);
      const { error } = await supabase.rpc("mg_nav_mark_seen", { p_key: args.key });
      if (error) throw backendError(error);
      notifyLocalWrite("nav_seen");
    },
    counts: () =>
      live<NavAttentionCounts>(
        async () => {
          const user = await requireAuthed(true);
          if (!user.role) return parseNavAttention(null);
          const { data, error } = await supabase.rpc("mg_nav_attention_counts");
          if (error) throw backendError(error);
          return parseNavAttention(data);
        },
        [
          "organizations",
          "site_registration_requests",
          "inspections",
          "corrective_actions",
          "incidents",
          "emergency_alerts",
          "community_reports",
          "public_feedback",
        ],
      ),
  },

  /** Site registration requests (migration 0037): companies ask, the Ministry decides. */
  siteRequests: {
    list: () =>
      live<SiteRequest[]>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase
            .from("site_registration_requests")
            .select("*, organizations(name)")
            .order("created_at", { ascending: false })
            .limit(200);
          if (error) throw backendError(error);
          return ((data ?? []) as AnyRow[]).map((r) => ({
            id: r.id as string,
            organizationId: r.organization_id as string,
            companyName: ((r.organizations as AnyRow | null)?.name as string) ?? "",
            name: r.name as string,
            county: r.county as string,
            district: (r.district as string) ?? undefined,
            community: (r.community as string) ?? undefined,
            mineralType: (r.mineral_type as string) ?? undefined,
            latitude: r.latitude === null ? undefined : Number(r.latitude),
            longitude: r.longitude === null ? undefined : Number(r.longitude),
            notes: (r.notes as string) ?? undefined,
            status: r.status as SiteRequest["status"],
            decisionNote: (r.decision_note as string) ?? undefined,
            siteId: (r.site_id as string) ?? undefined,
            positionCheck: (r.position_check as SiteRequest["positionCheck"] | null) ?? undefined,
            positionCounty: (r.position_county as string | null) ?? undefined,
            createdAt: Date.parse(r.created_at as string),
            decidedAt: r.decided_at ? Date.parse(r.decided_at as string) : undefined,
          }));
        },
        ["site_registration_requests"],
      ),
    request: async (args: {
      organizationId: string;
      name: string;
      county: string;
      district?: string;
      community?: string;
      mineralType?: string;
      latitude?: number;
      longitude?: number;
      notes?: string;
    }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_request_site", {
        p_org: args.organizationId,
        p_name: args.name,
        p_county: args.county,
        p_district: args.district ?? null,
        p_community: args.community ?? null,
        p_mineral: args.mineralType ?? null,
        p_lat: args.latitude ?? null,
        p_lng: args.longitude ?? null,
        p_notes: args.notes ?? null,
      });
      if (error) {
        const raw = rawErrorMessage(error);
        if (/^(DUPLICATE_SITE|INVALID_POSITION|INVALID_COUNTY|INVALID_NAME):/.test(raw)) throw siteWriteError(error);
        // the generic describer hides messages that start lower-case: give the database's sentence a capital letter
        const text = raw.replace(/^[A-Z_]+:\s*/, "").trim();
        throw new Error(text ? text[0].toUpperCase() + text.slice(1) : "Could not send the request.");
      }
      notifyLocalWrite("site_registration_requests", "notifications");
    },
    cancel: async (args: { requestId: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_cancel_site_request", { p_id: args.requestId });
      if (error) throw new Error("This request can no longer be cancelled.");
      notifyLocalWrite("site_registration_requests", "notifications");
    },
    /** Ministry: approve a request in ONE database transaction (migration 0068). The site is created for the request's company
     *  id, the request is linked and decided, and the company is told, or nothing at all changes. The Ministry may correct
     *  details first; only the fields that differ are sent. */
    approve: async (request: SiteRequest, edits?: SiteRequestApprovalEdits) => {
      await requireAdminUser();
      const payload: Record<string, string | number | null> = {};
      if (edits) {
        const same = (a: unknown, b: unknown) => (a ?? "") === (b ?? "");
        if (edits.name !== undefined && !same(edits.name.trim(), request.name)) payload.name = edits.name.trim();
        if (edits.county !== undefined && !same(edits.county, request.county)) payload.county = edits.county;
        if (edits.district !== undefined && !same(edits.district.trim(), request.district)) payload.district = edits.district.trim();
        if (edits.community !== undefined && !same(edits.community.trim(), request.community)) payload.community = edits.community.trim();
        if (edits.mineralType !== undefined && !same(edits.mineralType.trim(), request.mineralType)) payload.mineral_type = edits.mineralType.trim();
        // the site's notes are the Ministry's own (migration 0069): the company's request note is never copied to the site
        if (edits.notes !== undefined && edits.notes.trim() !== "") payload.notes = edits.notes.trim();
        if (
          edits.latitude !== undefined &&
          edits.longitude !== undefined &&
          (!same(edits.latitude, request.latitude) || !same(edits.longitude, request.longitude))
        ) {
          payload.latitude = edits.latitude === null ? "" : edits.latitude;
          payload.longitude = edits.longitude === null ? "" : edits.longitude;
          if (edits.latitude !== null) {
            assertSitePosition(edits.latitude, edits.longitude);
            payload.geo_source = "manual_entry";
          }
        }
      }
      if (edits?.acceptCountyMismatch) payload.accept_county_mismatch = "true";
      const { data, error } = await supabase.rpc("mg_approve_site_request", {
        p_id: request.id,
        p_edits: payload,
        p_note: edits?.decisionNote?.trim() || null,
      });
      if (error) throw siteWriteError(error);
      notifyLocalWrite("sites", "site_registration_requests");
      await refreshPublicStats();
      return data as string;
    },
    reject: async (args: { requestId: string; note: string }) => {
      await requireAdminUser();
      const { error } = await supabase.rpc("mg_decide_site_request", {
        p_id: args.requestId,
        p_decision: "rejected",
        p_note: args.note,
        p_site: null,
      });
      if (error) throw new Error(error.message.replace(/^[A-Z_]+:\s*/, "") || "Could not decline the request.");
      notifyLocalWrite("sites", "site_registration_requests", "notifications");
    },
  },

  /** The signed-in person's own profile: details, photo, and account deletion (migration 0035). */
  /** Approved public content (migration 0051). Readable by anyone — no session needed — and only the
   *  PUBLISHED, in-date rows with the public columns; the database grants nothing else. Text only:
   *  bodies are rendered as plain paragraphs, never as HTML. */
  publicContent: {
    list: (kind: PublicContentKind) =>
      live<PublicContentItem[]>(
        async () => {
          const { data, error } = await supabase
            .from("public_content")
            .select("id,kind,slug,language,title,summary,body,category,data,version,published_at")
            .eq("kind", kind)
            .order("title", { ascending: true })
            .limit(1000);
          if (error) throw backendError(error);
          return ((data ?? []) as AnyRow[]).map(mapPublicContent);
        },
        ["public_content"],
        { authBound: false },
      ),
  },

  /** Ministry notices (migration 0098). Sending and history are Ministry-only (permission
   *  notices.broadcast, checked by the database on every call); reading a notice is the
   *  recipient's own inbox row. */
  notices: {
    /** How many companies / administrators a notice to these counties would reach. */
    preview: async (counties?: string[]): Promise<NoticeAudiencePreview> => {
      await requireAuthed();
      const { data, error } = await supabase.rpc("mg_notice_preview", { p_counties: asCounties(counties) });
      if (error) throw backendError(error);
      const r = (data ?? {}) as AnyRow;
      return { companies: Number(r.companies ?? 0), recipients: Number(r.recipients ?? 0) };
    },

    /** Send a notice. `requestId` must be created once per notice (not per click): sending the same
     *  id again returns the first result and delivers nothing twice. */
    send: async (args: {
      requestId: string;
      title: string;
      body: string;
      severity: NoticeSeverity;
      counties?: string[];
    }): Promise<NoticeSendResult> => {
      await requireAuthed();
      const { data, error } = await supabase.rpc("mg_notice_send", {
        p_request_id: args.requestId,
        p_title: args.title,
        p_body: args.body,
        p_severity: args.severity,
        p_counties: asCounties(args.counties),
      });
      if (error) throw backendError(error);
      const r = (data ?? {}) as AnyRow;
      notifyLocalWrite("notifications");
      return {
        id: String(r.id),
        companies: Number(r.companies ?? 0),
        recipients: Number(r.recipients ?? 0),
        duplicate: r.duplicate === true,
      };
    },

    /** The Ministry's sent notices, newest first, with delivery and read COUNTS (never who read it). */
    history: () =>
      live<SentNotice[]>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase.rpc("mg_notice_history", { p_limit: 100 });
          if (error) throw backendError(error);
          return ((data ?? []) as AnyRow[]).map((r) => ({
            id: String(r.id),
            title: String(r.title),
            body: String(r.body),
            severity: r.severity as NoticeSeverity,
            counties: (r.audience_counties as string[] | null) ?? undefined,
            companyCount: Number(r.company_count),
            recipientCount: Number(r.recipient_count),
            readCount: Number(r.read_count),
            sentAt: toMs(r.sent_at),
            sentByName: String(r.sent_by_name ?? "Ministry"),
          }));
        },
        ["notifications"],
      ),

    /** The notices the signed-in company administrator received (their own inbox rows, newest first;
     *  dismissing one from the bell does not remove it from here). */
    received: () =>
      live<ReceivedNotice[]>(
        async () => {
          await requireAuthed(true);
          const rows = await allRows<AnyRow>("notifications");
          return rows
            .filter((r) => r.kind === "ministry_notice")
            .map((r) => ({
              notificationId: r.id as string,
              noticeId: String(r.source_key).replace(/^mnotice:/, ""),
              title: String(r.title),
              body: String(r.body ?? ""),
              severity: r.severity as NoticeSeverity,
              receivedAt: toMs(r.event_at),
              read: Boolean(r.read_at),
            }))
            .sort((a, b) => b.receivedAt - a.receivedAt);
        },
        ["notifications"],
      ),
  },

  /** Ministry content workflow (permissions content.author / content.review / content.publish are
   *  checked by the database on every call). */
  content: {
    list: (args?: { status?: string; kind?: PublicContentKind }) =>
      live<ContentListItem[]>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase.rpc("mg_content_list", {
            p_status: args?.status ?? null,
            p_kind: args?.kind ?? null,
            p_limit: 500,
          });
          if (error) throw backendError(error);
          // Which items are mine (four-eyes display). Optional: if the function is not deployed yet the
          // screen falls back to comparing names, and the database still decides on every approval.
          let mineIds: Set<string> | undefined;
          try {
            const mine = await supabase.rpc("mg_content_mine");
            if (!mine.error) mineIds = new Set(((mine.data ?? []) as unknown[]).map((v) => String(v)));
          } catch {
            mineIds = undefined;
          }
          return ((data ?? []) as AnyRow[]).map((r) => ({
            id: r.id as string,
            mine: mineIds ? mineIds.has(r.id as string) : undefined,
            kind: r.kind as PublicContentKind,
            slug: r.slug as string,
            language: r.language as string,
            title: r.title as string,
            summary: (r.summary as string | null) ?? undefined,
            category: (r.category as string | null) ?? undefined,
            status: r.status as ContentStatus,
            version: Number(r.version),
            authorName: (r.author_name as string | null) ?? undefined,
            editedByName: (r.edited_by_name as string | null) ?? undefined,
            source: (r.source as string | null) ?? undefined,
            publishAt: r.publish_at ? Date.parse(r.publish_at as string) : undefined,
            expiresAt: r.expires_at ? Date.parse(r.expires_at as string) : undefined,
            publishedAt: r.published_at ? Date.parse(r.published_at as string) : undefined,
            createdAt: Date.parse(r.created_at as string),
          }));
        },
        ["public_content"],
      ),

    get: async (id: string): Promise<ContentDetail> => {
      await requireAuthed();
      const { data, error } = await supabase.rpc("mg_content_get", { p_id: id });
      if (error) throw backendError(error);
      return data as ContentDetail;
    },

    save: async (args: {
      id?: string;
      kind: PublicContentKind;
      slug: string;
      title: string;
      summary?: string;
      body: string;
      category?: string;
      data?: { items: { label: string; value: number; as_of: string }[] };
      publishAt?: number;
      expiresAt?: number;
      source?: string;
    }) => {
      await requireAuthed();
      const { data, error } = await supabase.rpc("mg_content_save", {
        p_id: args.id ?? null,
        p_kind: args.kind,
        p_slug: args.slug,
        p_title: args.title,
        p_summary: args.summary ?? null,
        p_body: args.body,
        p_category: args.category ?? null,
        p_data: args.data ?? null,
        p_publish_at: args.publishAt ? new Date(args.publishAt).toISOString() : null,
        p_expires_at: args.expiresAt ? new Date(args.expiresAt).toISOString() : null,
        p_language: "en",
        p_source: args.source ?? null,
      });
      if (error) throw backendError(error);
      notifyLocalWrite("public_content");
      return data as string;
    },

    transition: async (args: {
      id: string;
      to: ContentStatus;
      note?: string;
      checks?: { accuracy: boolean; completeness: boolean; confidentiality: boolean };
    }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_content_transition", {
        p_id: args.id,
        p_to: args.to,
        p_note: args.note ?? null,
        p_checks: args.checks ?? null,
      });
      if (error) throw backendError(error);
      notifyLocalWrite("public_content");
    },

    revise: async (id: string) => {
      await requireAuthed();
      const { data, error } = await supabase.rpc("mg_content_revise", { p_id: id });
      if (error) throw backendError(error);
      notifyLocalWrite("public_content");
      return data as string;
    },
  },

  /** "Report a problem" (migration 0104). Any signed-in, non-anonymous account may send one; only developers can read
   *  them. The database (mg_is_developer) is the access boundary, the screens only follow it. */
  help: {
    /** Uploads the (already validated) screenshot into the caller's own folder, then files the report. */
    submit: async (args: {
      name: string;
      email: string;
      summary: string;
      description: string;
      category: HelpCategory;
      pagePath?: string;
      screenshot?: File | null;
    }) => {
      await requireAuthed();
      const uid = authUserId();
      if (!uid) throw new Error("Sign in again.");
      let path: string | undefined;
      if (args.screenshot) {
        const ext = HELP_SCREENSHOT_TYPES[args.screenshot.type];
        if (!ext) throw new Error("Use a PNG, JPEG or WebP screenshot.");
        if (args.screenshot.size > HELP_SCREENSHOT_MAX_BYTES) throw new Error("The screenshot is larger than 5 MB.");
        path = `${uid}/${crypto.randomUUID()}.${ext}`;
        const up = await supabase.storage.from("help-screenshots").upload(path, args.screenshot, {
          upsert: false,
          contentType: args.screenshot.type,
          cacheControl: "0",
        });
        if (up.error) throw new Error("The screenshot could not be uploaded. Try again.");
      }
      const { error } = await supabase.rpc("mg_submit_help_ticket", {
        p_name: args.name,
        p_email: args.email,
        p_summary: args.summary,
        p_description: args.description,
        p_category: args.category,
        p_page_path: args.pagePath ?? null,
        p_user_agent: typeof navigator === "undefined" ? null : navigator.userAgent.slice(0, 300),
        p_screenshot_path: path ?? null,
      });
      if (error) throw backendError(error);
      notifyLocalWrite("help_requests");
    },
    /** True only for an active developer account. Hides the entry point; the RPCs enforce it regardless. */
    isDeveloper: () =>
      live<boolean>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase.rpc("mg_is_developer");
          if (error) return false;
          return data === true;
        },
        ["platform_developers"],
      ),
    /** Developer inbox. */
    inbox: (args: { status?: HelpRequestStatus }) =>
      live<HelpRequest[]>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase.rpc("mg_developer_help_tickets", { p_status: args.status ?? null });
          if (error) throw backendError(error);
          return ((data ?? []) as AnyRow[]).map((r) => ({
            id: r.id as string,
            reporterName: (r.reporter_name as string | null) ?? undefined,
            reporterRole: (r.reporter_role as string | null) ?? undefined,
            summary: (r.summary as string | null) ?? undefined,
            category: ((r.category as string | null) ?? undefined) as HelpCategory | undefined,
            contactName: (r.contact_name as string | null) ?? undefined,
            contactEmail: (r.contact_email as string | null) ?? undefined,
            description: r.description as string,
            pagePath: (r.page_path as string | null) ?? undefined,
            userAgent: (r.user_agent as string | null) ?? undefined,
            screenshotPath: (r.screenshot_path as string | null) ?? undefined,
            status: r.status as HelpRequestStatus,
            developerNote: (r.developer_note as string | null) ?? undefined,
            createdAt: Date.parse(r.created_at as string),
          }));
        },
        ["help_requests"],
      ),
    setStatus: async (args: { id: string; status: HelpRequestStatus; note?: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_developer_set_help_request", {
        p_id: args.id,
        p_status: args.status,
        p_note: args.note ?? null,
      });
      if (error) throw backendError(error);
      notifyLocalWrite("help_requests");
    },
    /** Short-lived link to a screenshot (developers only; the storage policy refuses everyone else). */
    screenshotUrl: async (path: string | undefined): Promise<string | null> => {
      if (!path) return null;
      const { data, error } = await supabase.storage.from("help-screenshots").createSignedUrl(path, 600);
      return error ? null : (data?.signedUrl ?? null);
    },
  },

  /** Test-data classification (migration 0126). Developers with a second factor only; the database enforces it.
   *  These calls record which data is test data. None of them removes anything. */
  testData: {
    status: () => testDataRpc<TestDataStatus>("mg_test_data_status"),
    /** A fresh snapshot of everything that could be ticked. */
    prepare: () => testDataRpc<TestDataManifest>("mg_test_data_prepare"),
    list: (manifestId: string, table: string, enrolled: boolean, offset: number) =>
      testDataRpc<TestDataPage>("mg_test_data_list", { p_manifest: manifestId, p_table: table, p_enrolled: enrolled, p_offset: offset, p_limit: 50 }),
    plan: (manifestId: string, seqs: number[], remove: boolean) =>
      testDataRpc<TestDataPlan>("mg_test_data_plan", { p_manifest: manifestId, p_seqs: seqs, p_remove: remove }),
    enrol: (manifestId: string, seqs: number[], phrase: string) =>
      testDataRpc<{ enrolled: number }>("mg_test_data_enrol_selected", { p_manifest: manifestId, p_seqs: seqs, p_phrase: phrase }),
    unenrol: (manifestId: string, seqs: number[], phrase: string) =>
      testDataRpc<{ removed: number }>("mg_test_data_unenrol", { p_manifest: manifestId, p_seqs: seqs, p_phrase: phrase }),
    close: (phrase: string) => testDataRpc<null>("mg_test_data_close_enrolment", { p_phrase: phrase }),
  },

  account: {
    /** What the SERVER classifies this session as (migration 0048). For routing and copy only —
     *  every protected action is enforced by RLS / RPC checks, never by this value. "unknown"
     *  means the database has not received 0048 yet (release order). */
    accessClass: () =>
      live<AccessClass>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase.rpc("mg_my_access_class");
          if (error && (error.code === "PGRST202" || /could not find the function/i.test(error.message ?? ""))) {
            return "unknown" as AccessClass;
          }
          if (error) throw backendError(error);
          return ((data as string | null) ?? "none") as AccessClass;
        },
        ["profiles", "organization_members"],
      ),

    /** The account's OWN linked reports (migration 0049). Curated columns; no reviewer notes. */
    myReports: () =>
      live<MyReport[]>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase.rpc("mg_my_community_reports");
          if (error) throw backendError(error);
          return ((data ?? []) as AnyRow[]).map((r) => ({
            id: r.id as string,
            trackingCode: r.tracking_code as string,
            category: r.category as string,
            description: r.description as string,
            county: r.county as string,
            district: (r.district as string | null) ?? undefined,
            community: (r.community as string | null) ?? undefined,
            status: r.status as string,
            createdAt: Date.parse(r.created_at as string),
            reviewedAt: r.reviewed_at ? Date.parse(r.reviewed_at as string) : undefined,
          }));
        },
        ["community_reports"],
      ),

    /** The account's own feedback and inquiries, with the Ministry's answers. */
    myFeedback: () =>
      live<MyFeedback[]>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase.rpc("mg_my_feedback");
          if (error) throw backendError(error);
          return ((data ?? []) as AnyRow[]).map((r) => ({
            id: r.id as string,
            kind: r.kind as "feedback" | "inquiry",
            subject: r.subject as string,
            message: r.message as string,
            status: r.status as string,
            response: (r.response as string | null) ?? undefined,
            respondedAt: r.responded_at ? Date.parse(r.responded_at as string) : undefined,
            createdAt: Date.parse(r.created_at as string),
          }));
        },
        ["public_feedback"],
      ),

    sendFeedback: async (args: { kind: "feedback" | "inquiry"; subject: string; message: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("submit_public_feedback", {
        p_kind: args.kind,
        p_subject: args.subject,
        p_message: args.message,
      });
      if (error) throw backendError(error);
      notifyLocalWrite("public_feedback");
    },

    /** The signed-in person's own service ratings (migration 0075). */
    myRatings: () =>
      live<MyRating[]>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase.rpc("mg_my_ratings");
          if (error) throw backendError(error);
          return mapMyRatings((data ?? []) as AnyRow[]);
        },
        ["service_ratings"],
      ),

    /** Rate the Ministry's answer, how a report was handled, or the platform (no target). A person can change
     *  their own rating; the database decides who may rate what. */
    submitRating: async (args: { kind: RatingKind; targetId?: string; score: number; comment?: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_submit_rating", {
        p_kind: args.kind,
        p_target_id: args.targetId ?? null,
        p_score: args.score,
        p_comment: args.comment?.trim() ? args.comment.trim() : null,
      });
      if (error) throw backendError(error);
      notifyLocalWrite("service_ratings");
    },

    updateProfile: async (args: { name: string; jobTitle: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_update_my_profile", {
        p_name: args.name,
        p_job_title: args.jobTitle,
      });
      if (error) throw new Error(error.message.replace(/^[A-Z_]+:\s*/, "") || "Could not save your details.");
      notifyLocalWrite("profiles");
      // keep the sign-in account's display name in step (best effort)
      await supabase.auth
        .updateUser({ data: { name: args.name.trim(), full_name: args.name.trim(), display_name: args.name.trim() } })
        .catch(() => undefined);
      bumpProfileVersion();
    },
    /** `blob` is the small square JPEG from prepareAvatar. */
    uploadAvatar: async (blob: Blob) => {
      await requireAuthed();
      const uid = authUserId();
      if (!uid) throw new Error("Sign in again.");
      const up = await supabase.storage.from("avatars").upload(`${uid}/avatar.jpg`, blob, {
        upsert: true,
        contentType: "image/jpeg",
        cacheControl: "0",
      });
      if (up.error) throw new Error("The photo could not be uploaded. Try again.");
      const { error } = await supabase.rpc("mg_set_my_avatar", { p_set: true });
      if (error) throw new Error("The photo could not be saved. Try again.");
      bumpProfileVersion();
    },
    removeAvatar: async () => {
      await requireAuthed();
      const uid = authUserId();
      const { error } = await supabase.rpc("mg_set_my_avatar", { p_set: false });
      if (error) throw new Error("The photo could not be removed. Try again.");
      if (uid) await supabase.storage.from("avatars").remove([`${uid}/avatar.jpg`]).catch(() => undefined);
      bumpProfileVersion();
    },
    /** A short-lived link to the private photo (null when there is none). */
    avatarUrl: async (path: string | undefined): Promise<string | null> => {
      if (!path) return null;
      const { data, error } = await supabase.storage.from("avatars").createSignedUrl(path, 3600);
      return error ? null : (data?.signedUrl ?? null);
    },
    deletionBlockers: async (): Promise<{ code: string; message: string }[]> => {
      await requireAuthed();
      const { data, error } = await supabase.rpc("mg_account_deletion_blockers");
      if (error) throw backendError(error);
      return (data ?? []) as { code: string; message: string }[];
    },
    /** Re-checks the password on the server, then removes / anonymizes the account. */
    deleteAccount: async (args: { password: string }): Promise<{ mode: "removed" | "anonymized" }> => {
      await requireAuthed();
      const { data, error } = await supabase.functions.invoke("account-delete", {
        body: { confirm: "DELETE", password: args.password },
      });
      if (error) {
        let message = "The account could not be deleted. Nothing was removed.";
        try {
          const ctx = (error as { context?: Response }).context;
          const parsed = ctx ? ((await ctx.json()) as { message?: string }) : null;
          if (parsed?.message) message = parsed.message;
        } catch {
          /* not JSON */
        }
        throw new Error(message);
      }
      await signOut();
      return { mode: (data as { mode: "removed" | "anonymized" }).mode };
    },
  },

  companies: {
    /** Ministry view: every company with its status, invitations and members. */
    list: () =>
      live<Company[]>(
        async () => {
          await requireCompanyAuthority(true);
          const dir = await supabase.rpc("mg_company_directory");
          if (!dir.error) return mapDirectory((dir.data ?? []) as AnyRow[]);
          // Release order: tolerate a database that has not received migration 0031 yet.
          if (!(dir.error.code === "PGRST202" || /could not find the function/i.test(dir.error.message ?? ""))) {
            throw backendError(dir.error);
          }
          return legacyCompanyList();
        },
        ["organizations", "organization_invitations", "organization_members", "sites"],
      ),

    /** Approved, registered companies — what a site can be registered for (migration 0033). */
    approvedOptions: () =>
      live<{ id: string; name: string }[]>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase
            .from("organizations")
            .select("id,name")
            .eq("status", "approved")
            .order("name", { ascending: true })
            .limit(1000);
          if (error) throw backendError(error);
          return ((data ?? []) as AnyRow[]).map((r) => ({ id: r.id as string, name: r.name as string }));
        },
        ["organizations"],
      ),

    register: async (args: { name: string; licenceNumber: string }): Promise<string> => {
      await requireCompanyAuthority();
      const { data, error } = await supabase.rpc("mg_register_company", {
        p_name: args.name,
        p_licence: args.licenceNumber,
      });
      if (error) throw friendlyInviteError(error.message);
      return data as string;
    },

    /** Registrar preview (0065): hard licence errors, the soft format warning and possible duplicates. Never blocks by itself. */
    checkRegistration: async (args: { name: string; licenceNumber: string }): Promise<CompanyRegistrationCheck> => {
      await requireCompanyAuthority();
      const { data, error } = await supabase.rpc("mg_company_registration_check", {
        p_name: args.name,
        p_licence: args.licenceNumber || null,
      });
      if (error) throw friendlyInviteError(error.message);
      const d = (data ?? {}) as AnyRow;
      return {
        licenceError: (d.licenceError as string | null) ?? null,
        formatRecognised: (d.formatRecognised as boolean | null) ?? null,
        duplicates: ((d.duplicates ?? []) as AnyRow[]).map((r) => ({
          id: r.id as string,
          name: r.name as string,
          status: r.status as string,
          licenceNumber: (r.licenceNumber as string | null) ?? null,
          reason: r.reason as "same_licence" | "same_name" | "similar_name",
        })),
      };
    },

    /** Registrar to-do (0065): approved/pending/suspended companies that still have no licence number. */
    missingLicence: () =>
      live<{ id: string; name: string; status: string }[]>(
        async () => {
          await requireCompanyAuthority(true);
          const { data, error } = await supabase
            .from("organizations")
            .select("id,name,status")
            .is("licence_number", null)
            .neq("status", "deactivated")
            .order("name", { ascending: true })
            .limit(1000);
          // release order: a database without 0065 has no such column — nothing to list
          if (error) return [];
          return ((data ?? []) as AnyRow[]).map((r) => ({ id: r.id as string, name: r.name as string, status: r.status as string }));
        },
        ["organizations"],
      ),

    /** The last day a company without a licence number may still request a site; null = the grace period is off (0065). */
    licenceGraceUntil: () =>
      live<string | null>(
        async () => {
          await requireCompanyAuthority(true);
          const { data, error } = await supabase.rpc("mg_licence_grace_until");
          // release order: a database without 0065 has no such function — behave as "no grace period"
          if (error) return null;
          return (data as string | null) ?? null;
        },
        ["organizations"],
      ),

    /** The licence grace period as the Ministry sees it (0067). "forbidden" = this account does not hold platform_settings.write. */
    graceStatus: () =>
      live<GraceStatusResult>(
        async () => {
          await requireCompanyAuthority(true);
          const { data, error } = await supabase.rpc("mg_licence_grace_status");
          if (error) {
            // release order: a database without 0067 has no such function — the card simply does not appear
            if (/FORBIDDEN/.test(error.message) || error.code === "42883" || error.code === "PGRST202") return { state: "forbidden" };
            return { state: "error" };
          }
          const d = (data ?? {}) as { until?: string | null; is_active?: boolean; days_left?: number | null; companies_without_licence?: number };
          return {
            state: "ok",
            status: {
              until: d.until ?? null,
              isActive: d.is_active === true,
              daysLeft: typeof d.days_left === "number" ? d.days_left : null,
              companiesWithoutLicence: Number(d.companies_without_licence ?? 0),
            },
          };
        },
        ["organizations"],
      ),

    /** Set the grace date (YYYY-MM-DD) or switch it off (null). The reason is required and recorded in the audit log (0067). */
    setGraceUntil: async (args: { until: string | null; reason: string }): Promise<void> => {
      await requireCompanyAuthority();
      const { error } = await supabase.rpc("mg_set_licence_grace_until", { p_date: args.until, p_reason: args.reason.trim() });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organizations");
    },

    /** The licence expiry register (0111): every company that has a licence number, expired first. Administrator, registrar
     *  and supervisor only; null = not allowed (or the database does not have 0111 yet). */
    licenceExpiryList: () =>
      live<LicenceExpiryRow[] | null>(
        async () => {
          await requireLicenceExpiryUser(true);
          const { data, error } = await supabase.rpc("mg_licence_expiry_list");
          if (error) return null;
          return ((data ?? []) as AnyRow[]).map((r) => ({
            organizationId: String(r.organization_id),
            name: String(r.name ?? ""),
            status: String(r.status ?? ""),
            licenceNumber: String(r.licence_number ?? ""),
            expiresOn: typeof r.expires_on === "string" ? r.expires_on : null,
            daysLeft: typeof r.days_left === "number" ? r.days_left : null,
            state: r.state === "valid" || r.state === "expiring_soon" || r.state === "expired" ? r.state : "none",
          }));
        },
        ["organizations"],
      ),

    /** Record, change (reason required) or clear (null, reason required) a company's licence expiry date (0111). */
    setLicenceExpiry: async (args: { organizationId: string; expiresOn: string | null; reason?: string }): Promise<void> => {
      await requireLicenceExpiryUser();
      const { error } = await supabase.rpc("mg_set_licence_expiry", {
        p_org: args.organizationId,
        p_expires: args.expiresOn,
        p_reason: args.reason?.trim() || null,
      });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organizations");
    },

    /** Licence numbers by company id, for display on company records. */
    licences: () =>
      live<Record<string, string>>(
        async () => {
          await requireCompanyAuthority(true);
          const { data, error } = await supabase.from("organizations").select("id,licence_number").not("licence_number", "is", null).limit(1000);
          if (error) return {};
          return Object.fromEntries(((data ?? []) as AnyRow[]).map((r) => [r.id as string, r.licence_number as string]));
        },
        ["organizations"],
      ),

    /** Add a company's licence number, or correct an existing one (a correction needs a reason of at least 5 characters, 0065). */
    setLicence: async (args: { organizationId: string; licenceNumber: string; reason?: string }): Promise<void> => {
      await requireCompanyAuthority();
      const { error } = await supabase.rpc("mg_set_company_licence", {
        p_org: args.organizationId,
        p_licence: args.licenceNumber,
        p_reason: args.reason?.trim() || null,
      });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organizations");
    },

    /** Create (or reuse) the company-administrator invitation and send the email. */
    inviteAdmin: async (args: { organizationId: string; email: string }) => {
      await requireCompanyAuthority();
      return inviteFunction({ organizationId: args.organizationId, email: args.email });
    },

    resendInvitation: async (args: { invitationId: string }) => {
      await requireCompanyAuthority();
      return inviteFunction({ invitationId: args.invitationId });
    },

    revokeInvitation: async (args: { invitationId: string }) => {
      await requireCompanyAuthority();
      const { error } = await supabase.rpc("mg_revoke_invitation", { p_id: args.invitationId });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organization_invitations");
    },

    setStatus: async (args: { organizationId: string; status: CompanyStatus; reason?: string }) => {
      await requireCompanyAuthority();
      const { error } = await supabase.rpc("mg_set_company_status", {
        p_org: args.organizationId,
        p_status: args.status,
        p_reason: args.reason ?? null,
      });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organizations", "notifications");
    },

    /** Invitations addressed to the signed-in person's verified email. */
    myInvitations: () =>
      live<PendingInvitation[]>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase.rpc("mg_my_pending_invitations");
          // Release order: tolerate a database that has not received migration 0025 yet.
          if (error && (error.code === "PGRST202" || /could not find the function/i.test(error.message ?? ""))) {
            return [];
          }
          if (error) throw backendError(error);
          return ((data ?? []) as AnyRow[]).map((r) => ({
            id: r.id as string,
            organizationId: r.organization_id as string,
            organizationName: r.organization_name as string,
            orgRole: r.org_role as string,
            expiresAt: Date.parse(r.expires_at as string),
          }));
        },
        ["organization_invitations"],
      ),

    acceptInvitation: async (args: { invitationId: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_accept_invitation", { p_id: args.invitationId });
      if (error) throw friendlyInviteError(error.message);
      // Role + company binding changed server-side: re-derive every auth-bound subscription.
      bumpProfileVersion();
    },
  },

  /** Company workforce administration (migration 0026). Every call is authorized by the
   *  database (mg_can_manage_company); nothing here trusts a client-side role. */
  workforce: {
    /** The signed-in company administrator's own licence status (0067). null = not a company administrator (or the database
     *  does not have 0067 yet): nothing is shown. Read-only: companies never set or change the grace period. */
    companyLicenceStatus: () =>
      live<CompanyLicenceStatus | null>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase.rpc("mg_company_licence_status");
          if (error) return null; // FORBIDDEN (not a company administrator), function missing before 0067, or offline: show nothing
          const d = (data ?? {}) as { expires_on?: string | null; expiry_state?: string; expiry_days_left?: number | null; organization_name?: string; has_licence?: boolean; licence_number?: string | null; state?: string; until?: string | null; days_left?: number | null };
          if (d.state !== "licensed" && d.state !== "grace_active" && d.state !== "grace_ended") return null;
          return {
            organizationName: d.organization_name ?? "",
            hasLicence: d.has_licence === true,
            licenceNumber: d.licence_number ?? null,
            state: d.state,
            until: d.until ?? null,
            daysLeft: typeof d.days_left === "number" ? d.days_left : null,
            expiresOn: typeof d.expires_on === "string" ? d.expires_on : null,
            expiryState: d.expiry_state === "valid" || d.expiry_state === "expiring_soon" || d.expiry_state === "expired" ? d.expiry_state : "none",
            expiryDaysLeft: typeof d.expiry_days_left === "number" ? d.expiry_days_left : null,
          };
        },
        ["organizations", "organization_members"],
      ),

    myMembership: () =>
      live<MyMembership | null>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase.rpc("mg_my_membership");
          // Release order: the frontend may be live before migration 0026 is applied.
          // Until then nobody has a company-administration membership: not an error.
          if (error && (error.code === "PGRST202" || /could not find the function/i.test(error.message ?? ""))) {
            return null;
          }
          if (error) throw backendError(error);
          const r = ((data ?? []) as AnyRow[])[0];
          return r
            ? {
                memberId: r.member_id as string,
                organizationId: r.organization_id as string,
                organizationName: r.organization_name as string,
                orgRole: r.org_role as string,
                memberStatus: r.member_status as MyMembership["memberStatus"],
                companyStatus: r.company_status as CompanyStatus,
              }
            : null;
        },
        ["organization_members", "organizations"],
      ),

    /** Display names of the company's active members (migration 0045) — any active member may
     *  ask; no emails. Release order: before 0045 is applied it yields an empty list. */
    memberNames: (args: { organizationId: string }) =>
      live<{ userId: string; name: string | null }[]>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase.rpc("mg_company_member_names", { p_org: args.organizationId });
          if (error && (error.code === "PGRST202" || /could not find the function/i.test(error.message ?? ""))) {
            return [];
          }
          if (error) throw backendError(error);
          return ((data ?? []) as AnyRow[]).map((r) => ({
            userId: r.user_id as string,
            name: (r.name as string) ?? null,
          }));
        },
        ["organization_members", "profiles"],
      ),

    list: (args: { organizationId: string }) =>
      live<{ members: WorkforceMember[]; invitations: CompanyInvitation[] }>(
        async () => {
          await requireAuthed(true);
          const [wf, invs] = await Promise.all([
            supabase.rpc("mg_company_workforce", { p_org: args.organizationId }),
            supabase
              .from("organization_invitations")
              .select("*")
              .eq("organization_id", args.organizationId)
              .order("created_at", { ascending: false })
              .limit(200),
          ]);
          if (wf.error) throw backendError(wf.error);
          if (invs.error) throw backendError(invs.error);
          return {
            members: ((wf.data ?? []) as AnyRow[]).map((r) => ({
              memberId: r.member_id as string,
              userId: r.user_id as string,
              email: (r.email as string) ?? null,
              name: (r.name as string) ?? null,
              orgRole: r.org_role as string,
              status: r.status as WorkforceMember["status"],
              createdAt: Date.parse(r.created_at as string),
            })),
            invitations: ((invs.data ?? []) as AnyRow[]).map((i) => ({
              id: i.id as string,
              organizationId: i.organization_id as string,
              email: i.email as string,
              orgRole: i.org_role as string,
              status: i.status as CompanyInvitation["status"],
              expiresAt: Date.parse(i.expires_at as string),
              lastSentAt: i.last_sent_at ? Date.parse(i.last_sent_at as string) : undefined,
              sendCount: Number(i.send_count ?? 0),
              createdAt: Date.parse(i.created_at as string),
            })),
          };
        },
        ["organization_members", "organization_invitations"],
      ),

    invite: async (args: { organizationId: string; email: string; role: string }) => {
      await requireAuthed();
      return inviteFunction({ organizationId: args.organizationId, email: args.email, role: args.role });
    },
    resendInvitation: async (args: { invitationId: string }) => {
      await requireAuthed();
      return inviteFunction({ invitationId: args.invitationId });
    },
    revokeInvitation: async (args: { invitationId: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_revoke_invitation", { p_id: args.invitationId });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organization_members", "organization_invitations", "organization_member_blocks", "site_assignments", "audit_log", "notifications", "organizations");
    },
    decideRequest: async (args: { memberId: string; approve: boolean; role?: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_decide_membership_request", {
        p_member_id: args.memberId,
        p_approve: args.approve,
        p_role: args.role ?? "worker",
      });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organization_members", "organization_invitations", "organization_member_blocks", "site_assignments", "audit_log", "notifications", "organizations");
    },
    setRole: async (args: { memberId: string; role: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_set_member_role", { p_member_id: args.memberId, p_role: args.role });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organization_members", "organization_invitations", "organization_member_blocks", "site_assignments", "audit_log", "notifications", "organizations");
    },
    revokeMember: async (args: { memberId: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_revoke_member", { p_member_id: args.memberId });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organization_members", "organization_invitations", "organization_member_blocks", "site_assignments", "audit_log", "notifications", "organizations");
    },

    /** Team list including suspended members (migration 0054). Before 0054 is applied it falls
     *  back to the older active/pending list, so the screen keeps working during release. */
    team: (args: { organizationId: string }) =>
      live<WorkforceMember[]>(
        async () => {
          await requireAuthed(true);
          let res = await supabase.rpc("mg_company_team", { p_org: args.organizationId });
          if (res.error && (res.error.code === "PGRST202" || /could not find the function/i.test(res.error.message ?? ""))) {
            res = await supabase.rpc("mg_company_workforce", { p_org: args.organizationId });
          }
          if (res.error) throw backendError(res.error);
          return ((res.data ?? []) as AnyRow[]).map((r) => ({
            memberId: r.member_id as string,
            userId: r.user_id as string,
            email: (r.email as string) ?? null,
            name: (r.name as string) ?? null,
            orgRole: r.org_role as string,
            status: r.status as WorkforceMember["status"],
            createdAt: Date.parse(r.created_at as string),
            statusReason: (r.status_reason as string) ?? undefined,
            statusChangedAt: r.status_changed_at ? Date.parse(r.status_changed_at as string) : undefined,
            statusChangedByName: (r.status_changed_by_name as string) ?? null,
          }));
        },
        ["organization_members", "profiles"],
      ),

    /** People blocked from this company (migration 0054). Empty before it is applied. */
    blocks: (args: { organizationId: string }) =>
      live<CompanyBlock[]>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase.rpc("mg_company_blocks", { p_org: args.organizationId });
          if (error && (error.code === "PGRST202" || /could not find the function/i.test(error.message ?? ""))) {
            return [];
          }
          if (error) throw backendError(error);
          return ((data ?? []) as AnyRow[]).map((r) => ({
            blockId: r.block_id as string,
            email: r.email as string,
            name: (r.name as string) ?? null,
            reason: r.reason as string,
            blockedAt: Date.parse(r.blocked_at as string),
            blockedByName: (r.blocked_by_name as string) ?? null,
          }));
        },
        ["organization_member_blocks", "organization_members"],
      ),

    /** Stops a member's access now; the membership and site assignments are kept. Reason required. */
    suspendMember: async (args: { memberId: string; reason: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_suspend_member", { p_member_id: args.memberId, p_reason: args.reason });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organization_members", "organization_invitations", "organization_member_blocks", "site_assignments", "audit_log", "notifications", "organizations");
    },
    reinstateMember: async (args: { memberId: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_reinstate_member", { p_member_id: args.memberId });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organization_members", "organization_invitations", "organization_member_blocks", "site_assignments", "audit_log", "notifications", "organizations");
    },
    /** Removal with an optional reason; works on active and suspended members. */
    removeMember: async (args: { memberId: string; reason?: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_remove_member", { p_member_id: args.memberId, p_reason: args.reason ?? null });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organization_members", "organization_invitations", "organization_member_blocks", "site_assignments", "audit_log", "notifications", "organizations");
    },
    /** Removal plus a standing block: cannot rejoin, be invited or be reinstated. Reason required. */
    blockMember: async (args: { memberId: string; reason: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_block_member", { p_member_id: args.memberId, p_reason: args.reason });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organization_members", "organization_invitations", "organization_member_blocks", "site_assignments", "audit_log", "notifications", "organizations");
    },
    /** Lifts a block. Does not restore access: they must be invited or approved again. */
    unblock: async (args: { blockId: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_unblock", { p_block_id: args.blockId });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organization_members", "organization_invitations", "organization_member_blocks", "site_assignments", "audit_log", "notifications", "organizations");
    },

    /** A site's people (company administrator, or a site manager assigned to that site). */
    siteRoster: (args: { siteId: string }) =>
      live<SiteRosterMember[]>(
        async () => {
          await requireAuthed(true);
          const { data, error } = await supabase.rpc("mg_site_roster", { p_site_id: args.siteId });
          if (error) throw backendError(error);
          return ((data ?? []) as AnyRow[]).map((r) => ({
            memberId: r.member_id as string,
            userId: r.user_id as string,
            email: (r.email as string) ?? null,
            name: (r.name as string) ?? null,
            orgRole: r.org_role as string,
            assigned: Boolean(r.assigned),
          }));
        },
        ["site_assignments", "organization_members"],
      ),
    /** Migration 0080: every site change carries a written reason (5-500 characters). */
    assignSite: async (args: { memberId: string; siteId: string; reason: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_assign_member_site", { p_member_id: args.memberId, p_site_id: args.siteId, p_reason: args.reason });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organization_members", "organization_invitations", "organization_member_blocks", "site_assignments", "audit_log", "notifications", "organizations");
    },
    /** `allowCompanyWide` is for company administrators only: remove a person's LAST site on purpose. */
    unassignSite: async (args: { memberId: string; siteId: string; reason: string; allowCompanyWide?: boolean }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_unassign_member_site", {
        p_member_id: args.memberId, p_site_id: args.siteId, p_reason: args.reason, p_allow_company_wide: args.allowCompanyWide === true,
      });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organization_members", "organization_invitations", "organization_member_blocks", "site_assignments", "audit_log", "notifications", "organizations");
    },
    /** Remove from one site and assign to another in a single transaction. */
    moveSite: async (args: { memberId: string; fromSiteId: string; toSiteId: string; reason: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_move_member_site", {
        p_member_id: args.memberId, p_from_site: args.fromSiteId, p_to_site: args.toSiteId, p_reason: args.reason,
      });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organization_members", "organization_invitations", "organization_member_blocks", "site_assignments", "audit_log", "notifications", "organizations");
    },
    /** Read-only facts for the warning dialog. */
    siteImpact: async (args: { memberId: string; siteId: string }): Promise<SiteImpact> => {
      await requireAuthed();
      const { data, error } = await supabase.rpc("mg_member_site_impact", { p_member_id: args.memberId, p_site_id: args.siteId });
      if (error) throw friendlyInviteError(error.message);
      const r = (data ?? {}) as Record<string, unknown>;
      return {
        role: String(r.role ?? ""),
        otherSites: Number(r.other_sites ?? 0),
        lastSite: Boolean(r.last_site),
        draftJsas: Number(r.draft_jsas ?? 0),
        pendingJsas: Number(r.pending_jsas ?? 0),
        losesAutoApproval: Boolean(r.loses_auto_approval),
      };
    },

    // ---- Bulk workforce import (migration 0029). The server validates every row; the
    // browser's parsing is only for fast feedback. Imports create PENDING INVITATIONS only.
    importCheck: async (args: { organizationId: string; rows: ImportRow[] }): Promise<ImportOutcome[]> => {
      await requireAuthed();
      const { data, error } = await supabase.rpc("mg_import_check", { p_org: args.organizationId, p_rows: args.rows });
      if (error) throw friendlyInviteError(error.message);
      return (data ?? []) as ImportOutcome[];
    },
    importStart: async (args: { organizationId: string; key: string; filename: string; totalRows: number }): Promise<string> => {
      await requireAuthed();
      const { data, error } = await supabase.rpc("mg_import_start", {
        p_org: args.organizationId,
        p_key: args.key,
        p_filename: args.filename,
        p_total_rows: args.totalRows,
      });
      if (error) throw friendlyInviteError(error.message);
      return data as string;
    },
    importApply: async (args: { importId: string; rows: ImportRow[] }): Promise<ImportOutcome[]> => {
      await requireAuthed();
      const { data, error } = await supabase.rpc("mg_import_apply", { p_import: args.importId, p_rows: args.rows });
      if (error) throw friendlyInviteError(error.message);
      return (data ?? []) as ImportOutcome[];
    },
    importStatus: async (args: { importId: string }): Promise<ImportStatus> => {
      await requireAuthed();
      const { data, error } = await supabase.rpc("mg_import_status", { p_import: args.importId });
      if (error) throw friendlyInviteError(error.message);
      return data as ImportStatus;
    },
    /** The rows that did not become invitations, for the downloadable report. */
    importProblemRows: async (args: { importId: string }) => {
      await requireAuthed();
      const { data, error } = await supabase
        .from("organization_import_rows")
        .select("row_number,email,outcome,message")
        .eq("import_id", args.importId)
        .in("outcome", ["error", "duplicate_in_file"])
        .order("row_number", { ascending: true })
        .limit(2000);
      if (error) throw backendError(error);
      return ((data ?? []) as AnyRow[]).map((r) => ({
        row: Number(r.row_number),
        email: (r.email as string) ?? "",
        outcome: r.outcome as string,
        message: (r.message as string) ?? "",
      }));
    },
    /** Sends the next small batch of an import's unsent invitation emails (retry-safe). */
    sendImportEmails: async (args: { importId: string }): Promise<{ sent: number; failed: number; remaining: number }> => {
      await requireAuthed();
      return (await invokeInviteFunction({ importId: args.importId })) as { sent: number; failed: number; remaining: number };
    },

    /** Requester side: find an approved company (3+ characters) and ask to join. */
    searchCompanies: async (args: { query: string }): Promise<CompanySearchResult[]> => {
      await requireAuthed();
      const { data, error } = await supabase.rpc("mg_search_companies", { p_query: args.query });
      if (error) throw friendlyInviteError(error.message);
      return ((data ?? []) as AnyRow[]).map((r) => ({ id: r.id as string, name: r.name as string }));
    },
    requestMembership: async (args: { organizationId: string }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_request_membership", { p_org: args.organizationId });
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organization_members", "organization_invitations", "organization_member_blocks", "site_assignments", "audit_log", "notifications", "organizations");
    },
    cancelRequest: async () => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_cancel_membership_request");
      if (error) throw friendlyInviteError(error.message);
      notifyLocalWrite("organization_members", "organization_invitations", "organization_member_blocks", "site_assignments", "audit_log", "notifications", "organizations");
    },
  },

  users: {
    currentUser: () =>
      liveDoc<UserProfile>(() => {
        const uid = authUserId();
        return uid ? { table: "profiles", column: "id", value: uid } : null;
      }, mapProfile),
  },

  // ----------------------------------------------------------------- sites
  sites: {
    list: () =>
      live<(Site & { openActions: number })[]>(async () => {
        const user = await requireAuthed(true);
        // Unassigned accounts have no readable scope — empty, not an error.
        if (!user.role) return [];
        const [sitesRaw, casRaw] = await Promise.all([
          allRows<AnyRow>("sites"),
          allRows<AnyRow>("corrective_actions"),
        ]);
        const openBySite = new Map<string, number>();
        for (const ca of casRaw) {
          if (ca.status !== "closed" && ca.status !== "verified") {
            openBySite.set(
              ca.site_id as string,
              (openBySite.get(ca.site_id as string) ?? 0) + 1,
            );
          }
        }
        return sitesRaw
          .map(mapSite)
          .filter((s) => canAccessSite(user, s))
          .sort((a, b) => a.name.localeCompare(b.name))
          .map((s) => ({ ...s, openActions: openBySite.get(s._id) ?? 0 }));
      }, ["sites", "corrective_actions"]),

    get: (args: { siteId: string }) =>
      live<Site | null>(async () => {
        const user = await requireAuthed();
        const site = await getSite(args.siteId);
        // Null (not a throw) so the detail page renders its
        // "not found or access denied" state instead of spinning forever.
        if (!site) return null;
        if (!canAccessSite(user, site)) return null;
        return site;
      }, ["sites"]),

    create: async (args: {
      name: string;
      operatorName: string;
      county: string;
      district?: string;
      community?: string;
      mineralType?: string;
      latitude?: number;
      longitude?: number;
      /** How the position was obtained (default manual_entry). */
      geoSource?: SitePositionSource;
      /** Reported accuracy radius in metres (device GPS). */
      geoAccuracyM?: number;
      notes?: string;
    }) => {
      const user = await requireAdminUser();
      const hasLat = args.latitude !== undefined && args.latitude !== null;
      const hasLng = args.longitude !== undefined && args.longitude !== null;
      if (hasLat !== hasLng)
        throw new Error(
          "INVALID_POSITION: latitude and longitude must be set together.",
        );
      assertSitePosition(args.latitude, args.longitude);
      assertPositionProvenance(args);
      // the code is allocated by the database (0065) — never computed here
      let created: { id: string; code: string };
      try {
        created = await insertReturningRow<{ id: string; code: string }>("sites", {
        name: args.name,
        operator_name: args.operatorName,
        county: args.county,
        district: args.district ?? null,
        community: args.community ?? null,
        mineral_type: args.mineralType ?? null,
        latitude: args.latitude ?? null,
        longitude: args.longitude ?? null,
        geo_source: hasLat ? (args.geoSource ?? "manual_entry") : null,
        geo_accuracy_m: hasLat ? (args.geoAccuracyM ?? null) : null,
        notes: args.notes ?? null,
        status: "pending_verification",
        created_by: user.uid,
        }, "id, code");
      } catch (e) {
        throw siteWriteError(e);
      }
      const { id, code } = created;
      notifyLocalWrite("sites");
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "site.create",
        entityType: "sites",
        entityId: id,
        summary: `Registered site ${code} (${args.name}) in ${args.county}`,
      });
      await refreshPublicStats();
      return id;
    },

    setStatus: async (args: { siteId: string; status: string }) => {
      const user = await requireAdminUser();
      const site = await getSite(args.siteId);
      if (!site) throw new Error("NOT_FOUND");
      if (
        !["active", "suspended", "closed", "pending_verification"].includes(
          args.status,
        )
      ) {
        throw new Error("INVALID_STATUS");
      }
      const { error } = await supabase
        .from("sites")
        .update({ status: args.status })
        .eq("id", args.siteId);
      if (error) throw backendError(error);
      notifyLocalWrite("sites");
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "site.status",
        entityType: "sites",
        entityId: args.siteId,
        summary: `Site ${site.code} status set to ${args.status}`,
      });
    },

    /** Admin site edit (SITE-1). The client only decides WHICH columns
     *  change — the boundary lives server-side:
     *    * RLS "sites update" gates the write on the permission matrix
     *      (mg_has_permission('sites.update') — admin only), and
     *      mg_guard_site_write re-checks it before the row moves;
     *    * the server's mg_audit_row trigger writes the authoritative
     *      before/after diff in the SAME transaction (SEC-1 — the client
     *      cannot write audit_log at all), and sites_touch bumps
     *      row_version/updated_by;
     *    * changing operatorName clears organization_id first so the
     *      sites_org trigger re-resolves (or creates) the tenant by name —
     *      the same contract sites.create uses. A write that changes
     *      nothing is a no-op: no row_version bump, no audit row. */
    update: async (args: {
      siteId: string;
      name?: string;
      operatorName?: string;
      county?: string;
      district?: string;
      community?: string;
      mineralType?: string;
      latitude?: number | null;
      longitude?: number | null;
      /** Provenance of the position being written (default manual_entry). */
      geoSource?: SitePositionSource;
      geoAccuracyM?: number | null;
      notes?: string | null;
    }) => {
      const user = await requireAdminUser();
      assertPositionProvenance(args);
      const site = await getSite(args.siteId);
      if (!site) throw new Error("NOT_FOUND");

      const patch: AnyRow = {};
      const changed: string[] = [];
      /** Queue a column only when the value actually differs from the row
       *  (undefined fields are never sent; null-ish strings normalize to
       *  null so "clear district" works). */
      const put = (column: string, value: unknown, current: unknown) => {
        if (value === (current ?? null)) return;
        patch[column] = value;
        changed.push(column);
      };

      if (args.name !== undefined) {
        const v = args.name.trim();
        if (!v) throw new Error("INVALID_NAME");
        put("name", v, site.name);
      }
      if (args.county !== undefined) {
        const v = args.county.trim();
        if (!v) throw new Error("INVALID_COUNTY");
        put("county", v, site.county);
      }
      if (args.district !== undefined)
        put("district", args.district.trim() || null, site.district);
      if (args.community !== undefined)
        put("community", args.community.trim() || null, site.community);
      if (args.mineralType !== undefined)
        put("mineral_type", args.mineralType.trim() || null, site.mineralType);
      if (args.latitude !== undefined) {
        assertSitePosition(args.latitude, undefined);
        put("latitude", args.latitude, site.latitude);
      }
      if (args.longitude !== undefined) {
        assertSitePosition(undefined, args.longitude);
        put("longitude", args.longitude, site.longitude);
      }
      // A point is a PAIR: never leave a half position that cannot be mapped.
      const nextLat =
        args.latitude !== undefined ? args.latitude : (site.latitude ?? null);
      const nextLng =
        args.longitude !== undefined
          ? args.longitude
          : (site.longitude ?? null);
      if ((nextLat === null) !== (nextLng === null))
        throw new Error(
          "INVALID_POSITION: latitude and longitude must be set together.",
        );
      const moved = "latitude" in patch || "longitude" in patch;
      if (
        moved ||
        args.geoSource !== undefined ||
        args.geoAccuracyM !== undefined
      ) {
        // The stored provenance describes the position it came with: a moved
        // point gets its own source/accuracy (never the old ones), and an
        // earlier verification no longer applies to the new place.
        put(
          "geo_source",
          nextLat === null
            ? null
            : (args.geoSource ??
                (moved ? "manual_entry" : (site.geoSource ?? "manual_entry"))),
          site.geoSource,
        );
        put(
          "geo_accuracy_m",
          nextLat === null ? null : (args.geoAccuracyM ?? null),
          site.geoAccuracyM,
        );
        if (moved && site.geoVerified) put("geo_verified", false, true);
      }
      if (args.notes !== undefined) put("notes", args.notes, site.notes);
      if (args.operatorName !== undefined) {
        const v = args.operatorName.trim();
        if (!v) throw new Error("INVALID_OPERATOR");
        if (v !== site.operatorName) {
          // Re-point the tenant: clear the binding so mg_sync_site_org
          // resolves (or mints) the organization by name on THIS write.
          // (A bare operator_name change on a bound row would be silently
          // re-derived from the old organization — see the sites_org trigger.)
          patch.organization_id = null;
          patch.operator_name = v;
          changed.push("operator_name");
        }
      }

      if (changed.length === 0) return site; // idempotent no-op

      const { error } = await supabase
        .from("sites")
        .update(patch)
        .eq("id", args.siteId);
      if (error) throw siteWriteError(error);
      notifyLocalWrite("sites");
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "site.edit",
        entityType: "sites",
        entityId: args.siteId,
        summary: `Site ${site.code} updated: ${changed.join(", ")}`,
      });
      return (await getSite(args.siteId)) ?? site;
    },

    /** Risk indicator per visible site. With no argument the version in force
     *  now is used; `version` recomputes under that published version (how an
     *  old score is reproduced). SERVER-COMPUTED: mg_risk_scores (SECURITY
     *  INVOKER, migration 0019) selects the config, counts the inputs under
     *  the caller's RLS visibility and builds score + factors in the
     *  database — the client multiplies nothing. */
    riskScores: (args?: { version?: number }) =>
      live<
        Record<
          string,
          {
            score: number;
            factors: { label: string; points: number }[];
            configVersion?: number;
          }
        >
      >(async () => {
        const user = await requireAuthed(true);
        if (!user.role) return {};
        const { data, error } = await supabase.rpc("mg_risk_scores", {
          p_version: args?.version ?? null,
          p_as_of: null,
        });
        if (!error && Array.isArray(data)) {
          const byId: Record<
            string,
            { score: number; factors: RiskFactor[]; configVersion?: number }
          > = {};
          for (const raw of data as AnyRow[]) {
            const { score, factors } = factorsFromBuilt({
              score: raw.score,
              factors: raw.factors,
            });
            byId[String(raw.siteId)] = {
              score,
              factors,
              configVersion: numOf(raw.configVersion),
            };
          }
          return byId;
        }
        // A requested version cannot be honoured without the database
        // config — say so rather than silently scoring under other weights.
        if (args?.version != null) {
          throw error
            ? backendError(error)
            : new Error("RISK_CONFIG_UNAVAILABLE");
        }
        // Fallback (lineage without migration 0019): the original full-input
        // computation under LEGACY_RISK_CONFIG (= version 1) — exact at any
        // size because every input read pages; only the wire cost differs.
        console.warn(
          "[backend] mg_risk_scores unavailable — client-side aggregation fallback:",
          error ? (error.message ?? String(error)) : "unexpected payload",
        );
        const now = Date.now();
        const [sitesRaw, findingsRaw, casRaw, incRaw, envRaw] =
          await Promise.all([
            allRows<AnyRow>("sites"),
            allRows<AnyRow>("findings"),
            allRows<AnyRow>("corrective_actions"),
            allRows<AnyRow>("incidents"),
            allRows<AnyRow>("environmental_observations"),
          ]);
        const sites = sitesRaw
          .map(mapSite)
          .filter((s) => canAccessSite(user, s));
        const byId: Record<string, { score: number; factors: RiskFactor[] }> =
          {};
        for (const site of sites) {
          const { score, factors } = computeRiskFactors(
            site,
            {
              findings: findingsRaw.map(mapFinding),
              correctiveActions: casRaw.map(mapCA),
              incidents: incRaw.map(mapIncident),
              observations: envRaw.map(mapObservation),
            },
            now,
          );
          byId[site._id] = { score, factors };
        }
        return byId;
      }, [
        "sites",
        "findings",
        "corrective_actions",
        "incidents",
        "environmental_observations",
        "risk_config_versions",
      ]),
  },

  // ------------------------------------------------------------ riskConfig
  // RSK-1: the versioned, effective-dated weights. READ by any account with a
  // role (RLS); PUBLISHED only by administrators (RLS + the database guard —
  // this layer checks again so the refusal is a plain error, not a 42501).
  // Versions are append-only: "editing" the weights means publishing a new
  // version; the database assigns the number, the author and the timestamp.
  riskConfig: {
    list: () =>
      live<RiskConfigVersion[]>(async () => {
        const user = await requireAuthed(true);
        if (!user.role) return [];
        const { data, error } = await supabase
          .from("risk_config_versions")
          .select("*")
          .order("version", { ascending: false });
        if (error) throw backendError(error);
        return (data as AnyRow[]).map(mapRiskConfigVersion);
      }, ["risk_config_versions"]),

    publish: async (args: {
      weights: RiskWeights;
      lookbackDays: number;
      changeNote: string;
      /** epoch ms; omitted = effective immediately */
      effectiveFrom?: number;
    }): Promise<RiskConfigVersion> => {
      await requireAdminUser();
      const problem = validateRiskSettings({
        weights: args.weights,
        lookbackDays: args.lookbackDays,
      });
      if (problem) throw new Error(`INVALID_RISK_CONFIG: ${problem}`);
      const note = args.changeNote.trim();
      if (note.length < 3)
        throw new Error("INVALID_RISK_CONFIG: a change note is required");
      const row: Record<string, unknown> = {
        weights: args.weights,
        historical_lookback_days: args.lookbackDays,
        change_note: note,
      };
      if (args.effectiveFrom != null)
        row.effective_from = iso(args.effectiveFrom);
      const id = await insertReturningId("risk_config_versions", row);
      notifyLocalWrite("risk_config_versions");
      const back = await supabase
        .from("risk_config_versions")
        .select("*")
        .eq("id", id)
        .maybeSingle();
      if (back.error) throw backendError(back.error);
      if (!back.data) throw new Error("NOT_FOUND");
      return mapRiskConfigVersion(back.data as AnyRow);
    },
  },

  // ---------------------------------------------------------------- ai
  // §18 AI assistance — FIRST capability only: risk-score explanation.
  // The fixed, user-visible assistance label (doc 08: "output is labeled as
  // assistance").
  // Governed by docs/08_AI_GOVERNANCE.MD. Implementation of the four
  // constraints, as stated:
  //
  // 1. SERVER-SIDE SCOPING — the inputs to the explanation are assembled
  //    by this data layer from the same scoped queries as riskScores; the
  //    caller's identity is re-derived server-side (requireAuthed), and the
  //    site access check is the authorization core's canAccessSite. There
  //    is no prompt-time privilege and no client-supplied content.
  // 2. CITE-OR-ABSTAIN — every explanation sentence is grounded in the
  //    factor's record IDs (computeRiskFactors attaches them). With no
  //    contributing factors the explainer abstains: the output states the
  //    site has no recorded risk inputs rather than inventing narrative.
  //    Nothing is ever synthesized beyond the weight arithmetic.
  // 3. HUMAN CONFIRMATION — the explanation is a read-only walkthrough.
  //    There is NO write path: no mutation, no draft, no state change —
  //    the authoritative record cannot be touched by this surface, so no
  //    confirmation flow is even reachable.
  // 4. PROVIDER KEYS SERVER-SIDE ONLY — satisfied structurally: this
  //    capability needs no provider model at all. It is a deterministic
  //    walkthrough of the existing weighted computation, so there is no
  //    key, no SDK, and no network call anywhere in the path (asserted by
  //    the test suite's source contract).
  //
  // AI output is LABELLED in the UI (never merged into any record), and
  // the hard prohibitions hold: no fabrication (cite-or-abstain), no
  // guilt/violation language (the model counts records, it does not judge),
  // no autonomous decisions (nothing to decide), no authorization bypass
  // (same core), no out-of-scope leakage (same core).
  ai: {
    explainRiskScore: (args: { siteId: string; version?: number }) =>
      live<{
        siteId: string;
        generatedAt: number;
        abstained: boolean;
        summary: string | null;
        citations: string[];
        sentences: {
          factor: string;
          points: number;
          recordIds: string[];
          text: string;
        }[];
        disclaimer: string;
        /** The published risk-config version the explanation was built under
         *  (null on a lineage without migration 0019). */
        configVersion: number | null;
        configEffectiveFrom: number | null;
      } | null>(async () => {
        const user = await requireAuthed();
        if (!user.role) return null; // no AI narrative for role-less accounts
        // SEC-4 v2 — the explanation's inputs are assembled IN THE DATABASE:
        // mg_risk_explanation (SECURITY INVOKER, migration 0014) returns the
        // one site's count aggregates PLUS the record-id arrays the
        // cite-or-abstain contract anchors to. Scope is never re-derived
        // client-side: a site the caller cannot see yields no row — the same
        // null-mask as before ("not found OR out of scope → same null").
        const { data, error } = await supabase.rpc("mg_risk_explanation", {
          p_site_id: args.siteId,
          p_version: args.version ?? null,
          p_as_of: null,
        });
        if (!error && data && typeof data === "object") {
          return explanationFromRow(data as AnyRow);
        }
        if (!error && data == null) return null; // not found OR out of scope
        if (args.version != null) {
          throw error
            ? backendError(error)
            : new Error("RISK_CONFIG_UNAVAILABLE");
        }
        // Fallback (lineage without migration 0014): the original path —
        // same scoped reads as the old riskScores; re-derive server-side.
        console.warn(
          "[backend] mg_risk_explanation unavailable — client-side fallback:",
          error ? (error.message ?? String(error)) : "unexpected payload",
        );
        const site = await getSite(args.siteId);
        if (!site) return null; // null-masked: not found OR out of scope
        if (!canAccessSite(user, site)) return null;
        const [findingsRaw, casRaw, incRaw, envRaw] = await Promise.all([
          allRows<AnyRow>("findings"),
          allRows<AnyRow>("corrective_actions"),
          allRows<AnyRow>("incidents"),
          allRows<AnyRow>("environmental_observations"),
        ]);
        const { score, factors } = computeRiskFactors(
          site,
          {
            findings: findingsRaw.map(mapFinding),
            correctiveActions: casRaw.map(mapCA),
            incidents: incRaw.map(mapIncident),
            observations: envRaw.map(mapObservation),
          },
          Date.now(),
        );

        const citations = [
          ...new Set(factors.flatMap((f) => f.recordIds)),
        ].sort();
        // Cite-or-abstain: with no factors there is nothing to explain —
        // abstain rather than invent a narrative.
        if (factors.length === 0) {
          return {
            siteId: args.siteId,
            generatedAt: Date.now(),
            abstained: true,
            summary: null,
            citations: [],
            sentences: [],
            disclaimer: AI_DISCLAIMER,
            configVersion: null,
            configEffectiveFrom: null,
          };
        }
        return {
          siteId: args.siteId,
          generatedAt: Date.now(),
          abstained: false,
          summary: `The risk indicator of ${score} for ${site.name} (${site.code}) is the sum of ${factors.length} recorded factor${factors.length === 1 ? "" : "s"}; each sentence below names the record it is grounded in.`,
          citations,
          sentences: explanationSentences(factors),
          disclaimer: AI_DISCLAIMER,
          configVersion: null,
          configEffectiveFrom: null,
        };
      }, [
        "sites",
        "findings",
        "corrective_actions",
        "incidents",
        "environmental_observations",
        "risk_config_versions",
      ]),
  },

  // ----------------------------------------------------------- inspections
  inspections: {
    // ------------------------------------------------------- assignments (0079)

    /** Assignments the caller can see: their own, plus — for administrators and
     *  supervisors — those at sites in their scope (row-level security). */
    listAssignments: () =>
      live<InspectionAssignment[]>(async () => {
        await requireStaffUser();
        const rows = await allRows<AnyRow>("inspection_assignments");
        return rows.map(mapAssignment).sort((a, b) => a.dueAt - b.dueAt);
      }, ["inspection_assignments"]),

    /** Staff an administrator/supervisor can assign an inspection to. */
    listAssignableStaff: (args?: { siteId?: string }) =>
      live<AssignableStaff[]>(async () => {
        await requireReviewerUser();
        const { data, error } = await supabase.rpc(
          "mg_assignable_staff",
          args?.siteId ? { p_site: args.siteId } : {},
        );
        if (error) throw backendError(error);
        return ((data ?? []) as AnyRow[]).map((r) => ({
          id: r.id as string,
          name: r.name ?? undefined,
          email: r.email ?? undefined,
          role: r.role,
          scope: r.scope ?? undefined,
          county: r.county ?? undefined,
        }));
      }, ["profiles"]),

    /** Ask a staff member to inspect a site with a template by a date. Only
     *  administrators and supervisors, only at sites in their scope; the
     *  database re-checks all of it (and that the template suits the site). */
    createAssignment: async (args: {
      siteId: string;
      templateId: string;
      assigneeId: string;
      dueAt: number;
      note?: string;
    }) => {
      const user = await requireReviewerUser();
      const site = await getSite(args.siteId);
      if (!site || !canAccessSite(user, site)) throw new Error("FORBIDDEN");
      if (!Number.isFinite(args.dueAt)) throw new Error("ASSIGNMENT_DUE_REQUIRED");
      const note = args.note?.trim() || null;
      if (note && note.length > 500) throw new Error("ASSIGNMENT_NOTE_TOO_LONG");
      const id = await insertReturningId("inspection_assignments", {
        site_id: args.siteId,
        template_id: args.templateId,
        assignee_id: args.assigneeId,
        assigned_by: user.uid,
        due_at: iso(args.dueAt),
        note,
      });
      notifyLocalWrite("inspection_assignments");
      return id;
    },

    /** Move the due date and/or edit the note of an OPEN assignment. */
    updateAssignment: async (args: { assignmentId: string; dueAt?: number; note?: string }) => {
      await requireReviewerUser();
      const patch: AnyRow = {};
      if (args.dueAt !== undefined) {
        if (!Number.isFinite(args.dueAt)) throw new Error("ASSIGNMENT_DUE_REQUIRED");
        patch.due_at = iso(args.dueAt);
      }
      if (args.note !== undefined) {
        const note = args.note.trim() || null;
        if (note && note.length > 500) throw new Error("ASSIGNMENT_NOTE_TOO_LONG");
        patch.note = note;
      }
      if (Object.keys(patch).length === 0) return;
      const { error } = await supabase
        .from("inspection_assignments")
        .update(patch)
        .eq("id", args.assignmentId);
      if (error) throw backendError(error);
      notifyLocalWrite("inspection_assignments");
    },

    /** Cancel an open assignment. An inspection already started from it is
     *  kept and still syncs — it just is not linked. */
    cancelAssignment: async (args: { assignmentId: string }) => {
      await requireReviewerUser();
      const { error } = await supabase
        .from("inspection_assignments")
        .update({ status: "cancelled" })
        .eq("id", args.assignmentId);
      if (error) throw backendError(error);
      notifyLocalWrite("inspection_assignments");
    },

    listTemplates: () =>
      live<InspectionTemplate[]>(async () => {
        await requireAuthed();
        // SEC-4: paged read — no unranged select anywhere (the active filter
        // narrows the set; the ordered Range keeps correctness independent of
        // the server's row cap at any table size).
        const rows = await pagedRows<AnyRow>((from, to) =>
          supabase
            .from("inspection_templates")
            .select("*")
            .eq("active", true)
            .order("id", { ascending: true })
            .range(from, to),
        );
        // 0009: archived templates (soft-deleted) leave every surface.
        return rows.filter((r) => !r.archived_at).map(mapTemplate);
      }, ["inspection_templates"]),

    /** One template by id, REGARDLESS of its published flag. Records that were
     *  already captured against a template (a submitted inspection's answers,
     *  an in-progress field draft) must keep rendering after the template is
     *  unpublished — the active-only listTemplates would make them lose their
     *  name and every recorded answer. RLS limits reads to staff + operators. */
    getTemplate: (args: { templateId: string }) =>
      live<InspectionTemplate | null>(async () => {
        await requireAuthed();
        const { data, error } = await supabase
          .from("inspection_templates")
          .select("*")
          .eq("id", args.templateId)
          .maybeSingle();
        if (error) throw backendError(error);
        return data ? mapTemplate(data) : null;
      }, ["inspection_templates"]),

    /** One recorded layout of a template. An inspection is always read
     *  against the version it was started on (answers are keyed by position,
     *  so a later edit must never re-interpret them). RLS: staff only. */
    getTemplateVersion: (args: { templateId: string; version: number }) =>
      live<InspectionTemplateVersion | null>(async () => {
        await requireAuthed();
        const { data, error } = await supabase
          .from("inspection_template_versions")
          .select("*")
          .eq("template_id", args.templateId)
          .eq("version", args.version)
          .maybeSingle();
        if (error) throw backendError(error);
        return data
          ? {
              templateId: data.template_id as string,
              version: data.version as number,
              name: data.name as string,
              sections: (data.sections ?? []) as InspectionTemplate["sections"],
            }
          : null;
      }, ["inspection_template_versions", "inspection_templates"]),

    /** ALL templates regardless of active flag — the template editor's list
     *  (§11: inspection design configurable without a code change). */
    listTemplatesAll: () =>
      live<InspectionTemplate[]>(async () => {
        const user = await requireStaffUser();
        void user; // inspectors/supervisors may READ templates too — admin surface only for writes
        // SEC-4: paged read ordered by the primary key (stable windows), then
        // displayed newest-first — the same order the SQL ORDER BY produced.
        const rows = await allRows<AnyRow>("inspection_templates");
        // 0009: archived templates are gone from the editor list too —
        // archive is this app's delete (row stays for history/audit).
        return rows
          .filter((r) => !r.archived_at)
          .map(mapTemplate)
          .sort((a, b) => b.createdAt - a.createdAt);
      }, ["inspection_templates"]),

    /** Create or update a template. The sections JSON is validated here —
     *  the client editor enforces shape, but the data layer is the boundary
     *  that must never persist a malformed template into the field flow
     *  (draft answers key on `si:qi`, so shape IS a contract). */
    saveTemplate: async (args: {
      templateId?: string;
      name: string;
      description?: string;
      active: boolean;
      sections: InspectionTemplate["sections"];
      /** Limit the template to these minerals; empty/omitted = every site. */
      mineralTypes?: string[];
    }) => {
      const user = await requireAdminUser();
      const name = args.name.trim();
      if (!name) throw new Error("TEMPLATE_NAME_REQUIRED");
      if (name.length > 120) throw new Error("TEMPLATE_NAME_TOO_LONG");
      const validation = validateTemplateSections(args.sections);
      if (validation) throw new Error(validation);

      const row: Record<string, unknown> = {
        name,
        description: args.description?.trim() || null,
        active: args.active === true,
        sections: args.sections,
        mineral_types: (() => {
          const m = normalizeMineralTypes(args.mineralTypes);
          return m.length > 0 ? m : null;
        })(),
      };
      if (args.templateId) {
        const { error } = await supabase
          .from("inspection_templates")
          .update(row)
          .eq("id", args.templateId);
        if (error) throw backendError(error);
        await logAudit({
          actorId: user.uid,
          actorLabel: await actorLabel(user),
          action: "template.update",
          entityType: "inspection_templates",
          entityId: args.templateId,
          summary: `Template “${name}” updated (${args.sections.length} section(s))`,
        });
        notifyLocalWrite("inspection_templates");
        return args.templateId;
      }
      const id = await insertReturningId("inspection_templates", {
        ...row,
        created_by: user.uid,
      });
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "template.create",
        entityType: "inspection_templates",
        entityId: id,
        summary: `Template “${name}” created (${args.sections.length} section(s))`,
      });
      notifyLocalWrite("inspection_templates");
      return id;
    },

    /** Set the active flag (the publish/unpublish switch). */
    setTemplateActive: async (args: {
      templateId: string;
      active: boolean;
    }) => {
      const user = await requireAdminUser();
      const { error } = await supabase
        .from("inspection_templates")
        .update({ active: args.active })
        .eq("id", args.templateId);
      if (error) throw backendError(error);
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "template.active",
        entityType: "inspection_templates",
        entityId: args.templateId,
        summary: `Template ${args.active ? "published" : "unpublished"}`,
      });
      notifyLocalWrite("inspection_templates");
    },

    /** Archive a template — the soft-delete lifecycle (SEC-2, migration
     *  0009): client DELETE is revoked outright and the guard trigger
     *  refuses hard DELETE for everyone, so archiving (archived_at stamp,
     *  server-audited) is how templates are retired. Refused while
     *  inspections reference the template so history keeps its shape. */
    archiveTemplate: async (args: { templateId: string }) => {
      const user = await requireAdminUser();
      const used = await supabase
        .from("inspections")
        .select("id")
        .eq("template_id", args.templateId)
        .limit(1);
      if (used.error) throw backendError(used.error);
      if ((used.data ?? []).length > 0) throw new Error("TEMPLATE_IN_USE");
      // archived_at is the only client-supplied piece (wall clock); the
      // attribution (updated_by) and the audit row are stamped server-side.
      const { error } = await supabase
        .from("inspection_templates")
        .update({ archived_at: new Date().toISOString() })
        .eq("id", args.templateId);
      if (error) throw backendError(error);
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "template.archive",
        entityType: "inspection_templates",
        entityId: args.templateId,
        summary: "Template archived",
      });
      notifyLocalWrite("inspection_templates");
    },

    list: () =>
      live<InspectionListRow[]>(async () => {
        const user = await requireAuthed(true);
        if (!user.role) return [];
        return fetchInspections(user);
      }, ["inspections", "sites"]),

    /** SEC-4 v2 — the inspections list page's keyset page (migration 0014's
     *  SECURITY INVOKER mg_inspections_page): (created_at, id) DESC windows.
     *  The inspector-owns-row rule is already an RLS predicate on the table,
     *  so the page reproduces the client list's visible set without
     *  re-deriving scope. Fallback on a pre-0014 lineage: the complete
     *  authorized feed in one page (exact, just not incremental); a load-more
     *  request returns an empty page rather than repeating rows. */
    inspectionsPage: async (args: {
      before?: KeysetCursor | null;
      limit?: number;
    }): Promise<KeysetPage<InspectionListRow>> => {
      const user = await requireAuthed(true);
      if (!user.role) return { rows: [], nextCursor: null, source: "fallback" };
      const limit = Math.min(
        Math.max(1, Math.trunc(args.limit ?? KEYSET_PAGE_SIZE)),
        POSTGREST_MAX_ROWS,
      );
      const viaRpc = await keysetPageRpc(
        "mg_inspections_page",
        args.before ?? null,
        limit,
        mapInspectionPageRow,
      );
      if (viaRpc) return viaRpc;
      if (args.before)
        return { rows: [], nextCursor: null, source: "fallback" };
      console.warn(
        "[backend] mg_inspections_page unavailable — full authorized feed in one page (migration 0014 not applied); list stays exact, paging inactive",
      );
      return {
        rows: await fetchInspections(user),
        nextCursor: null,
        source: "fallback",
      };
    },

    /** The §9 compliance export's row source (see api.exports): the same
     *  keyset-page contract over corrective actions + finding + site, joined
     *  in SQL. No UI page consumes it — the live feed keeps its richer
     *  openest-first ordering. */
    compliancePage: async (args: {
      before?: KeysetCursor | null;
      limit?: number;
    }): Promise<KeysetPage<CompliancePageRow>> => {
      const user = await requireAuthed(true);
      if (!user.role) return { rows: [], nextCursor: null, source: "fallback" };
      const limit = Math.min(
        Math.max(1, Math.trunc(args.limit ?? KEYSET_PAGE_SIZE)),
        POSTGREST_MAX_ROWS,
      );
      const viaRpc = await keysetPageRpc(
        "mg_compliance_page",
        args.before ?? null,
        limit,
        mapCompliancePageRow,
      );
      if (viaRpc) return viaRpc;
      if (args.before)
        return { rows: [], nextCursor: null, source: "fallback" };
      console.warn(
        "[backend] mg_compliance_page unavailable — full authorized feed in one page (migration 0014 not applied); export stays exact, streaming inactive",
      );
      return {
        rows: await fetchCompliance(user),
        nextCursor: null,
        source: "fallback",
      };
    },

    get: (args: { inspectionId: string }) =>
      live<Inspection | null>(async () => {
        const user = await requireAuthed();
        const { data, error } = await supabase
          .from("inspections")
          .select("*")
          .eq("id", args.inspectionId)
          .maybeSingle();
        if (error) throw backendError(error);
        if (!data) return null;
        const insp = mapInspection(data);
        const site = await getSite(insp.siteId);
        if (!site || !canAccessSite(user, site)) return null;
        return insp;
      }, ["inspections"]),

    createDraft: async (args: {
      siteId: string;
      templateId: string;
      /** The layout the inspector filled in; omitted = the current version. */
      templateVersion?: number;
      /** The assignment being fulfilled (0079); ignored if it is no longer open. */
      assignmentId?: string;
      clientRef?: string;
    }) => {
      const user = await requireStaffUser();
      // An inspector starts an inspection from an assignment (0088): what is
      // inspected, where and by whom is decided by an administrator or
      // supervisor, who may still record an unscheduled inspection.
      if (user.role === ROLES.INSPECTOR && !args.assignmentId)
        throw new Error("ASSIGNMENT_REQUIRED");
      const site = await getSite(args.siteId);
      if (!site) throw new Error("NOT_FOUND");
      if (user.scope === "county" && user.county !== site.county)
        throw new Error("FORBIDDEN");

      // Offline dedupe: same clientRef returns the existing record.
      if (args.clientRef) {
        const { data } = await supabase
          .from("inspections")
          .select("id")
          .eq("client_ref", args.clientRef)
          .limit(1);
        if (data && data.length > 0) return data[0].id as string;
      }

      const id = await insertReturningId("inspections", {
        site_id: args.siteId,
        template_id: args.templateId,
        template_version: args.templateVersion ?? null,
        assignment_id: args.assignmentId ?? null,
        inspector_id: user.uid,
        status: "draft",
        client_ref: args.clientRef ?? null,
      });
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "inspection.draft",
        entityType: "inspections",
        entityId: id,
        summary: `Draft inspection created at ${site.code}`,
      });
      return id;
    },

    updateDraft: async (args: {
      inspectionId: string;
      answers?: Record<string, unknown>;
      notes?: string;
      latitude?: number;
      longitude?: number;
      gpsAccuracyM?: number;
    }) => {
      const user = await requireAuthed();
      const { data, error: e1 } = await supabase
        .from("inspections")
        .select("*")
        .eq("id", args.inspectionId)
        .maybeSingle();
      if (e1) throw backendError(e1);
      if (!data) throw new Error("NOT_FOUND");
      const insp = mapInspection(data);
      if (insp.inspectorId !== user.uid) throw new Error("FORBIDDEN");
      if (insp.status !== "draft") throw new Error("NOT_EDITABLE");
      const patch: AnyRow = {};
      if (args.answers !== undefined) patch.answers = args.answers;
      if (args.notes !== undefined) patch.notes = args.notes;
      if (args.latitude !== undefined) patch.latitude = args.latitude;
      if (args.longitude !== undefined) patch.longitude = args.longitude;
      if (args.gpsAccuracyM !== undefined)
        patch.gps_accuracy_m = args.gpsAccuracyM;
      const { error } = await supabase
        .from("inspections")
        .update(patch)
        .eq("id", args.inspectionId);
      if (error) throw backendError(error);
    },

    submit: async (args: { inspectionId: string }) => {
      const user = await requireAuthed();
      const { data, error: e1 } = await supabase
        .from("inspections")
        .select("*")
        .eq("id", args.inspectionId)
        .maybeSingle();
      if (e1) throw backendError(e1);
      if (!data) throw new Error("NOT_FOUND");
      const insp = mapInspection(data);
      if (insp.inspectorId !== user.uid) throw new Error("FORBIDDEN");
      if (insp.status !== "draft") throw new Error("NOT_EDITABLE");
      const { error } = await supabase
        .from("inspections")
        .update({ status: "under_review", submitted_at: iso(Date.now()) })
        .eq("id", args.inspectionId);
      if (error) throw backendError(error);
      const site = await getSite(insp.siteId);
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "inspection.submit",
        entityType: "inspections",
        entityId: args.inspectionId,
        summary: `Inspection submitted for review at ${site?.code ?? insp.siteId}`,
      });
      await refreshPublicStats();
    },

    review: async (args: {
      inspectionId: string;
      decision: "approved" | "rejected";
      note?: string;
    }) => {
      const user = await requireReviewerUser();
      // A rejection must say what to correct: the inspector is told, and a
      // revision is opened for them (migration 0095 enforces this too).
      const reviewNote = args.note?.trim() || undefined;
      const { data, error: e1 } = await supabase
        .from("inspections")
        .select("*")
        .eq("id", args.inspectionId)
        .maybeSingle();
      if (e1) throw backendError(e1);
      if (!data) throw new Error("NOT_FOUND");
      if (data.status !== "under_review") throw new Error("NOT_REVIEWABLE");
      if (args.decision === "rejected" && !reviewNote)
        throw new Error("REVIEW_NOTE_REQUIRED");
      const { error } = await supabase
        .from("inspections")
        .update({
          status: args.decision,
          reviewed_at: iso(Date.now()),
          reviewer_id: user.uid,
          review_note: reviewNote ?? null,
        })
        .eq("id", args.inspectionId);
      if (error) throw backendError(error);
      const site = await getSite((data as AnyRow).site_id as string);
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: `inspection.${args.decision}`,
        entityType: "inspections",
        entityId: args.inspectionId,
        summary: `Inspection at ${site?.code ?? (data as AnyRow).site_id} ${args.decision} by reviewer`,
      });
    },

    /** The rejected inspection this one revises and the revision that replaced
     *  it, for the lineage panel (0095). Each side is absent when it does not exist. */
    getRevisionContext: (args: { inspectionId: string }) =>
      live<RevisionContext>(async () => {
        await requireAuthed();
        const { data: cur, error: e1 } = await supabase
          .from("inspections")
          .select("revision_of")
          .eq("id", args.inspectionId)
          .maybeSingle();
        // The app can deploy a few minutes before migration 0095 is approved; until
        // then the column does not exist and there is simply no lineage to show.
        if (e1) return {};
        let previous: RevisionContext["previous"];
        const prevId = (cur as AnyRow | null)?.revision_of as string | undefined;
        if (prevId) {
          const { data: p, error: e2 } = await supabase
            .from("inspections")
            .select("id,status,review_note,reviewed_at,revision_number")
            .eq("id", prevId)
            .maybeSingle();
          if (e2) throw backendError(e2);
          if (p)
            previous = {
              _id: p.id as string,
              status: p.status as string,
              reviewNote: (p.review_note as string | null) ?? undefined,
              reviewedAt: toMsOrNull(p.reviewed_at) ?? undefined,
              revisionNumber: (p.revision_number as number) ?? 1,
            };
        }
        const { data: n, error: e3 } = await supabase
          .from("inspections")
          .select("id,status,revision_number")
          .eq("revision_of", args.inspectionId)
          .maybeSingle();
        if (e3) throw backendError(e3);
        return {
          previous,
          next: n
            ? {
                _id: n.id as string,
                status: n.status as string,
                revisionNumber: (n.revision_number as number) ?? 2,
              }
            : undefined,
        };
      }, ["inspections"]),

    /** Starting an assignment that revises a rejected inspection: what to carry
     *  over. The rejected inspection's answers are copied, except photos and
     *  signatures (those must be captured again — the rejected record keeps its
     *  own files), and the draft stays on the template VERSION it was started on
     *  so the answer positions still mean the same thing. Null when the
     *  assignment is not a revision, or the caller is not its inspector. */
    revisionSeed: async (args: { assignmentId: string }): Promise<RevisionSeed | null> => {
      const user = await requireStaffUser();
      const { data: asg, error: e1 } = await supabase
        .from("inspection_assignments")
        .select("revises_inspection_id")
        .eq("id", args.assignmentId)
        .maybeSingle();
      if (e1) throw backendError(e1);
      const prevId = (asg as AnyRow | null)?.revises_inspection_id as string | undefined;
      if (!prevId) return null;
      const { data: row, error: e2 } = await supabase
        .from("inspections")
        .select("*")
        .eq("id", prevId)
        .maybeSingle();
      if (e2) throw backendError(e2);
      if (!row) return null;
      const prev = mapInspection(row);
      if (prev.inspectorId !== user.uid || prev.status !== "rejected") return null;
      let skip = new Set<string>();
      if (prev.templateVersion != null) {
        const { data: v, error: e3 } = await supabase
          .from("inspection_template_versions")
          .select("sections")
          .eq("template_id", prev.templateId)
          .eq("version", prev.templateVersion)
          .maybeSingle();
        if (e3) throw backendError(e3);
        const sections = ((v as AnyRow | null)?.sections ?? []) as InspectionTemplate["sections"];
        skip = new Set<string>();
        sections.forEach((sec, si) =>
          sec.questions.forEach((q, qi) => {
            if (q.answerType === "photo" || q.answerType === "signature") skip.add(`${si}:${qi}`);
          }),
        );
      }
      const answers: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(prev.answers ?? {})) {
        if (!skip.has(k)) answers[k] = val;
      }
      return {
        previousId: prev._id,
        templateVersion: prev.templateVersion,
        answers,
        notes: prev.notes,
        reason: prev.reviewNote,
      };
    },

    listFindingsForInspection: (args: { inspectionId: string }) =>
      live<Finding[]>(async () => {
        const user = await requireAuthed();
        const { data: inspRow, error: e1 } = await supabase
          .from("inspections")
          .select("*")
          .eq("id", args.inspectionId)
          .maybeSingle();
        if (e1) throw backendError(e1);
        if (!inspRow) throw new Error("NOT_FOUND");
        const insp = mapInspection(inspRow);
        const site = await getSite(insp.siteId);
        if (!site || !canAccessSite(user, site)) throw new Error("FORBIDDEN");
        // SEC-4: the same paged read as every whole-table scan — a parent's
        // findings are bounded by that parent's volume, but the read must
        // never depend on the server's row cap.
        const rows = await pagedEqRows<AnyRow>(
          "findings",
          "inspection_id",
          args.inspectionId,
        );
        return rows.map(mapFinding);
      }, ["findings"]),

    /** Findings feed for the operator portal (§20): every finding on sites
     *  the caller can access, joined with site identity. Operators are
     *  strictly tenant-scoped (RLS + mirror); staff get their own scope. */
    listMyFindings: () =>
      live<
        (Finding & { siteCode: string; siteName: string; county: string })[]
      >(async () => {
        const user = await requireAuthed(true);
        if (!user.role) return [];
        const [findingRaw, siteRaw] = await Promise.all([
          allRows<AnyRow>("findings"),
          allRows<AnyRow>("sites"),
        ]);
        const sites = new Map(siteRaw.map((r) => [r.id as string, mapSite(r)]));
        const out = [];
        for (const r of findingRaw) {
          const f = mapFinding(r);
          const site = sites.get(f.siteId);
          if (!site || !canAccessSite(user, site)) continue;
          out.push({
            ...f,
            siteCode: site.code,
            siteName: site.name,
            county: site.county,
          });
        }
        // Openest findings first, then newest.
        const openRank = (s: Finding["status"]) =>
          s === "open"
            ? 0
            : s === "acknowledged"
              ? 1
              : s === "resolved"
                ? 2
                : 3;
        out.sort(
          (a, b) =>
            openRank(a.status) - openRank(b.status) ||
            b.createdAt - a.createdAt,
        );
        return out;
      }, ["findings", "sites"]),

    addFinding: async (args: {
      inspectionId: string;
      title: string;
      description?: string;
      severity: Finding["severity"];
    }) => {
      const user = await requireStaffUser();
      const { data: inspRow, error: e1 } = await supabase
        .from("inspections")
        .select("*")
        .eq("id", args.inspectionId)
        .maybeSingle();
      if (e1) throw backendError(e1);
      if (!inspRow) throw new Error("NOT_FOUND");
      const insp = mapInspection(inspRow);
      // Reviewers can always record a finding; an inspector only until the
      // inspection is approved (migration 0091 enforces the same).
      if (!mayRecordFinding(user.role, insp)) throw new Error("FINDING_LOCKED");
      const site = await getSite(insp.siteId);
      if (!site) throw new Error("NOT_FOUND");
      const id = await insertReturningId("findings", {
        inspection_id: args.inspectionId,
        site_id: insp.siteId,
        title: args.title,
        description: args.description ?? null,
        severity: args.severity,
        status: "open",
        created_by_id: user.uid,
      });
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "finding.create",
        entityType: "findings",
        entityId: id,
        summary: `${args.severity.toUpperCase()} finding recorded: ${args.title}`,
      });
      return id;
    },

    updateFindingStatus: async (args: {
      findingId: string;
      status: Finding["status"];
    }) => {
      const user = await requireAuthed();
      const { data, error: e1 } = await supabase
        .from("findings")
        .select("*")
        .eq("id", args.findingId)
        .maybeSingle();
      if (e1) throw backendError(e1);
      if (!data) throw new Error("NOT_FOUND");
      const finding = mapFinding(data);
      const site = await getSite(finding.siteId);
      if (!site) throw new Error("NOT_FOUND");
      const isOwner = finding.createdById === user.uid;
      const isReviewer =
        user.role === ROLES.ADMIN || user.role === ROLES.SUPERVISOR;
      const isSiteOperator =
        user.role === ROLES.OPERATOR && user.operatorName === site.operatorName;
      // Operators may only acknowledge; staff/reviewers may resolve/verify.
      if (isSiteOperator) {
        if (args.status !== "acknowledged") throw new Error("FORBIDDEN");
      } else if (!isOwner && !isReviewer) {
        throw new Error("FORBIDDEN");
      }
      const { error } = await supabase
        .from("findings")
        .update({ status: args.status })
        .eq("id", args.findingId);
      if (error) throw backendError(error);
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "finding.status",
        entityType: "findings",
        entityId: args.findingId,
        summary: `Finding "${finding.title}" set to ${args.status}`,
      });
    },

    listCorrectiveActions: (args: { findingId: string }) =>
      live<CorrectiveAction[]>(async () => {
        const user = await requireAuthed();
        const { data, error: e1 } = await supabase
          .from("findings")
          .select("*")
          .eq("id", args.findingId)
          .maybeSingle();
        if (e1) throw backendError(e1);
        if (!data) throw new Error("NOT_FOUND");
        const finding = mapFinding(data);
        const site = await getSite(finding.siteId);
        if (!site || !canAccessSite(user, site)) throw new Error("FORBIDDEN");
        // SEC-4: paged read (see listFindingsForInspection).
        const rows = await pagedEqRows<AnyRow>(
          "corrective_actions",
          "finding_id",
          args.findingId,
        );
        return rows.map(mapCA);
      }, ["corrective_actions"]),

    listSiteCorrectiveActions: (args: { siteId: string }) =>
      live<CorrectiveAction[]>(async () => {
        const user = await requireAuthed();
        const site = await getSite(args.siteId);
        if (!site || !canAccessSite(user, site)) return [];
        // SEC-4: paged read (see listFindingsForInspection).
        const rows = await pagedEqRows<AnyRow>(
          "corrective_actions",
          "site_id",
          args.siteId,
        );
        return rows.map(mapCA);
      }, ["corrective_actions"]),

    /** Compliance obligations for the operator portal (§20): every corrective
     *  action on sites the caller can access, joined with the finding title
     *  and site identity. Operators are strictly tenant-scoped by RLS + the
     *  client mirror; staff get the same feed over their own scope. */
    listMyCorrectiveActions: () =>
      live<ComplianceListRow[]>(async () => {
        const user = await requireAuthed(true);
        if (!user.role) return [];
        // Company accounts see corrective actions only as a site manager or
        // safety officer; everyone else gets an empty, honest list.
        if (user.role === ROLES.OPERATOR && (await memberMayWorkCorrectiveActions()) === false)
          return [];
        return fetchCompliance(user);
      }, ["corrective_actions", "findings", "sites"]),

    /** May the signed-in company member work corrective actions (migration 0046)?
     *  null = the rule is not deployed yet; callers fall back to the membership role. */
    canWorkCorrectiveActions: () =>
      live<boolean | null>(async () => {
        await requireAuthed(true);
        return memberMayWorkCorrectiveActions();
      }, ["organization_members", "organizations"]),

    openCorrectiveAction: async (args: {
      findingId: string;
      description: string;
      dueAt: number;
    }) => {
      const user = await requireStaffUser();
      const { data, error: e1 } = await supabase
        .from("findings")
        .select("*")
        .eq("id", args.findingId)
        .maybeSingle();
      if (e1) throw backendError(e1);
      if (!data) throw new Error("NOT_FOUND");
      const finding = mapFinding(data);
      const site = await getSite(finding.siteId);
      if (!site) throw new Error("NOT_FOUND");
      const id = await insertReturningId("corrective_actions", {
        finding_id: args.findingId,
        site_id: finding.siteId,
        description: args.description,
        status: "open",
        due_at: iso(args.dueAt),
        opened_by_id: user.uid,
      });
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "ca.open",
        entityType: "corrective_actions",
        entityId: id,
        summary: `Corrective action opened (due ${new Date(args.dueAt).toISOString().slice(0, 10)}): ${args.description.slice(0, 80)}`,
      });
      return id;
    },

    respondCorrectiveAction: async (args: {
      caId: string;
      operatorNote: string;
      /** row_version the operator was looking at (OFF-4). When present the
       *  update is conditional on it — a row someone else changed first
       *  answers CONFLICT (HTTP 409) with a snapshot for the resolution
       *  screen instead of silently overwriting their work. */
      expectedRowVersion?: number;
    }) => {
      const user = await requireAuthed();
      const { data, error: e1 } = await supabase
        .from("corrective_actions")
        .select("*")
        .eq("id", args.caId)
        .maybeSingle();
      if (e1) throw backendError(e1);
      if (!data) throw new Error("NOT_FOUND");
      const ca = mapCA(data);
      const site = await getSite(ca.siteId);
      if (!site) throw new Error("NOT_FOUND");
      // Tenancy follows the same rule the read path uses (organization id,
      // legacy name only as a fallback) — a bare name compare refused
      // companies whose sites are bound by id but carry another spelling.
      if (user.role !== ROLES.OPERATOR || !canAccessSite(user, site))
        throw new Error("FORBIDDEN");
      // Only site managers and safety officers may answer (migration 0046);
      // asked up front so the person gets a clear reason, not a bare refusal.
      if ((await memberMayWorkCorrectiveActions()) === false)
        throw new Error("FORBIDDEN_ROLE");
      // Idempotent replay (OFF: mid-sync crash): the server applied this
      // response but the local queue removal was interrupted. Same note on
      // an already-submitted action IS the desired end state — report
      // success so the queue drains instead of dead-ending on the guard.
      if (
        ca.status === "submitted" &&
        (ca.operatorNote ?? "") === args.operatorNote
      ) {
        return;
      }
      let query = supabase
        .from("corrective_actions")
        .update({ operator_note: args.operatorNote, status: "submitted" })
        .eq("id", args.caId);
      if (args.expectedRowVersion != null) {
        query = query.eq("row_version", args.expectedRowVersion);
      }
      const { data: updated, error } = await query.select("id");
      if (error) throw backendError(error);
      if (
        args.expectedRowVersion != null &&
        (!updated || updated.length === 0)
      ) {
        // Zero rows matched: someone bumped row_version first. Fetch the
        // current row so the human resolution screen can show both sides.
        const { data: cur } = await supabase
          .from("corrective_actions")
          .select("*")
          .eq("id", args.caId)
          .maybeSingle();
        if (!cur) throw new Error("NOT_FOUND");
        const curCa = mapCA(cur);
        const conflict = new Error(
          `CONFLICT:${JSON.stringify({
            server: {
              status: curCa.status,
              operatorNote: curCa.operatorNote ?? null,
              rowVersion: curCa.rowVersion ?? null,
              closedAt: curCa.closedAt ?? null,
              verifiedById: curCa.verifiedById ?? null,
            },
          })}`,
        ) as Error & { code?: string };
        conflict.code = "409";
        throw conflict;
      }
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "ca.respond",
        entityType: "corrective_actions",
        entityId: args.caId,
        summary: "Operator response submitted for corrective action",
      });
    },

    decideCorrectiveAction: async (args: {
      caId: string;
      decision: CorrectiveAction["status"];
    }) => {
      const user = await requireReviewerUser();
      const { data, error: e1 } = await supabase
        .from("corrective_actions")
        .select("*")
        .eq("id", args.caId)
        .maybeSingle();
      if (e1) throw backendError(e1);
      if (!data) throw new Error("NOT_FOUND");
      const ca = mapCA(data);
      const { error } = await supabase
        .from("corrective_actions")
        .update({
          status: args.decision,
          verified_by_id: user.uid,
          closed_at:
            args.decision === "closed"
              ? iso(Date.now())
              : ca.closedAt
                ? iso(ca.closedAt)
                : null,
        })
        .eq("id", args.caId);
      if (error) throw backendError(error);
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: `ca.${args.decision}`,
        entityType: "corrective_actions",
        entityId: args.caId,
        summary: `Corrective action ${args.decision}`,
      });
    },
  },

  // --------------------------------------------------------------- records
  records: {
    listIncidents: () =>
      live<
        (Incident & { siteCode: string; siteName: string; county: string })[]
      >(async () => {
        const user = await requireAuthed(true);
        if (!user.role) return [];
        return fetchIncidents(user);
      }, ["incidents", "sites"]),

    /** SEC-4 v2 — the incidents list page's keyset page (migration 0014's
     *  SECURITY INVOKER mg_incidents_page): (occurred_at, id) DESC windows
     *  resumable by cursor, immune to offset skew from concurrent inserts.
     *  On a lineage without 0014 the FIRST page falls back to the complete
     *  authorized feed in one page (hasMore=false — exact either way), and a
     *  load-more request returns an EMPTY page rather than repeating rows
     *  that fallback already carried. */
    incidentsPage: async (args: {
      before?: KeysetCursor | null;
      limit?: number;
    }): Promise<
      KeysetPage<
        Incident & { siteCode: string; siteName: string; county: string }
      >
    > => {
      const user = await requireAuthed(true);
      if (!user.role) return { rows: [], nextCursor: null, source: "fallback" };
      const limit = Math.min(
        Math.max(1, Math.trunc(args.limit ?? KEYSET_PAGE_SIZE)),
        POSTGREST_MAX_ROWS,
      );
      const viaRpc = await keysetPageRpc(
        "mg_incidents_page",
        args.before ?? null,
        limit,
        mapIncidentPageRow,
      );
      if (viaRpc) return viaRpc;
      if (args.before)
        return { rows: [], nextCursor: null, source: "fallback" };
      console.warn(
        "[backend] mg_incidents_page unavailable — full authorized feed in one page (migration 0014 not applied); list stays exact, paging inactive",
      );
      return {
        rows: await fetchIncidents(user),
        nextCursor: null,
        source: "fallback",
      };
    },

    getIncident: (args: { incidentId: string }) =>
      live<Incident | null>(async () => {
        const user = await requireAuthed();
        const { data, error } = await supabase
          .from("incidents")
          .select("*")
          .eq("id", args.incidentId)
          .maybeSingle();
        if (error) throw backendError(error);
        if (!data) return null;
        const inc = mapIncident(data);
        const site = await getSite(inc.siteId);
        if (!site || !canAccessSite(user, site)) return null;
        return {
          ...inc,
          siteCode: site.code,
          siteName: site.name,
          county: site.county,
        };
      }, ["incidents", "sites"]),

    reportIncident: async (args: {
      siteId: string;
      type: Incident["type"];
      severity: Incident["severity"];
      description: string;
      occurredAt: number;
      fatalities?: number;
      injured?: number;
      clientRef?: string;
      /** The JSA that applied to the work, OR why none did (one is required, migration 0121). */
      jsaId?: string;
      jsaNotApplicableReason?: string;
      /** Set only when replaying a report queued offline before the declaration rule existed. */
      legacyOffline?: boolean;
    }) => {
      const user = await requireAuthed();
      // Offline dedupe: the same queued submission replayed after reconnect
      // must not create a second incident record.
      if (args.clientRef) {
        const { data } = await supabase
          .from("incidents")
          .select("id")
          .eq("client_ref", args.clientRef)
          .limit(1);
        if (data && data.length > 0) return data[0].id as string;
      }
      const site = await getSite(args.siteId);
      if (!site) throw new Error("NOT_FOUND");
      if (!canAccessSite(user, site)) throw new Error("FORBIDDEN");
      const row = {
        site_id: args.siteId,
        type: args.type,
        severity: args.severity,
        description: args.description,
        occurred_at: iso(args.occurredAt),
        fatalities: args.fatalities ?? null,
        injured: args.injured ?? null,
        status: "reported",
        client_ref: args.clientRef ?? null,
        reported_by_id: user.uid,
        report_source: user.role === ROLES.OPERATOR ? "operator" : "inspector",
      };
      // The declaration: a JSA, or the reason there was none. The database refuses a report with neither.
      const declaration = (args.jsaId
          ? { jsa_id: args.jsaId }
          : args.jsaNotApplicableReason
            ? { jsa_not_applicable_reason: args.jsaNotApplicableReason }
            : args.legacyOffline && args.clientRef
              ? { jsa_not_applicable_reason: "legacy_offline_report" }
              : {});
      let id;
      try {
        id = await insertReturningId("incidents", { ...row, ...declaration });
      } catch (e) {
        // code can be deployed before migration 0121: a database without these columns still accepts the report
        if (!/jsa_(id|not_applicable_reason).*(column|schema cache)/i.test((e as Error).message)) throw e;
        id = await insertReturningId("incidents", row);
      }
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "incident.report",
        entityType: "incidents",
        entityId: id,
        summary: `${args.type.replace("_", " ")} reported at ${site.code}`,
      });
      await refreshPublicStats();
      return id;
    },

    /**
     * A company decides the status of ITS incident reports. Only an active administrator of the company that owns the
     * site may call this (the database function and the update guard both enforce it); the Ministry reads the record
     * and contacts the company through notices or corrective actions instead.
     */
    setIncidentStatus: async (args: {
      incidentId: string;
      status: "reported" | "investigating" | "closed";
    }) => {
      await requireAuthed();
      const { error } = await supabase.rpc("mg_set_incident_status", {
        p_incident: args.incidentId,
        p_status: args.status,
      });
      if (error) throw backendError(error);
      // Re-read every open incident view straight away (list, record, counts).
      notifyLocalWrite("incidents");
    },

    listObservations: () =>
      live<EnvironmentalObservation[]>(async () => {
        const user = await requireAuthed(true);
        if (!user.role) return [];
        const [obsRaw, siteRaw] = await Promise.all([
          allRows<AnyRow>("environmental_observations"),
          allRows<AnyRow>("sites"),
        ]);
        const byId = new Map(siteRaw.map((r) => [r.id as string, mapSite(r)]));
        const out: EnvironmentalObservation[] = [];
        for (const r of obsRaw) {
          const o = mapObservation(r);
          const site = byId.get(o.siteId);
          if (!site) continue;
          if (!canAccessSite(user, site)) continue;
          out.push({
            ...o,
            siteCode: site.code,
            siteName: site.name,
            county: site.county,
          });
        }
        out.sort((a, b) => b.observedAt - a.observedAt);
        return out;
      }, ["environmental_observations", "sites"]),

    getObservation: (args: { observationId: string }) =>
      live<EnvironmentalObservation | null>(async () => {
        const user = await requireAuthed();
        const { data, error } = await supabase
          .from("environmental_observations")
          .select("*")
          .eq("id", args.observationId)
          .maybeSingle();
        if (error) throw backendError(error);
        if (!data) return null;
        const obs = mapObservation(data);
        const site = await getSite(obs.siteId);
        if (!site || !canAccessSite(user, site)) return null;
        return {
          ...obs,
          siteCode: site.code,
          siteName: site.name,
          county: site.county,
        };
      }, ["environmental_observations", "sites"]),

    reportObservation: async (args: {
      siteId: string;
      category: EnvironmentalObservation["category"];
      verification: EnvironmentalObservation["verification"];
      description: string;
      observedAt: number;
      latitude?: number;
      longitude?: number;
      clientRef?: string;
    }) => {
      const user = await requireAuthed();
      // Offline dedupe (same contract as createDraft/reportIncident).
      if (args.clientRef) {
        const { data } = await supabase
          .from("environmental_observations")
          .select("id")
          .eq("client_ref", args.clientRef)
          .limit(1);
        if (data && data.length > 0) return data[0].id as string;
      }
      const site = await getSite(args.siteId);
      if (!site) throw new Error("NOT_FOUND");
      if (!canAccessSite(user, site)) throw new Error("FORBIDDEN");
      const id = await insertReturningId("environmental_observations", {
        site_id: args.siteId,
        category: args.category,
        verification: args.verification,
        description: args.description,
        observed_at: iso(args.observedAt),
        latitude: args.latitude ?? null,
        longitude: args.longitude ?? null,
        status: "open",
        client_ref: args.clientRef ?? null,
        reported_by_id: user.uid,
      });
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "observation.report",
        entityType: "environmental_observations",
        entityId: id,
        summary: `${args.category.replace("_", " ")} (${args.verification}) at ${site.code}`,
      });
      return id;
    },

    setObservationStatus: async (args: {
      observationId: string;
      status: "open" | "monitoring" | "resolved";
    }) => {
      const user = await requireStaffUser();
      const { error } = await supabase
        .from("environmental_observations")
        .update({ status: args.status })
        .eq("id", args.observationId);
      if (error) throw backendError(error);
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "observation.status",
        entityType: "environmental_observations",
        entityId: args.observationId,
        summary: `Observation status set to ${args.status}`,
      });
    },

    listCommunityReports: () =>
      live<CommunityReport[]>(async () => {
        // Staff-only data (RLS); non-staff get an empty queue, not a hang.
        const user = await requireAuthed(true);
        if (!isStaffRole(user.role)) return [];
        const rows = await allRows<AnyRow>("community_reports");
        return rows.map(mapReport).sort((a, b) => b.createdAt - a.createdAt);
      }, ["community_reports"]),

    /** Public: anyone may submit a concern. No authentication required. */
    submitCommunityReport: async (args: {
      category: CommunityReport["category"];
      description: string;
      county: string;
      district?: string;
      community?: string;
      latitude?: number;
      longitude?: number;
      contactPhone?: string;
      /** Opt-in (migration 0049): a verified public account may link the report to itself so it
       *  appears under "My reports". The server decides the owner from the session; no id is sent. */
      linkToAccount?: boolean;
    }) => {
      if (args.linkToAccount) {
        await requireAuthed();
        const { data, error } = await supabase.rpc("submit_my_community_report", {
          p_category: args.category,
          p_description: args.description,
          p_county: args.county,
          p_district: args.district ?? null,
          p_community: args.community ?? null,
          p_latitude: args.latitude ?? null,
          p_longitude: args.longitude ?? null,
          p_contact_phone: args.contactPhone ?? null,
        });
        if (error) throw backendError(error);
        notifyLocalWrite("community_reports");
        const payload = data as { id: string; trackingCode: string };
        return { id: payload.id, trackingCode: payload.trackingCode };
      }
      // Rate limiting, tracking mirror and audit are enforced server-side by
      // the security-definer RPC (30 reports/minute cap).
      const { data, error } = await supabase.rpc("submit_community_report", {
        // Ignored by the server (0023): it mints the code. Kept for signature parity.
        // Migration 0023+ ignores this and mints its own code; databases not yet
        // migrated still need a client-supplied one, so the release order of the
        // frontend and the migration does not matter.
        p_tracking_code: makeTrackingCode(),
        p_category: args.category,
        p_description: args.description,
        p_county: args.county,
        p_district: args.district ?? null,
        p_community: args.community ?? null,
        p_latitude: args.latitude ?? null,
        p_longitude: args.longitude ?? null,
        p_contact_phone: args.contactPhone ?? null,
      });
      if (error) throw backendError(error);
      const payload = data as { id: string; trackingCode: string };
      return { id: payload.id, trackingCode: payload.trackingCode };
    },

    /** Public (no account): an anonymous reporter rates how their report was handled. The tracking code is the
     *  credential; the server answers every failure the same way so a code reveals nothing. */
    rateReportByCode: async (args: { trackingCode: string; score: number; comment?: string }) => {
      const { error } = await supabase.rpc("rate_report_by_code", {
        p_code: args.trackingCode,
        p_score: args.score,
        p_comment: args.comment?.trim() ? args.comment.trim() : null,
      });
      if (error) throw backendError(error);
    },

    /** Public (no account): "Was this page helpful?" — adds to an anonymous daily counter; nothing personal is stored. */
    recordPageHelpful: async (args: { page: HelpfulPage; helpful: boolean }) => {
      const { error } = await supabase.rpc("record_page_helpful", { p_page: args.page, p_helpful: args.helpful });
      if (error) throw backendError(error);
    },

    /** Ministry reviewers (administrators and supervisors): ratings summary. Groups under 5 show a count only. */
    ratingsSummary: (args: { days: number }) =>
      live<RatingsSummary>(
        async () => {
          await requireReviewerUser(true);
          const { data, error } = await supabase.rpc("mg_ratings_summary", { p_days: args.days });
          if (error) throw backendError(error);
          return mapRatingsSummary(data);
        },
        ["service_ratings", "content_helpful_daily"],
      ),

    /** Public: track by code. Returns only coarse, non-sensitive fields. */
    trackCommunityReport: (args: { trackingCode: string }) =>
      live<{
        trackingCode: string;
        status: string;
        createdAt: number;
      } | null>(async () => {
        const code = args.trackingCode.trim().toUpperCase();
        // 0023: no direct table read — one rate-limited RPC lookup per code.
        const { data, error } = await supabase.rpc("track_community_report", {
          p_code: code,
        });
        if (error) {
          // Database not migrated to 0023 yet (function absent): fall back to the
          // pre-0023 direct lookup so tracking keeps working until it is applied.
          const missing =
            error.code === "PGRST202" || /could not find the function/i.test(error.message ?? "");
          if (!missing) throw backendError(error);
          const legacy = await supabase
            .from("report_tracking")
            .select("tracking_code,status,created_at")
            .eq("tracking_code", code)
            .maybeSingle();
          if (legacy.error) throw backendError(legacy.error);
          if (!legacy.data) return null;
          return {
            trackingCode: legacy.data.tracking_code as string,
            status: legacy.data.status as string,
            createdAt: toMs(legacy.data.created_at as string),
          };
        }
        if (!data) return null;
        const d = data as { trackingCode: string; status: string; createdAt: string };
        return {
          trackingCode: d.trackingCode,
          status: d.status,
          createdAt: toMs(d.createdAt),
        };
      }, ["report_tracking"]),

    triageCommunityReport: async (args: {
      reportId: string;
      decision: CommunityReport["status"];
      note?: string;
    }) => {
      await requireReviewerUser();
      const { error } = await supabase.rpc("triage_community_report", {
        p_report_id: args.reportId,
        p_decision: args.decision,
        p_note: args.note ?? null,
      });
      if (error) throw backendError(error);
      notifyLocalWrite("community_reports", "notifications", "audit_log");
    },

    /** Ministry reviewers (administrators and supervisors): the public feedback and inquiry queue. */
    feedbackQueue: () =>
      live<FeedbackQueueItem[]>(
        async () => {
          await requireReviewerUser(true);
          const { data, error } = await supabase.rpc("mg_feedback_queue", { p_status: null, p_limit: 100 });
          if (error) throw backendError(error);
          return ((data ?? []) as AnyRow[]).map((r) => ({
            id: r.id as string,
            submitterId: (r.submitter_id as string | null) ?? undefined,
            kind: r.kind as "feedback" | "inquiry",
            subject: r.subject as string,
            message: r.message as string,
            status: r.status as string,
            response: (r.response as string | null) ?? undefined,
            respondedAt: r.responded_at ? Date.parse(r.responded_at as string) : undefined,
            internalNote: (r.internal_note as string | null) ?? undefined,
            createdAt: Date.parse(r.created_at as string),
          }));
        },
        ["public_feedback"],
      ),

    respondFeedback: async (args: {
      id: string;
      status: "in_review" | "answered" | "closed";
      response?: string;
      internalNote?: string;
    }) => {
      await requireReviewerUser();
      const { error } = await supabase.rpc("mg_respond_feedback", {
        p_id: args.id,
        p_status: args.status,
        p_response: args.response ?? null,
        p_internal_note: args.internalNote ?? null,
      });
      if (error) throw backendError(error);
      notifyLocalWrite("public_feedback");
    },

    // ------------------------------------------------------- notifications
    // §1 MINIMAL IN-APP NOTIFICATIONS — derived, not stored.
    //
    // SCOPE DECISION: v1 notifications are COMPUTED at request time from
    // records the caller can already see. No notifications table, no
    // delivery infrastructure, no cost, no retention question. The v1 event
    // classes (the two the directive names):
    //   * corrective-action DEADLINES — open CAs in the caller's scope,
    //     flagged due-soon (≤3 days) or overdue, with per-record links;
    //   * community-report STATUS CHANGES — staff see triaged (under_review /
    //     verified / dismissed / referred) reports from the last 7 days;
    //     a reporter-visible variant is NOT possible without knowing who the
    //     anonymous reporter was (tracking-code lookup stays the public's
    //     channel by design).
    // Push / email / SMS are EXPLICITLY NOT implemented — they imply new
    // infrastructure and cost (provider accounts, PII handling, retention)
    // and are classified REQUIRES GOVERNMENT/OWNER CONFIRMATION in docs/01.

    listNotifications: () =>
      live<NotificationItem[]>(async () => {
        const user = await requireAuthed(true);
        if (!user.role) return [];
        // The registrar has no safety records to derive from; its inbox is
        // company-administration events only.
        const derived = user.role === ROLES.REGISTRAR ? [] : await deriveNotifications(user);
        const [stored, org] = await Promise.all([persistNotifications(derived, user), loadOrgNotifications()]);
        return [...stored, ...org].sort((a, b) => b.at - a.at);
      }, [
        "corrective_actions",
        "findings",
        "sites",
        "community_reports",
        "notifications",
      ]),

    /** Mark one notification read (own inbox only — RLS + guard). */
    markNotificationRead: async (notificationId: string) => {
      await requireAuthed();
      const { error } = await supabase
        .from("notifications")
        .update({ read_at: new Date().toISOString() })
        .eq("id", notificationId)
        .is("read_at", null);
      if (error) throw backendError(error);
      notifyLocalWrite("notifications");
    },
    markAllNotificationsRead: async () => {
      await requireAuthed();
      const { error } = await supabase
        .from("notifications")
        .update({ read_at: new Date().toISOString() })
        .is("read_at", null)
        .is("dismissed_at", null);
      if (error) throw backendError(error);
      notifyLocalWrite("notifications");
    },
    /** Dismiss one notification: it stays dismissed across reloads/devices. */
    dismissNotification: async (notificationId: string) => {
      await requireAuthed();
      const { error } = await supabase
        .from("notifications")
        .update({ dismissed_at: new Date().toISOString() })
        .eq("id", notificationId)
        .is("dismissed_at", null);
      if (error) throw backendError(error);
      notifyLocalWrite("notifications");
    },
    dismissAllNotifications: async () => {
      await requireAuthed();
      const { error } = await supabase
        .from("notifications")
        .update({ dismissed_at: new Date().toISOString() })
        .is("dismissed_at", null);
      if (error) throw backendError(error);
      notifyLocalWrite("notifications");
    },
  },

  // ----------------------------------------------------------------- stats
  stats: {
    // ------------------------------------------------ Phase 1: site status board
    // Feed for the National Mining Intelligence Dashboard's site-status board
    // (src/lib/site-status.ts holds the documented rules). AUTHORIZATION IS
    // ROW LEVEL SECURITY: every table is read through the caller's own
    // Postgres session, so a company user receives only their company's
    // sites and a scoped regulator only their scope — nothing is widened or
    // re-derived here. DATA MINIMIZATION: only the columns the status rules
    // need are selected — never descriptions, notes, answers, evidence,
    // reporter or inspector identities, or community-report contact data.
    siteStatusFeed: () =>
      live<SiteStatusInputs>(
        async () => {
          const user = await requireAuthed(true);
          const loadedAt = Date.now();
          // Unassigned accounts: an honest empty snapshot, no denied queries.
          if (!user.role)
            return {
              sites: [],
              inspections: [],
              findings: [],
              actions: [],
              incidents: [],
              loadedAt,
            };
          const cols = (table: string, columns: string) =>
            pagedRows<AnyRow>((from, to) =>
              supabase
                .from(table)
                .select(columns)
                .order("id", { ascending: true })
                .range(from, to),
            );
          const [sites, inspections, findings, actions, incidents] =
            await Promise.all([
              cols(
                "sites",
                "id,code,name,operator_name,organization_id,county,district,status,latitude,longitude",
              ),
              cols(
                "inspections",
                "id,site_id,status,submitted_at,reviewed_at,created_at",
              ),
              cols("findings", "id,site_id,severity,status"),
              cols("corrective_actions", "id,site_id,status,due_at"),
              cols(
                "incidents",
                "id,site_id,severity,status,occurred_at,fatalities,created_at",
              ),
            ]);
          return {
            loadedAt,
            sites: sites.map((r) => ({
              id: r.id as string,
              code: r.code,
              name: r.name,
              operatorName: r.operator_name,
              organizationId: r.organization_id ?? undefined,
              county: r.county,
              district: r.district ?? undefined,
              registryStatus: r.status,
              latitude: r.latitude ?? undefined,
              longitude: r.longitude ?? undefined,
            })),
            inspections: inspections.map((r) => ({
              siteId: r.site_id,
              status: r.status,
              submittedAt: toMsOrNull(r.submitted_at) ?? undefined,
              reviewedAt: toMsOrNull(r.reviewed_at) ?? undefined,
              createdAt: toMs(r.created_at),
            })),
            findings: findings.map((r) => ({
              siteId: r.site_id,
              severity: r.severity,
              status: r.status,
            })),
            actions: actions.map((r) => ({
              siteId: r.site_id,
              status: r.status,
              dueAt: toMs(r.due_at),
            })),
            incidents: incidents.map((r) => ({
              siteId: r.site_id,
              severity: r.severity,
              status: r.status,
              occurredAt: toMs(r.occurred_at),
              fatalities: r.fatalities ?? undefined,
              createdAt: toMs(r.created_at),
            })),
          };
        },
        [
          "sites",
          "inspections",
          "findings",
          "corrective_actions",
          "incidents",
        ],
        { authBound: true, timeoutMs: 60_000 },
      ),

    // ------------------------------------------------ Session 9: trends + report
    // Time-series and per-county trends and the summary report are computed
    // IN SQL (migration 0021, SECURITY INVOKER): every figure is limited to
    // rows the caller's RLS already shows. There is no client fallback — a
    // client-side recount would be a second, divergent implementation of
    // figures that end up in a printed report; a lineage without 0021 shows
    // an honest error instead.
    trendSeries: (args: {
      metric: TrendMetric;
      bucket: TrendBucket;
      from?: string;
      to?: string;
    }) =>
      live<TrendSeries | null>(async () => {
        const user = await requireAuthed(true);
        if (!user.role) return null;
        const { data, error } = await supabase.rpc("mg_trend_series", {
          p_metric: args.metric,
          p_bucket: args.bucket,
          p_from: args.from ?? null,
          p_to: args.to ?? null,
        });
        if (error) throw backendError(error);
        return mapTrendSeries(data);
      }, [
        "incidents",
        "inspections",
        "findings",
        "environmental_observations",
        "community_reports",
      ]),

    trendGeo: (args: { metric: TrendMetric; from?: string; to?: string }) =>
      live<TrendGeo | null>(async () => {
        const user = await requireAuthed(true);
        if (!user.role) return null;
        const { data, error } = await supabase.rpc("mg_trend_geo", {
          p_metric: args.metric,
          p_from: args.from ?? null,
          p_to: args.to ?? null,
        });
        if (error) throw backendError(error);
        return mapTrendGeo(data);
      }, [
        "incidents",
        "inspections",
        "findings",
        "environmental_observations",
        "community_reports",
        "sites",
      ]),

    summaryReport: (args: { from?: string; to?: string }) =>
      live<SummaryReport | null>(async () => {
        const user = await requireAuthed(true);
        if (!user.role) return null;
        const { data, error } = await supabase.rpc("mg_summary_report", {
          p_from: args.from ?? null,
          p_to: args.to ?? null,
        });
        if (error) throw backendError(error);
        return mapSummaryReport(data);
      }, [
        "incidents",
        "inspections",
        "findings",
        "corrective_actions",
        "environmental_observations",
        "community_reports",
        "sites",
      ]),

    commandCenter: () =>
      live<CommandCenterStats>(async () => {
        const user = await requireAuthed(true);
        // Unassigned accounts: zeroed figures, no denied queries.
        if (!user.role) {
          return {
            scope: user.scope ?? "national",
            sites: 0,
            activeSites: 0,
            inspectionsTotal: 0,
            inspectionsUnderReview: 0,
            findingsTotal: 0,
            findingsCriticalOpen: 0,
            correctiveActionsOpen: 0,
            correctiveActionsOverdue: 0,
            incidentsTotal: 0,
            fatalities: 0,
            envAlerts: 0,
            envByCategory: {},
            communityReports: 0,
            communityReportsPending: 0,
            inspectionCoveragePct: 0,
            countyCounts: {},
            incidentTypes: {},
          };
        }
        // SEC-4 — AGGREGATE IN THE DATABASE. Hosted PostgREST caps unranged
        // responses at db-max-rows (default 1,000 rows): the old path shipped
        // every row of seven tables to the browser and summed them there, so
        // past the cap every figure on this screen was silently wrong. The RPC
        // is SECURITY INVOKER — it aggregates exactly the RLS-visible rows this
        // caller would page through — and returns ONE row: correct at any
        // table size, O(1) rows on the wire.
        const { data, error } = await supabase.rpc("mg_command_center_stats");
        if (!error && data && typeof data === "object") {
          return mapCommandCenterStats(data, user.scope);
        }
        // Fallback (lineage without migration 0012 yet): the original
        // client-side aggregation below — every input is paged to completion
        // (allRows → pagedRows), so its figures are exact at any size too;
        // only the wire cost differs. Loud about why, never truncated.
        console.warn(
          "[backend] mg_command_center_stats unavailable — client-side aggregation fallback:",
          error ? (error.message ?? String(error)) : "empty payload",
        );
        const staff = isStaffRole(user.role);
        const [
          sitesRaw,
          inspRaw,
          findingsRaw,
          casRaw,
          incRaw,
          envRaw,
          reportsRaw,
        ] = await Promise.all([
          allRows<AnyRow>("sites"),
          allRows<AnyRow>("inspections"),
          allRows<AnyRow>("findings"),
          allRows<AnyRow>("corrective_actions"),
          allRows<AnyRow>("incidents"),
          allRows<AnyRow>("environmental_observations"),
          staff
            ? allRows<AnyRow>("community_reports")
            : Promise.resolve([] as AnyRow[]),
        ]);
        const sites = sitesRaw
          .map(mapSite)
          .filter((s) => canAccessSite(user, s));
        const inspections = inspRaw.map(mapInspection);
        const findings = findingsRaw.map(mapFinding);
        const cas = casRaw.map(mapCA);
        const incidents = incRaw.map(mapIncident);
        const env = envRaw.map(mapObservation);
        const reports = reportsRaw.map(mapReport);
        const now = Date.now();

        const visibleIds = new Set(sites.map((s) => s._id));
        const visInspections = inspections.filter((i) =>
          visibleIds.has(i.siteId),
        );
        const visFindings = findings.filter((f) => visibleIds.has(f.siteId));
        const visCas = cas.filter((c) => visibleIds.has(c.siteId));
        const visIncidents = incidents.filter((i) => visibleIds.has(i.siteId));
        const visEnv = env.filter((o) => visibleIds.has(o.siteId));

        const openCa = visCas.filter(
          (c) => c.status !== "closed" && c.status !== "verified",
        );
        const overdueCa = openCa.filter((c) => c.status !== "submitted" && c.dueAt < now);
        const fatalities = visIncidents.reduce((a, i) => a + deathsOf(i), 0);
        const envAlerts = visEnv.filter(
          (o) =>
            o.status !== "resolved" &&
            (o.verification === "measured" || o.verification === "verified"),
        );
        const approved = new Set(
          visInspections
            .filter((i) => i.status === "approved")
            .map((i) => i.siteId),
        );
        const coverage =
          sites.length === 0
            ? 0
            : Math.round((approved.size / sites.length) * 100);
        const countyCounts: Record<string, number> = {};
        for (const s of sites)
          countyCounts[s.county] = (countyCounts[s.county] ?? 0) + 1;
        const countBy = (arr: { [k: string]: unknown }[], key: string) => {
          const m: Record<string, number> = {};
          for (const item of arr) {
            const k = String(item[key]);
            m[k] = (m[k] ?? 0) + 1;
          }
          return m;
        };

        return {
          scope: user.scope ?? "national",
          sites: sites.length,
          activeSites: sites.filter((s) => s.status === "active").length,
          inspectionsTotal: visInspections.length,
          inspectionsUnderReview: visInspections.filter(
            (i) => i.status === "under_review",
          ).length,
          findingsTotal: visFindings.length,
          findingsCriticalOpen: visFindings.filter(
            (f) =>
              f.severity === "critical" &&
              (f.status === "open" || f.status === "acknowledged"),
          ).length,
          correctiveActionsOpen: openCa.length,
          correctiveActionsOverdue: overdueCa.length,
          correctiveActionsAwaitingReview: openCa.filter((c) => c.status === "submitted").length,
          incidentsTotal: visIncidents.length,
          fatalities,
          findingsOpen: visFindings.filter(
            (f) => f.status === "open" || f.status === "acknowledged",
          ).length,
          envAlerts: envAlerts.length,
          envAlertsByCategory: countBy(
            envAlerts as unknown as { [k: string]: unknown }[],
            "category",
          ),
          communityByStatus: countBy(reports as unknown as { [k: string]: unknown }[], "status"),
          communityByCategory: countBy(reports as unknown as { [k: string]: unknown }[], "category"),
          envByCategory: countBy(
            visEnv as unknown as { [k: string]: unknown }[],
            "category",
          ),
          communityReports: reports.length,
          communityReportsPending: reports.filter(
            (r) => r.status === "submitted",
          ).length,
          inspectionCoveragePct: coverage,
          countyCounts,
          incidentTypes: countBy(
            visIncidents as unknown as { [k: string]: unknown }[],
            "type",
          ),
        };
      }, [
        "sites",
        "inspections",
        "findings",
        "corrective_actions",
        "incidents",
        "environmental_observations",
        "community_reports",
      ]),

    /** Audit entries per UTC day and the most frequent actions, counted over the whole window. */
    auditActivity: () =>
      live<AuditActivity | null>(async () => {
        const user = await requireAuthed();
        if (!isStaffRole(user.role)) return null;
        const { data, error } = await supabase.rpc("mg_audit_activity", { p_days: 14 });
        if (!error) return parseAuditActivity(data);
        // Database without migration 0110 yet: read every entry of the window, in pages.
        console.warn("[backend] mg_audit_activity unavailable — paged fallback:", error.message ?? String(error));
        const since = Math.floor(Date.now() / 86_400_000) * 86_400_000 - 13 * 86_400_000;
        const rows = await pagedRows<{ created_at: string; action: string }>((from, to) =>
          supabase
            .from("audit_log")
            .select("created_at,action")
            .gte("created_at", new Date(since).toISOString())
            .order("id", { ascending: true })
            .range(from, to),
        );
        return auditActivityFrom(rows.map((r) => ({ createdAt: Date.parse(r.created_at), action: r.action })), Date.now());
      }, ["audit_log"]),

    recentAuditLog: () =>
      live<AuditEntry[]>(async () => {
        // Staff-only data (RLS); non-staff get an empty list, not a hang.
        const user = await requireAuthed();
        if (!isStaffRole(user.role)) return [];
        const { data, error } = await supabase
          .from("audit_log")
          .select("*")
          .order("created_at", { ascending: false })
          .limit(200);
        if (error) throw backendError(error);
        return (data ?? []).map(mapAudit);
      }, ["audit_log"]),

    listUsers: () =>
      live<UserProfile[]>(async () => {
        await requireAdminUser(true);
        const rows = await allRows<AnyRow>("profiles");
        return rows.map(mapProfile);
      }, ["profiles"]),

    setUserRole: async (args: {
      userId: string;
      role: Role;
      scope?: Scope;
      county?: string;
      operatorName?: string;
    }) => {
      const user = await requireAdminUser();
      const target = await getProfile(args.userId);
      if (!target) throw new Error("NOT_FOUND");
      const { error } = await supabase
        .from("profiles")
        .update({
          role: args.role,
          scope: args.scope ?? target.scope ?? null,
          county: args.county ?? target.county ?? null,
          // A role-less target's operator_name is an unreviewed claim (legacy
          // self-service form, pre-0024): never inherit it. Only an explicit
          // administrator choice, or an already-assigned binding, carries over.
          operator_name:
            args.operatorName ?? (target.role ? (target.operatorName ?? null) : null),
          profile_complete: true,
        })
        .eq("id", args.userId);
      if (error) throw backendError(error);
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "user.role.set",
        entityType: "users",
        entityId: args.userId,
        summary: `Role ${args.role} assigned to ${target.email ?? args.userId}`,
      });
      bumpProfileVersion();
    },

    provisionByEmail: async (args: {
      email: string;
      role: Role;
      scope: Scope;
      county?: string;
      operatorName?: string;
      /** For the "site" scope: the sites this Ministry account may see (0101). */
      siteIds?: string[];
    }) => {
      const user = await requireAdminUser();
      const email = args.email.trim().toLowerCase();
      const governmentRole = args.role !== "operator";
      let error: { message: string; code?: string } | null = null;
      if (governmentRole) {
        // One transaction: role, scope and (for "site") the chosen sites; validated by the database (0101).
        ({ error } = await supabase.rpc("mg_provision_ministry_user", {
          p_email: email,
          p_role: args.role,
          p_scope: args.scope,
          p_county: args.county ?? null,
          p_site_ids: args.scope === "site" ? (args.siteIds ?? []) : null,
        }));
        // Before 0101 reaches the database the function does not exist: national and county still work through the old one.
        const missing = !!error && (error.code === "PGRST202" || /could not find the function|schema cache/i.test(error.message));
        if (missing && args.scope !== "site") error = null;
        else if (missing) error = { message: "Site-scope assignment is not available yet on this server." };
        if (missing && !error) {
          ({ error } = await supabase.rpc("provision_user_by_email", {
            p_email: email, p_role: args.role, p_scope: args.scope, p_county: args.county ?? null, p_operator_name: null,
          }));
        }
      } else {
        ({ error } = await supabase.rpc("provision_user_by_email", {
          p_email: email,
          p_role: args.role,
          p_scope: args.scope,
          p_county: args.county ?? null,
          p_operator_name: args.operatorName ?? null,
        }));
      }
      if (error) throw backendError(error);
      bumpProfileVersion();
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "user.role.set",
        entityType: "users",
        summary: `Role ${args.role} (${args.scope}) assigned to ${args.email}`,
      });
    },

    completeProfile: async (args: {
      jobTitle: string;
      organization: string;
    }) => {
      await requireAuthed();
      // Only for accounts an administrator has already given a platform role
      // (migration 0047). Scope, county and company are never sent: the server ignores
      // them and an administrator assigns them.
      const { error } = await supabase.rpc("complete_staff_profile", {
        p_job_title: args.jobTitle,
        p_organization: args.organization,
      });
      if (error) throw backendError(error);
      bumpProfileVersion();
    },
  },

  // --------------------------------------------------------------- exports
  // §9 REPORTING EXPORTS — STREAMING (SEC-4 v2). The row source moved into
  // the database: pages of site-joined rows come from the SECURITY INVOKER
  // keyset RPCs (migration 0014) — the same RLS scope as the feeds — and are
  // serialized incrementally by export-csv (csvChunks/streamCsvFile). Each
  // page is released as it is consumed, so an export's memory tracks one
  // page, not the table, and no export path can exceed the caller's
  // authorization: the row source IS the caller's row visibility (invoker +
  // RLS; no definer, no service role anywhere).
  exports: {
    streamIncidents: (): AsyncGenerator<IncidentPageRow[]> =>
      keysetPages((before) => api.records.incidentsPage({ before })),
    streamInspections: (): AsyncGenerator<InspectionListRow[]> =>
      keysetPages((before) => api.inspections.inspectionsPage({ before })),
    streamCompliance: (): AsyncGenerator<CompliancePageRow[]> =>
      keysetPages((before) => api.inspections.compliancePage({ before })),
  },

  // -------------------------------------------------------------- evidence
  evidence: {
    /**
     * Upload bytes to Storage, then record the evidence row.
     *
     * STORAGE CONTRACT: object path MUST be {uid}/{evidenceRowId}__{fileName}
     * inside the private `evidence` bucket — the storage insert policy checks
     * the first folder against the caller's uid, and the read policy joins the
     * metadata row by storage_path to re-derive role + tenant per read.
     * siteId is MANDATORY.
     */
    upload: async (args: {
      file: Blob;
      fileName: string;
      mimeType: string;
      parentType: Evidence["parentType"];
      parentId: string;
      /** Mandatory except for community_report attachments (migration 0013:
       *  a public report is not bound to any site). */
      siteId?: string;
      caption?: string;
      capturedAt?: number;
      /** Client-computed digest; re-hashed here and refused on mismatch. */
      sha256?: string;
      /** Optional byte-progress callback (§10). When provided AND the
       *  environment has XMLHttpRequest (browser), bytes go up through the
       *  progress-emitting wire path; otherwise the supabase-js path is
       *  used (tests, exotic environments — same object, same policies). */
      onProgress?: (p: { loaded: number; total: number }) => void;
    }) => {
      const user = await requireAuthed();
      if (!user.role) throw new Error("FORBIDDEN");
      if (args.parentType !== "community_report") {
        // Every site-bound parent requires a visible site (EVD-1 kept the
        // site-less path exclusive to community triage).
        if (!args.siteId) throw new Error("EVIDENCE_REQUIRES_SITE");
      } else if (!isStaffRole(user.role)) {
        // Site-less community-report attachments are staff-only — mirrors
        // the 0013 RLS / storage / RPC branches.
        throw new Error("FORBIDDEN");
      }
      if (args.file.size > 25 * 1024 * 1024) throw new Error("FILE_TOO_LARGE");
      const site = args.siteId ? await getSite(args.siteId) : null;
      if (args.siteId && (!site || !canAccessSite(user, site)))
        throw new Error("FORBIDDEN");
      // An inspection is a record: later additions are governed by status and
      // role (migration 0091 enforces the same in the database). Refused before
      // any bytes are stored, so no orphaned object is left behind.
      if (args.parentType === "inspection") {
        const { data: parent, error: pErr } = await supabase
          .from("inspections")
          .select("status,inspector_id,submitted_at,reviewed_at")
          .eq("id", args.parentId)
          .maybeSingle();
        if (pErr) throw backendError(pErr);
        if (parent) {
          const verdict = mayAttachToInspection(
            { uid: user.uid, role: user.role },
            {
              status: parent.status as string,
              inspectorId: parent.inspector_id as string,
              submittedAt: toMsOrNull(parent.submitted_at),
              reviewedAt: toMsOrNull(parent.reviewed_at),
            },
            args.capturedAt,
          );
          if (!verdict.allowed) throw new Error("EVIDENCE_LOCKED");
        }
      }
      // EVD-1: hash the bytes independently; a client-declared digest that
      // does not match the bytes about to be stored is refused — the row's
      // sha256 always describes the bytes actually uploaded.
      const computed = await sha256Hex(args.file);
      if (args.sha256 && computed && args.sha256 !== computed)
        throw new Error("EVIDENCE_HASH_MISMATCH");
      const storedSha = computed ?? args.sha256 ?? null;
      const kind = evidenceKindByMime(args.mimeType);
      // 1. Generate the row id FIRST (no write yet) so the object name can
      //    embed it — {rowId}__{fileName} is the join key the read policy
      //    parses to re-check scope on every read.
      const c = globalThis.crypto as Crypto | undefined;
      const rowId =
        c && typeof c.randomUUID === "function"
          ? c.randomUUID()
          : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
      const safeFileName = sanitizeEvidenceFileName(args.fileName);
      const storagePath = `${user.uid}/${rowId}__${safeFileName}`;
      // 2. Upload bytes (uid first-folder contract + 25MB bucket cap
      //    re-checked server-side by the bucket setting and storage policy).
      if (args.onProgress && typeof XMLHttpRequest !== "undefined") {
        try {
          await uploadWithProgress(
            "evidence",
            storagePath,
            args.file,
            args.mimeType,
            args.onProgress,
          );
        } catch (e) {
          throw backendError(e);
        }
      } else {
        const { error: upErr } = await supabase.storage
          .from("evidence")
          .upload(storagePath, args.file, { contentType: args.mimeType });
        if (upErr) throw backendError(upErr);
      }
      // 3. Create the metadata row — reads only work once this exists, so a
      //    failed write leaves no readable reference to the bytes.
      const row = {
        id: rowId,
        storage_path: storagePath,
        parent_type: args.parentType,
        parent_id: args.parentId,
        site_id: args.siteId || null,
        kind,
        file_name: safeFileName,
        mime_type: args.mimeType,
        size_bytes: args.file.size,
        caption: args.caption ?? null,
        captured_at: args.capturedAt == null ? null : iso(args.capturedAt),
        uploaded_by_id: user.uid,
        sha256: storedSha,
      };
      let { error: dbErr } = await supabase.from("evidence").insert(row);
      if (
        dbErr &&
        String((dbErr as { message?: string }).message ?? "").includes("sha256")
      ) {
        // Pre-0013 lineage (live until migration 0013 is applied): the
        // column does not exist yet. Record the row WITHOUT the digest
        // rather than failing every upload on that lineage; the digest is
        // recomputed whenever verification needs it.
        console.warn(
          "evidence.upload: evidence.sha256 missing (0013 not applied) — storing row without digest",
        );
        const { sha256: _omit, ...legacyRow } = row;
        ({ error: dbErr } = await supabase.from("evidence").insert(legacyRow));
      }
      if (dbErr) throw backendError(dbErr);
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "evidence.upload",
        entityType: "evidence",
        entityId: rowId,
        summary: `${kind} evidence attached to ${args.parentType} at ${site ? `site ${site.code}` : "no site (community triage)"}`,
      });
      return rowId;
    },

    listForParent: (args: {
      parentType: Evidence["parentType"];
      parentId: string;
      refresh?: number;
    }) =>
      live<Evidence[]>(async () => {
        const user = await requireAuthed();
        if (!user.role) return [];
        // The security-definer RPC applies the rules-equivalent scope check
        // (mg_can_access_site) — the client never queries raw evidence rows.
        const { data, error } = await supabase.rpc("evidence_for_parent", {
          p_parent_type: args.parentType,
          p_parent_id: args.parentId,
        });
        if (error) throw backendError(error);
        return (data ?? []).map(mapEvidence);
      }, ["evidence"]),

    /**
     * Signed-read proxy: mints a short-lived signed URL for an evidence row.
     *
     * Gap #2 (evidence URL revocation): the URL is minted ONLY after the
     * `evidence_url` RPC re-derives the caller's CURRENT site access (the
     * same mg_can_access_site predicate as the storage read policy) and logs
     * the mint to the definer-only evidence_url_audit table. The TTL drops
     * from 3600s to 120s - a leaked link is a two-minute exposure, not an
     * hour, and revoking a user's access kills their NEXT mint immediately
     * (revocation-at-mint; in-flight URLs <=120s are the documented residual).
     * The RPC clamps TTL server-side (30-300s) regardless of what we send.
     */
    /** Withdraw a wrong file from an inspection: it stays in the record with who,
     *  when and why, and is hidden by default. Never a delete (migration 0096). */
    withdraw: async (args: { evidenceId: string; reason: string }) => {
      const user = await requireAuthed();
      const reason = args.reason.trim();
      if (reason.length < 3) throw new Error("REASON_REQUIRED");
      const { error } = await supabase.rpc("mg_withdraw_evidence", {
        p_evidence: args.evidenceId,
        p_reason: reason,
      });
      if (error) throw backendError(error);
      await logAudit({
        actorId: user.uid,
        actorLabel: await actorLabel(user),
        action: "evidence.withdraw",
        entityType: "evidence",
        entityId: args.evidenceId,
        summary: `Withdrew an inspection file — ${reason}`,
      });
      notifyLocalWrite("evidence");
    },

    getUrl: async (evidenceId: string): Promise<string | null> => {
      // The server RPC enforces sign-in, role and site scope itself, so the
      // CACHED profile is enough here — the uncached read this used to make
      // added a full extra round trip to every file shown.
      await requireAuthed(true);
      const TTL_SECONDS = 120;
      // Each step is named in its error so the screen can say WHICH one failed
      // (a bare "couldn't load" cannot be diagnosed by anyone).
      const { data: path, error } = await withReadTimeout(
        Promise.resolve(
          supabase.rpc("evidence_url", {
            p_evidence_id: evidenceId,
            p_ttl_seconds: TTL_SECONDS,
          }),
        ),
        15_000,
      ).catch((e: unknown) => {
        throw new Error(`ACCESS CHECK: ${describeError(e)}`);
      });
      if (error)
        throw new Error(`ACCESS CHECK: ${describeError(backendError(error))}`);
      if (!path) throw new Error("NOT_FOUND");
      const { data: signed, error: sErr } = await withReadTimeout(
        supabase.storage
          .from("evidence")
          .createSignedUrl(path as string, TTL_SECONDS),
        15_000,
      ).catch((e: unknown) => {
        throw new Error(`STORAGE: ${describeError(e)}`);
      });
      if (sErr || !signed) {
        throw new Error(
          `STORAGE: ${describeError(sErr ?? "no link returned")}`,
        );
      }
      return signed.signedUrl;
    },

    storageFootprint: () =>
      live<{ count: number; totalBytes: number }>(async () => {
        await requireAdminUser();
        // SEC-4: paged read — the old unranged select stopped at the server's
        // row cap, so past 1,000 objects this figure was silently wrong.
        const rows = await pagedRows<{ size_bytes: unknown }>((from, to) =>
          supabase
            .from("evidence")
            .select("size_bytes")
            .order("id", { ascending: true })
            .range(from, to),
        );
        return {
          count: rows.length,
          totalBytes: rows.reduce((a, e) => a + Number(e.size_bytes ?? 0), 0),
        };
      }, ["evidence"]),
  },

  // ------------------------------------------------- reporter evidence (0077)
  // Files the PERSON WHO MADE a community report sent with it. Unverified claims, kept apart from staff verification
  // evidence (api.evidence, parentType "community_report"). Staff only: RLS + a storage policy + the open RPC all re-check.
  reporterEvidence: {
    listForReport: (args: { reportId: string; refresh?: number }) =>
      live<ReporterFile[]>(async () => {
        const user = await requireAuthed();
        if (!user.role || !isStaffRole(user.role)) return [];
        const { data, error } = await supabase
          .from("report_attachments")
          .select("id, kind, file_label, mime_type, size_bytes, metadata_stripped, scan_status, scan_engine, created_at")
          .eq("report_id", args.reportId)
          .order("created_at", { ascending: true });
        // Until migration 0077 is applied to this project the table does not exist: show "no files" instead of an
        // error, so the triage screen behaves exactly as before.
        if (error && ["42P01", "PGRST205"].includes(String((error as { code?: string }).code))) return [];
        if (error) throw backendError(error);
        return (data ?? []).map((r: AnyRow) => ({
          _id: String(r.id),
          kind: r.kind as ReporterFile["kind"],
          label: String(r.file_label),
          mimeType: String(r.mime_type),
          sizeBytes: Number(r.size_bytes),
          metadataRemoved: r.metadata_stripped === true,
          scanStatus: r.scan_status as ReporterFile["scanStatus"],
          scanEngine: String(r.scan_engine ?? "none"),
          createdAt: Date.parse(String(r.created_at)),
        }));
      }, ["report_attachments"]),

    /** Short-lived link (30-300 s, 120 s asked for). Every link made is logged server-side as an open.
     *  mode "view" (default for images / opening in a tab) serves the file as stored; "download" forces a download. */
    getUrl: async (attachmentId: string, fileLabel: string, mode: "view" | "download" = "download"): Promise<string | null> => {
      await requireAuthed(true);
      const TTL_SECONDS = 120;
      const { data: path, error } = await supabase.rpc("mg_report_attachment_url", {
        p_attachment_id: attachmentId,
        p_ttl_seconds: TTL_SECONDS,
      });
      if (error) throw new Error(`ACCESS CHECK: ${describeError(backendError(error))}`);
      if (!path) throw new Error("NOT_FOUND");
      const { data: signed, error: sErr } = await supabase.storage
        .from("report-uploads")
        .createSignedUrl(path as string, TTL_SECONDS, mode === "download" ? { download: fileLabel } : undefined);
      if (sErr || !signed) throw new Error(`STORAGE: ${describeError(sErr ?? "no link returned")}`);
      return signed.signedUrl;
    },
  },

  // ------------------------------------------------------------------ seed
  seed: {
    checkSeeded: () =>
      live<{ seeded: boolean }>(async () => {
        const { data, error } = await supabase
          .from("sites")
          .select("id")
          .limit(1);
        if (error) throw backendError(error);
        return { seeded: (data ?? []).length > 0 };
      }, ["sites"]),

    /** Demo seeding writes sites/templates/inspections — admin-only under
     *  RLS, so the data layer checks admin to fail fast. */
    seedIfEmpty: async () => {
      await requireAdminUser();
      // Existence probe only — limit(1) keeps this a bounded read (SEC-4).
      const { data, error } = await supabase
        .from("sites")
        .select("id")
        .limit(1);
      if (error) throw backendError(error);
      if ((data ?? []).length > 0) {
        return { seeded: false, reason: "not_empty" as const };
      }
      await runSeed();
      refreshMapFeatures();
      notifyLocalWrite("sites");
      return { seeded: true as const };
    },
  },

  // -------------------------------------------------------------------- gis
  // Admin authoring path for boundaries + position verification (GIS-1 /
  // GIS-3). Client validation mirrors the database CHECK
  // (validateGeoJsonPolygon == public.mg_valid_geojson_polygon, pinned by
  // tests/gis.test.ts); the geo.write permission, RLS and the audit trigger
  // are the real boundary.
  gis: {
    /** Create or replace the single outline of a site. */
    saveSiteBoundary: async (args: {
      siteId: string;
      geometryGeoJson: string;
      source: string;
      accuracyM?: number;
      geoVerified?: boolean;
    }): Promise<SiteBoundary> => {
      const user = await requireAdminUser();
      assertBoundaryInput(args);
      if (!(await getSite(args.siteId))) throw new Error("NOT_FOUND");
      const row = {
        site_id: args.siteId,
        geometry_geojson: JSON.parse(args.geometryGeoJson),
        source: args.source.trim(),
        accuracy_m: args.accuracyM ?? null,
        geo_verified: args.geoVerified === true,
      };
      const existing = await supabase
        .from("site_boundaries")
        .select("id")
        .eq("site_id", args.siteId)
        .maybeSingle();
      if (existing.error) throw backendError(existing.error);
      const id = existing.data
        ? (existing.data as { id: string }).id
        : globalThis.crypto.randomUUID();
      const write = existing.data
        ? await supabase.from("site_boundaries").update(row).eq("id", id)
        : await supabase
            .from("site_boundaries")
            .insert({ ...row, id, created_by: user.uid });
      if (write.error) throw backendError(write.error);
      notifyLocalWrite("site_boundaries");
      // Re-read (RLS-scoped) instead of trusting a write's RETURNING shape.
      const back = await supabase
        .from("site_boundaries")
        .select("*")
        .eq("id", id)
        .single();
      if (back.error) throw backendError(back.error);
      return siteBoundaryFromRow(back.data as AnyRow);
    },

    /** Create an administrative-area outline (county, district, …), or — with
     *  `id` — replace the geometry/provenance of an existing one in place.
     *  (Boundaries are never deleted: correcting a wrong upload is an audited
     *  update, see migration 0016.) */
    saveAdminBoundary: async (args: {
      id?: string;
      name: string;
      level: AdminBoundary["level"];
      adminAreaId?: string;
      parentId?: string;
      geometryGeoJson: string;
      source: string;
      accuracyM?: number;
      geoVerified?: boolean;
    }): Promise<AdminBoundary> => {
      const user = await requireAdminUser();
      assertBoundaryInput(args);
      if (!args.name.trim()) throw new Error("INVALID_NAME");
      const row = {
        name: args.name.trim(),
        level: args.level,
        admin_area_id: args.adminAreaId ?? null,
        parent_id: args.parentId ?? null,
        geometry_geojson: JSON.parse(args.geometryGeoJson),
        source: args.source.trim(),
        accuracy_m: args.accuracyM ?? null,
        geo_verified: args.geoVerified === true,
      };
      const id = args.id ?? globalThis.crypto.randomUUID();
      const write = args.id
        ? await supabase.from("admin_boundaries").update(row).eq("id", id)
        : await supabase
            .from("admin_boundaries")
            .insert({ ...row, id, created_by: user.uid });
      if (write.error) throw backendError(write.error);
      notifyLocalWrite("admin_boundaries");
      const back = await supabase
        .from("admin_boundaries")
        .select("*")
        .eq("id", id)
        .maybeSingle();
      if (back.error) throw backendError(back.error);
      if (!back.data) throw new Error("NOT_FOUND");
      return adminBoundaryFromRow(back.data as AnyRow);
    },

    /** Record (or withdraw) verification of a site's point position. A
     *  source is mandatory to verify; the DB guard + CHECK enforce it again. */
    setSiteGeoVerification: async (args: {
      siteId: string;
      geoVerified: boolean;
      source: string;
      accuracyM?: number;
    }): Promise<Site> => {
      await requireAdminUser();
      if (args.geoVerified && !args.source?.trim())
        throw new Error("INVALID_SOURCE");
      if (args.accuracyM !== undefined && !(args.accuracyM >= 0))
        throw new Error("INVALID_ACCURACY");
      const current = await getSite(args.siteId);
      if (!current) throw new Error("NOT_FOUND");
      const write = await supabase
        .from("sites")
        .update({
          geo_verified: args.geoVerified,
          geo_source: args.source?.trim() || current.geoSource || null,
          geo_accuracy_m: args.accuracyM ?? null,
        })
        .eq("id", args.siteId);
      if (write.error) throw backendError(write.error);
      notifyLocalWrite("sites");
      const back = await getSite(args.siteId);
      if (!back) throw new Error("NOT_FOUND");
      return back;
    },
  },

  // mapFeatures — the NationalMap's GIS feed (docs/06). EVERY layer is read
  // through the caller's own Postgres session, so scoping is Row Level
  // Security (sites/incidents/inspections/observations via
  // mg_can_access_site, community reports via the staff scope matrix, site
  // boundaries via the site matrix) — nothing is re-derived or widened here.
  // Boundaries render ONLY from authored, CHECK-validated rows; the map
  // degrades to point records otherwise (no fabricated boundary data).
  mapFeatures: () =>
    live<MapFeedPayload>(
      loadMapFeatures,
      [
        "sites",
        "incidents",
        "inspections",
        "environmental_observations",
        "community_reports",
        "admin_boundaries",
        "site_boundaries",
      ],
      // Seven tables, paged: legitimately slower than a single-row read.
      { authBound: true, timeoutMs: 60_000 },
    ),
};

export interface MapFeedPayload {
  layers: MapLayerConfig[];
  features: MapFeature[];
  adminBoundaries: AdminBoundary[];
  siteBoundaries: SiteBoundary[];
  /** Records the caller may see but that have NO usable map position (no
   *  coordinates, or coordinates outside Liberia — e.g. a longitude typed
   *  without its minus sign), by layer. They are never plotted at a guessed
   *  location; the page tells the user how many were left off and why. */
  excluded: Partial<Record<GeoLayer, number>>;
  /** EVERY site the caller may see (placed on the map or not): registry status and county by site id. The page
   *  uses it so the "Sites shown" filter also governs the records and outlines that belong to a site, and so it
   *  can say how many sites of each status could not be placed. */
  siteRegistry: Record<string, { status: string; county?: string }>;
  /** Layers whose read FAILED (network, timeout, server error). Their zero is "unknown", not "none": the page
   *  says so instead of showing an empty layer. A table that simply does not exist on an older database is
   *  not a failure. */
  failedLayers: GeoLayer[];
}

function assertBoundaryInput(args: {
  geometryGeoJson: string;
  source: string;
  accuracyM?: number;
}): void {
  if (!args.source || !args.source.trim()) throw new Error("INVALID_SOURCE");
  if (args.accuracyM !== undefined && !(args.accuracyM >= 0))
    throw new Error("INVALID_ACCURACY");
  const check = validateGeoJsonPolygon(args.geometryGeoJson);
  if (!check.ok) throw new Error(`INVALID_GEOMETRY: ${check.error}`);
}

/** First value a live handle delivers (internal one-shot read). */
function firstValue<T>(h: QueryHandle<T>): Promise<T | undefined> {
  return new Promise((resolve) => {
    let unsub: (() => void) | null = null;
    let settled = false;
    unsub = h.subscribe((v) => {
      if (settled) return;
      settled = true;
      queueMicrotask(() => unsub?.());
      resolve(v);
    });
    if (settled) queueMicrotask(() => unsub?.());
  });
}

/** Read one table; a table the caller cannot read (RLS) or that is absent on
 *  an older lineage yields [] — a layer never fails the whole map. */
async function tolerantRows(table: string, failed?: string[]): Promise<AnyRow[]> {
  try {
    return await allRows<AnyRow>(table);
  } catch (e) {
    // A table absent on an older lineage is expected (empty layer). Anything else is a failed read: record it so
    // the page can say the layer is unknown instead of showing a misleading "(0)".
    const msg = e instanceof Error ? e.message : String(e);
    if (failed && !/does not exist|42P01|PGRST205|schema cache/i.test(msg)) failed.push(table);
    return [];
  }
}

const LAYER_OF_TABLE: Record<string, GeoLayer> = {
  incidents: "incidents",
  inspections: "inspections",
  environmental_observations: "observations",
  community_reports: "community_reports",
  admin_boundaries: "admin_boundaries",
  site_boundaries: "site_boundaries",
};

export async function loadMapFeatures(): Promise<MapFeedPayload> {
  const empty: MapFeedPayload = {
    layers: MAP_LAYER_CONFIGS,
    features: [],
    adminBoundaries: [],
    siteBoundaries: [],
    excluded: {},
    siteRegistry: {},
    failedLayers: [],
  };
  const uid = authUserId();
  if (!uid) return empty;
  const profile = await getProfileCached(uid);
  if (!profile || !profile.role) return empty;
  const staff = isStaffRole(profile.role);

  const allSiteRows = await allRows<AnyRow>("sites");
  // Defence in depth only: RLS already scoped these rows server-side.
  const siteRows = allSiteRows.filter((s) => canAccessSite(profile, mapSite(s)));
  const siteRegistry: MapFeedPayload["siteRegistry"] = {};
  for (const s of siteRows)
    siteRegistry[String(s.id)] = {
      status: String(s.status ?? ""),
      county: typeof s.county === "string" ? s.county : undefined,
    };
  const siteFeatures = siteRows
    .map(siteFeature)
    .filter((f): f is MapFeature => f !== null);
  const sites = indexSites(siteFeatures);

  const failedTables: string[] = [];
  const [incRows, inspRows, obsRows, repRows, adminRows, siteBoundRows] =
    await Promise.all([
      tolerantRows("incidents", failedTables),
      tolerantRows("inspections", failedTables),
      tolerantRows("environmental_observations", failedTables),
      staff
        ? tolerantRows("community_reports", failedTables)
        : Promise.resolve([] as AnyRow[]),
      tolerantRows("admin_boundaries", failedTables),
      tolerantRows("site_boundaries", failedTables),
    ]);

  const features: MapFeature[] = [...siteFeatures];
  const excluded: Partial<Record<GeoLayer, number>> = {};
  const noteExcluded = (layer: GeoLayer, built: MapFeature | null) => {
    if (!built) excluded[layer] = (excluded[layer] ?? 0) + 1;
  };
  const unmappedSites = siteRows.length - siteFeatures.length;
  if (unmappedSites > 0) excluded.sites = unmappedSites;
  for (const r of incRows) {
    // Closed incidents leave the map, like resolved observations and dismissed reports: the map shows what is
    // still open (reported / investigating). Closed ones remain on the Incidents page.
    if (r.status === "closed") continue;
    const f = incidentFeature(r, sites);
    if (f) features.push(f);
    noteExcluded("incidents", f);
  }
  for (const r of inspRows) {
    const f = inspectionFeature(r, sites);
    if (f) features.push(f);
    noteExcluded("inspections", f);
  }
  for (const r of obsRows) {
    if (r.status === "resolved") continue; // open/monitoring only (docs/06)
    const f = observationFeature(r, sites);
    if (f) features.push(f);
    noteExcluded("observations", f);
  }
  for (const r of repRows) {
    if (r.status === "dismissed") continue; // dismissed reports leave the map
    const f = communityReportFeature(r);
    if (f) features.push(f);
    noteExcluded("community_reports", f);
  }
  if (staff) {
    const scores = (await firstValue(api.sites.riskScores())) ?? {};
    for (const site of siteFeatures) {
      const f = riskIndicatorFeature(site, scores[site.id]?.score ?? 0);
      if (f) features.push(f);
    }
  }

  // Boundaries: invalid stored geometry is dropped, never drawn or repaired.
  const adminBoundaries = adminRows
    .map(adminBoundaryFromRow)
    .filter((b) => parseBoundaryGeometry(b.geometryGeoJson) !== null);
  // A site outline is its own validated geometry: it is kept for every site the caller may see, even when the
  // site's point position is missing or unusable (that site is counted in `excluded`, its outline still draws).
  const siteBoundaries = siteBoundRows
    .map(siteBoundaryFromRow)
    .filter(
      (b) =>
        siteRegistry[b.siteId] !== undefined &&
        parseBoundaryGeometry(b.geometryGeoJson) !== null,
    );

  return {
    layers: MAP_LAYER_CONFIGS,
    features,
    adminBoundaries,
    siteBoundaries,
    excluded,
    siteRegistry,
    failedLayers: [...new Set(failedTables.map((t) => LAYER_OF_TABLE[t]).filter(Boolean))],
  };
}

// ---------------------------------------------------------------------------
// DEV SEED — synthetic demonstration records only. Never real government data.
// Provenance for every seeded record is the authenticated account running it.
// ---------------------------------------------------------------------------

/** Synthetic demo sites. Longitudes are NEGATIVE: Liberia is west of the prime
 *  meridian (tests/gis.test.ts pins every seeded position inside Liberia). */
export const DEMO_SITE_DEFS = [
  {
    name: "Demo Gold Operation — Zorzor Corridor",
    operatorName: "Lofa Minerals Demo",
    county: "Lofa",
    district: "Zorzor",
    community: "Zorzor City",
    mineralType: "Gold",
    lat: 7.6067,
    lng: -9.4236,
  },
  {
    name: "Demo Iron Ore Quarry — Yekepa",
    operatorName: "Nimba Aggregates Demo",
    county: "Nimba",
    district: "Sanniquellie-Mahn",
    community: "Yekepa",
    mineralType: "Iron Ore",
    lat: 7.5989,
    lng: -8.6333,
  },
  {
    name: "Demo Alluvial Site — Saniquellie",
    operatorName: "Nimba Aggregates Demo",
    county: "Nimba",
    district: "Sanniquellie-Mahn",
    community: "Saniquellie",
    mineralType: "Alluvial Gold",
    lat: 7.5806,
    lng: -8.7236,
  },
  {
    name: "Demo Sand Mining — Robertsport",
    operatorName: "Grand Cape Coastal Demo",
    county: "Grand Cape Mount",
    district: "Robertsport",
    community: "Robertsport",
    mineralType: "Sand",
    lat: 6.7572,
    lng: -11.3686,
  },
  {
    name: "Demo Artisanal Camp — Gbarpolu",
    operatorName: "Gbarpolu Artisanal Demo",
    county: "Gbarpolu",
    district: "Bopolu",
    community: "Bopolu",
    mineralType: "Gold",
    lat: 6.7236,
    lng: -9.7167,
  },
  {
    name: "Demo Basalt Pit — Ganta",
    operatorName: "Nimba Aggregates Demo",
    county: "Nimba",
    district: "Gba & Ma",
    community: "Ganta",
    mineralType: "Basalt",
    lat: 7.2194,
    lng: -8.9833,
  },
] as const;

async function runSeed() {
  const user = await requireAdminUser();
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const uid = user.uid;

  const siteIds: Record<string, { id: string; code: string }> = {};
  for (const def of DEMO_SITE_DEFS) {
    const row = await insertReturningRow<{ id: string; code: string }>("sites", {
      name: def.name,
      operator_name: def.operatorName,
      mineral_type: def.mineralType,
      county: def.county,
      district: def.district,
      community: def.community,
      status: "active",
      latitude: def.lat,
      longitude: def.lng,
      notes: "Synthetic demonstration record — not real operational data.",
      created_by: uid,
    }, "id, code");
    siteIds[def.name] = { id: row.id, code: row.code };
  }

  const templateId = await insertReturningId("inspection_templates", {
    name: "Standard Mining Safety & Environmental Inspection",
    description:
      "Configurable baseline template used by field inspectors. Sections and questions can be edited by administrators.",
    active: true,
    created_by: uid,
    sections: [
      {
        title: "Site & Workforce Safety",
        questions: [
          {
            label: "Are workers wearing required PPE?",
            answerType: "boolean",
            required: true,
          },
          {
            label: "Is a trained safety officer present on site?",
            answerType: "boolean",
            required: true,
          },
          {
            label: "Number of workers observed on site",
            answerType: "number",
            required: true,
          },
          {
            label: "Overall safety condition",
            answerType: "select",
            options: ["Good", "Fair", "Poor", "Immediate risk"],
            required: true,
          },
        ],
      },
      {
        title: "Equipment & Infrastructure",
        questions: [
          {
            label: "Equipment inspected and maintained?",
            answerType: "boolean",
            required: true,
          },
          {
            label: "Any structural defects observed?",
            answerType: "boolean",
            required: true,
          },
          {
            label: "Describe defects or concerns",
            answerType: "text",
            required: false,
          },
        ],
      },
      {
        title: "Environmental Condition",
        questions: [
          {
            label: "Signs of water pollution or sediment discharge?",
            answerType: "boolean",
            required: true,
          },
          {
            label: "Waste and tailings properly managed?",
            answerType: "boolean",
            required: true,
          },
          {
            label: "Additional environmental observations",
            answerType: "text",
            required: false,
          },
        ],
      },
      {
        title: "Administrative",
        questions: [
          {
            label: "Site records available for review?",
            answerType: "boolean",
            required: true,
          },
          { label: "Inspector notes", answerType: "text", required: false },
        ],
      },
    ],
  });

  const zorzor = siteIds["Demo Gold Operation — Zorzor Corridor"];
  const yekepa = siteIds["Demo Iron Ore Quarry — Yekepa"];
  const robertsport = siteIds["Demo Sand Mining — Robertsport"];

  const insp1 = await insertReturningId("inspections", {
    site_id: zorzor.id,
    template_id: templateId,
    inspector_id: uid,
    status: "approved",
    answers: {
      "0:0": true,
      "0:1": true,
      "0:2": 24,
      "0:3": "Fair",
      "1:0": true,
      "1:1": false,
      "2:0": true,
      "2:1": false,
      "3:0": true,
    },
    notes: "Routine inspection; PPE compliance observed at both pits.",
    latitude: 7.6067,
    longitude: 9.4236,
    submitted_at: iso(now - 6 * day),
    reviewed_at: iso(now - 5 * day),
    created_at: iso(now - 7 * day),
  });

  const f1 = await insertReturningId("findings", {
    inspection_id: insp1,
    site_id: zorzor.id,
    title: "Sediment discharge into seasonal stream",
    description:
      "Uncontrolled runoff from the processing area entering the stream.",
    severity: "high",
    status: "acknowledged",
    created_by_id: uid,
    created_at: iso(now - 6 * day),
  });

  await insertReturningId("corrective_actions", {
    finding_id: f1,
    site_id: zorzor.id,
    description: "Construct sediment settling basin before discharge point.",
    status: "in_progress",
    due_at: iso(now + 14 * day),
    opened_by_id: uid,
    created_at: iso(now - 5 * day),
  });

  const insp2 = await insertReturningId("inspections", {
    site_id: yekepa.id,
    template_id: templateId,
    inspector_id: uid,
    status: "under_review",
    answers: {
      "0:0": true,
      "0:1": false,
      "0:2": 11,
      "0:3": "Fair",
      "1:0": true,
      "1:1": true,
      "1:2": "Berms eroded on eastern section.",
      "2:0": false,
      "2:1": true,
      "3:0": true,
    },
    notes: "Haul-road inspection; berms low on the eastern section.",
    latitude: 7.5989,
    longitude: 8.6333,
    submitted_at: iso(now - 2 * day),
    created_at: iso(now - 3 * day),
  });

  await insertReturningId("findings", {
    inspection_id: insp2,
    site_id: yekepa.id,
    title: "Haul-road berms below required height",
    description: "Eastern section berms measured below 1.5m at three points.",
    severity: "medium",
    status: "open",
    created_by_id: uid,
    created_at: iso(now - 2 * day),
  });

  await insertReturningId("incidents", {
    site_id: robertsport.id,
    type: "injury",
    severity: "medium",
    description:
      "Worker laceration from handling screen mesh; treated on site.",
    occurred_at: iso(now - 4 * day),
    injured: 1,
    status: "investigating",
    reported_by_id: uid,
    report_source: "inspector",
    created_at: iso(now - 4 * day),
  });

  await insertReturningId("environmental_observations", {
    site_id: zorzor.id,
    category: "water_pollution",
    verification: "measured",
    description:
      "Turbidity downstream visibly elevated; sample taken for analysis.",
    observed_at: iso(now - 5 * day),
    latitude: 7.6067,
    longitude: 9.4236,
    status: "monitoring",
    reported_by_id: uid,
    created_at: iso(now - 5 * day),
  });

  const { error: repErr } = await supabase.from("community_reports").insert([
    {
      tracking_code: "CR-DEMO0001",
      category: "pollution",
      description:
        "Community reports discolored water in the creek used for washing.",
      county: "Lofa",
      community: "Zorzor City",
      status: "under_review",
      created_at: iso(now - 3 * day),
    },
    {
      tracking_code: "CR-DEMO0002",
      category: "suspected_illegal_mining",
      description:
        "Unknown digging activity observed after dark near the ridge.",
      county: "Nimba",
      community: "Yekepa",
      status: "submitted",
      created_at: iso(now - 1 * day),
    },
  ]);
  if (repErr) throw backendError(repErr);
  const { error: trkErr } = await supabase.from("report_tracking").upsert(
    [
      {
        tracking_code: "CR-DEMO0001",
        status: "under_review",
        created_at: iso(now - 3 * day),
      },
      {
        tracking_code: "CR-DEMO0002",
        status: "submitted",
        created_at: iso(now - 1 * day),
      },
    ],
    { onConflict: "tracking_code" },
  );
  if (trkErr) throw backendError(trkErr);

  // No client-side audit insert here anymore (SEC-1): every seeded row above
  // already produced a server-written audit_log entry via mg_audit_row().
  await refreshPublicStats();
}

// ---------------------------------------------------------------------------
// JSA REGULATORY INTEGRATION — client side of migration 0119 (Phase 3).
// Reads: every function runs with the CALLER'S own permissions, so each list below is limited to what this person may
// already read in the underlying inspection / incident / finding / corrective-action / JSA tables. Nothing here links
// records on its own: a JSA is attached to a finding or incident only when someone with the right to edit that record does it,
// and the database refuses a reference that is cross-site, unsubmitted, or to a JSA the writer cannot read.
// ---------------------------------------------------------------------------
import { supabase } from "./supabase";
import { toRpcFilters, type RegisterFilters } from "./jsa-register";

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : {});
const arr = (v: unknown): Raw[] => (Array.isArray(v) ? v.map(obj) : []);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

// ---- relationships -----------------------------------------------------------------------------------------------------
export interface JsaBrief { id: string; task: string; jobDate: string | null; status: string; autoApproved: boolean; topRisk: string | null; siteId: string }
export interface RecordJsaLink { jsa: JsaBrief; via: { type: string; id: string; title: string | null }[] }
export interface RecordJsas { notApplicableReason?: string | null; explicit: RecordJsaLink[]; contextual: JsaBrief[]; unavailable: number; contextualRule: string }

const brief = (r: Raw): JsaBrief => ({ id: str(r.id) ?? "", task: str(r.task) ?? "", jobDate: str(r.job_date), status: str(r.status) ?? "", autoApproved: r.auto_approved === true, topRisk: str(r.top_risk), siteId: str(r.site_id) ?? "" });

export function parseRecordJsas(raw: unknown): RecordJsas {
  const o = obj(raw);
  return {
    explicit: arr(o.explicit).map((e) => ({ jsa: brief(obj(e.jsa)), via: arr(e.via).map((v) => ({ type: str(v.type) ?? "", id: str(v.id) ?? "", title: str(v.title) })) })).filter((e) => e.jsa.id),
    contextual: arr(o.contextual).map(brief).filter((j) => j.id),
    unavailable: num(o.unavailable),
    notApplicableReason: str(o.not_applicable_reason) ?? null,
    contextualRule: str(o.contextual_rule) ?? "Same site and the JSA job date is the inspection date. This does not show the JSA was in use during the inspection.",
  };
}
export async function fetchRecordJsas(kind: "incident" | "finding" | "inspection", id: string): Promise<RecordJsas> {
  const { data, error } = await supabase.rpc("mg_record_jsas", { p_kind: kind, p_id: id });
  if (error) throw new Error(error.message);
  return parseRecordJsas(data);
}

export interface RelatedRecords {
  findings: { id: string; title: string; severity: string; status: string; inspectionId: string | null; createdAt: string | null }[];
  correctiveActions: { id: string; findingId: string; status: string; dueAt: string | null; description: string }[];
  incidents: { id: string; type: string; severity: string; status: string; occurredAt: string | null }[];
  inspections: { id: string; status: string; when: string | null }[];
  contextualInspections: { id: string; status: string; when: string | null }[];
}
export function parseRelated(raw: unknown): RelatedRecords {
  const o = obj(raw);
  const insp = (r: Raw) => ({ id: str(r.id) ?? "", status: str(r.status) ?? "", when: str(r.when) });
  return {
    findings: arr(o.findings).map((f) => ({ id: str(f.id) ?? "", title: str(f.title) ?? "Finding", severity: str(f.severity) ?? "", status: str(f.status) ?? "", inspectionId: str(f.inspection_id), createdAt: str(f.created_at) })),
    correctiveActions: arr(o.corrective_actions).map((c) => ({ id: str(c.id) ?? "", findingId: str(c.finding_id) ?? "", status: str(c.status) ?? "", dueAt: str(c.due_at), description: str(c.description) ?? "" })),
    incidents: arr(o.incidents).map((i) => ({ id: str(i.id) ?? "", type: str(i.type) ?? "", severity: str(i.severity) ?? "", status: str(i.status) ?? "", occurredAt: str(i.occurred_at) })),
    inspections: arr(o.inspections).map(insp).filter((i) => i.id),
    contextualInspections: arr(o.contextual_inspections).map(insp).filter((i) => i.id),
  };
}
export async function fetchRelated(jsaId: string): Promise<RelatedRecords> {
  const { data, error } = await supabase.rpc("mg_jsa_related", { p_jsa: jsaId });
  if (error) throw new Error(error.message);
  return parseRelated(data);
}

// ---- writing / clearing the explicit reference ---------------------------------------------------------------------------
/** The JSAs at a site that a record there may refer to (submitted or later; the person's own read access applies). */
export async function listReferenceableJsas(siteId: string): Promise<{ id: string; task: string; jobDate: string | null; status: string }[]> {
  const { data, error } = await supabase.from("job_safety_analyses").select("id, task_description, job_date, status")
    .eq("site_id", siteId).neq("status", "draft").order("job_date", { ascending: false }).limit(50);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => ({ id: String(r.id), task: String(r.task_description ?? ""), jobDate: r.job_date ? String(r.job_date) : null, status: String(r.status) }));
}
export async function setJsaReference(kind: "incident" | "finding", id: string, jsaId: string | null): Promise<void> {
  const { data, error } = await supabase.from(kind === "incident" ? "incidents" : "findings").update({ jsa_id: jsaId }).eq("id", id).select("id");
  if (error) throw new Error(error.message);
  if (!data || data.length === 0) throw new Error("FORBIDDEN: you are not permitted to change this record");
}
export async function setNoJsaReason(incidentId: string, reason: string): Promise<void> {
  const { data, error } = await supabase.from("incidents").update({ jsa_id: null, jsa_not_applicable_reason: reason }).eq("id", incidentId).select("id");
  if (error) throw new Error(error.message);
  if (!data || data.length === 0) throw new Error("FORBIDDEN: you are not permitted to change this record");
}
export function explainReferenceError(e: unknown): string {
  const m = e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e);
  if (/same site/i.test(m)) return "A JSA can only be referenced from a record at the same site.";
  if (/only a submitted/i.test(m)) return "Only a submitted JSA can be referenced.";
  if (/not available/i.test(m)) return "That JSA is not available to you.";
  if (/FORBIDDEN|row-level|permission/i.test(m)) return "You are not permitted to change this record.";
  return "The JSA reference could not be saved. Nothing has been changed.";
}

// ---- risk monitoring -----------------------------------------------------------------------------------------------------
export interface RiskGroup { key: string; label: string; sub: string | null; total: number; critical: number; high: number; medium: number; low: number }
export interface RiskReport {
  range: { from: string | null; to: string | null };
  total: number;
  byRisk: Record<"critical" | "high" | "medium" | "low", number>;
  highCritical: { total: number; approved: number; pending: number; returned: number };
  byCounty: RiskGroup[]; byCompany: RiskGroup[]; bySite: RiskGroup[];
  trend: { grain: "week" | "month"; points: { period: string; total: number; highCritical: number }[] };
  recurring: { hazard: string; jsas: number; sites: number; companies: number; topRisk: string | null }[];
}
const group = (r: Raw, keyField: string, label: (r: Raw) => string, sub: (r: Raw) => string | null): RiskGroup => ({
  key: str(r[keyField]) ?? label(r), label: label(r), sub: sub(r), total: num(r.total), critical: num(r.critical), high: num(r.high), medium: num(r.medium), low: num(r.low),
});
export function parseRiskReport(raw: unknown): RiskReport {
  const o = obj(raw); const br = obj(o.by_risk); const hc = obj(o.high_critical); const tr = obj(o.trend); const rg = obj(o.range);
  return {
    range: { from: str(rg.from), to: str(rg.to) },
    total: num(o.total),
    byRisk: { critical: num(br.critical), high: num(br.high), medium: num(br.medium), low: num(br.low) },
    highCritical: { total: num(hc.total), approved: num(hc.approved), pending: num(hc.pending), returned: num(hc.returned) },
    byCounty: arr(o.by_county).map((r) => group(r, "county", (x) => str(x.county) ?? "Unknown", () => null)),
    byCompany: arr(o.by_company).map((r) => group(r, "organization_id", (x) => str(x.name) ?? "Company not recorded", () => null)),
    bySite: arr(o.by_site).map((r) => group(r, "site_id", (x) => str(x.name) ?? "Site", (x) => [str(x.code), str(x.county)].filter(Boolean).join(" · ") || null)),
    trend: { grain: tr.grain === "week" ? "week" : "month", points: arr(tr.points).map((p) => ({ period: str(p.period) ?? "", total: num(p.total), highCritical: num(p.high_critical) })) },
    recurring: arr(o.recurring_hazards).map((h) => ({ hazard: str(h.hazard) ?? "", jsas: num(h.jsas), sites: num(h.sites), companies: num(h.companies), topRisk: str(h.top_risk) })),
  };
}
export async function fetchRiskReport(f: RegisterFilters): Promise<RiskReport> {
  const { data, error } = await supabase.rpc("mg_jsa_risk_report", { p_filters: toRpcFilters(f) });
  if (error) throw new Error(error.message);
  return parseRiskReport(data);
}

// ---- review history ------------------------------------------------------------------------------------------------------
export interface ReviewChange { field: string; before: unknown; after: unknown; added: string[]; removed: string[] }
export interface ReviewEvent { at: string; by: string; event: "prepared" | "submitted" | "returned" | "revised" | "approved" | "approved_automatically" | "edited"; note: string | null; changes: ReviewChange[] }
const EVENTS = new Set(["prepared", "submitted", "returned", "revised", "approved", "approved_automatically", "edited"]);
export function parseReviewHistory(raw: unknown): ReviewEvent[] {
  return arr(raw).map((e) => ({
    at: str(e.at) ?? "", by: str(e.by) ?? "Unknown", event: (EVENTS.has(String(e.event)) ? e.event : "edited") as ReviewEvent["event"], note: str(e.note),
    changes: arr(e.changes).map((c) => ({ field: str(c.field) ?? "", before: c.before, after: c.after,
      added: Array.isArray(c.added) ? c.added.filter((x): x is string => typeof x === "string") : [], removed: Array.isArray(c.removed) ? c.removed.filter((x): x is string => typeof x === "string") : [] })),
  })).filter((e) => e.at);
}
export async function fetchReviewHistory(id: string): Promise<ReviewEvent[]> {
  const { data, error } = await supabase.rpc("mg_jsa_review_history", { p_id: id });
  if (error) throw new Error(error.message);
  return parseReviewHistory(data);
}

// ---- links between screens (the existing Ministry routes) --------------------------------------------------------------------
export const inspectionPath = (id: string) => `/portal/inspections/${id}`;
export const incidentPath = (id: string) => `/portal/incidents/${id}`;
export const correctiveActionsPath = "/portal/corrective-actions";
/** The JSA register (existing /portal/jsa route) opened on one JSA's company/site context. */
export const FIELD_LABEL: Record<string, string> = {
  task_description: "Task", location_area: "Work area", job_date: "Job date", hazards: "Hazards", ppe: "PPE", review_note: "Reviewer comment", status: "Status",
};

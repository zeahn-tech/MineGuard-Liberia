// ---------------------------------------------------------------------------
// MINISTRY JSA REGISTER — client side of migration 0115. Reads only.
// Every row, count and menu option comes from a database function that runs with the caller's own
// permissions, so what is shown is exactly what the signed-in Ministry user may read. The filters here
// only narrow it; a changed URL or hand-made request cannot widen it. Anything unexpected in the URL
// is dropped before it is ever sent.
// ---------------------------------------------------------------------------
import { supabase } from "./supabase";

export type RegStatus = "submitted" | "approved" | "rejected";
export type RegRisk = "low" | "medium" | "high" | "critical";
export type RegRoute = "reviewed" | "automatic";

export const REG_STATUSES: RegStatus[] = ["submitted", "approved", "rejected"];
export const REG_RISKS: RegRisk[] = ["critical", "high", "medium", "low"];
export const REG_PAGE_SIZE = 25;

export interface RegisterFilters {
  company: string;
  site: string;
  county: string;
  district: string;
  status: RegStatus[];
  risk: RegRisk[];
  route: RegRoute | "";
  from: string;
  to: string;
  q: string;
}
export const EMPTY_FILTERS: RegisterFilters = { company: "", site: "", county: "", district: "", status: [], risk: [], route: "", from: "", to: "", q: "" };

export interface RegisterCursor { ts: string; id: string }
export interface RegisterHazard { hazard: string; consequence?: string; risk_level: RegRisk; control: string; source?: string }
export interface RegisterRow {
  id: string;
  status: RegStatus;
  autoApproved: boolean;
  task: string;
  area: string | null;
  jobDate: string;
  hazards: RegisterHazard[];
  ppe: string[];
  aiAssisted: boolean;
  submittedAt: string | null;
  reviewedAt: string | null;
  reviewNote: string | null;
  revision: number;
  topRisk: RegRisk | null;
  preparedByName: string | null;
  reviewedByName: string | null;
  site: { id: string; name: string; code: string | null; county: string | null; district: string | null } | null;
  company: { id: string; name: string } | null;
}
export interface RegisterPage {
  hasMore: boolean;
  nextCursor: RegisterCursor | null;
  rows: RegisterRow[];
}
/** How many JSAs match the filters, in total and in each review state, risk level and approval route. */
export interface RegisterCounts {
  total: number;
  byStatus: Partial<Record<RegStatus, number>>;
  byRisk: Partial<Record<RegRisk | "none", number>>;
  byRoute: Partial<Record<RegRoute, number>>;
}
export interface RegisterFacets {
  companies: { id: string; name: string }[];
  sites: { id: string; name: string; code: string | null; county: string | null; district: string | null; companyId: string | null }[];
  counties: string[];
  districts: { county: string | null; district: string }[];
}
export interface HistoryEvent { at: string; event: "prepared" | "submitted" | "returned" | "revised" | "approved" | "approved_automatically" | "edited"; note: string | null }

// ---- URL <-> filters ------------------------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const clean = (v: string | null, max = 80) => Array.from(v ?? "", (c) => (c.charCodeAt(0) < 32 ? " " : c)).join("").trim().slice(0, max);
const list = <T extends string>(v: string | null, allowed: readonly T[]): T[] => {
  const want = new Set((v ?? "").split(","));
  return allowed.filter((a) => want.has(a));
};

/** Reads filters from the page address. Unknown names and malformed values are ignored, never forwarded. */
export function filtersFromParams(p: URLSearchParams): RegisterFilters {
  const id = (k: string) => (UUID.test(p.get(k) ?? "") ? (p.get(k) as string).toLowerCase() : "");
  const date = (k: string) => (ISO_DATE.test(p.get(k) ?? "") ? (p.get(k) as string) : "");
  const route = p.get("route");
  return {
    company: id("company"),
    site: id("site"),
    county: clean(p.get("county")),
    district: clean(p.get("district")),
    status: list(p.get("status"), REG_STATUSES),
    risk: list(p.get("risk"), REG_RISKS),
    route: route === "reviewed" || route === "automatic" ? route : "",
    from: date("from"),
    to: date("to"),
    q: clean(p.get("q")),
  };
}

export function filtersToParams(f: RegisterFilters): URLSearchParams {
  const p = new URLSearchParams();
  if (f.company) p.set("company", f.company);
  if (f.site) p.set("site", f.site);
  if (f.county) p.set("county", f.county);
  if (f.district) p.set("district", f.district);
  if (f.status.length) p.set("status", f.status.join(","));
  if (f.risk.length) p.set("risk", f.risk.join(","));
  if (f.route) p.set("route", f.route);
  if (f.from) p.set("from", f.from);
  if (f.to) p.set("to", f.to);
  if (f.q) p.set("q", f.q);
  return p;
}

export const activeFilterCount = (f: RegisterFilters): number =>
  [f.company, f.site, f.county, f.district, f.route, f.from, f.to, f.q].filter(Boolean).length + (f.status.length ? 1 : 0) + (f.risk.length ? 1 : 0);

export function toRpcFilters(f: RegisterFilters): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  if (f.company) o.organization_id = f.company;
  if (f.site) o.site_id = f.site;
  if (f.county) o.county = f.county;
  if (f.district) o.district = f.district;
  if (f.status.length) o.status = f.status;
  if (f.risk.length) o.risk = f.risk;
  if (f.route) o.route = f.route;
  if (f.from) o.from = f.from;
  if (f.to) o.to = f.to;
  if (f.q) o.q = f.q;
  return o;
}

// ---- reading the answers (defensive: a surprise shape is an error, never a half-drawn screen) ------------------

type Raw = Record<string, unknown>;
const obj = (v: unknown): Raw => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : {});
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v !== "" ? v : null);
const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
const counts = <K extends string>(v: unknown): Partial<Record<K, number>> => Object.fromEntries(Object.entries(obj(v)).map(([k, n]) => [k, num(n)])) as Partial<Record<K, number>>;
const RISKS = new Set<string>(REG_RISKS);

export function parseRegisterPage(raw: unknown): RegisterPage {
  const r = obj(raw);
  if (!Array.isArray(r.rows)) throw new Error("Unexpected register response");
  const next = obj(r.next_cursor);
  return {
    hasMore: r.has_more === true,
    nextCursor: str(next.ts) && str(next.id) ? { ts: next.ts as string, id: next.id as string } : null,
    rows: arr(r.rows).map((x): RegisterRow => {
      const o = obj(x); const s = obj(o.site); const c = obj(o.company);
      const status = REG_STATUSES.includes(o.status as RegStatus) ? (o.status as RegStatus) : "submitted";
      return {
        id: String(o.id),
        status,
        autoApproved: o.auto_approved === true,
        task: str(o.task) ?? "",
        area: str(o.area),
        jobDate: str(o.job_date) ?? "",
        hazards: arr(o.hazards).map((h) => {
          const z = obj(h);
          return { hazard: str(z.hazard) ?? "", consequence: str(z.consequence) ?? undefined, risk_level: (RISKS.has(String(z.risk_level)) ? z.risk_level : "low") as RegRisk, control: str(z.control) ?? "", source: str(z.source) ?? undefined };
        }),
        ppe: arr(o.ppe).filter((p): p is string => typeof p === "string"),
        aiAssisted: o.ai_assisted === true,
        submittedAt: str(o.submitted_at),
        reviewedAt: str(o.reviewed_at),
        reviewNote: str(o.review_note),
        revision: num(o.revision) || 1,
        topRisk: RISKS.has(String(o.top_risk)) ? (o.top_risk as RegRisk) : null,
        preparedByName: str(o.prepared_by_name),
        reviewedByName: str(o.reviewed_by_name),
        site: str(s.id) ? { id: s.id as string, name: str(s.name) ?? "", code: str(s.code), county: str(s.county), district: str(s.district) } : null,
        company: str(c.id) ? { id: c.id as string, name: str(c.name) ?? "" } : null,
      };
    }),
  };
}

export function parseCounts(raw: unknown): RegisterCounts {
  const r = obj(raw);
  if (typeof r.total !== "number") throw new Error("Unexpected register counts");
  return { total: num(r.total), byStatus: counts<RegStatus>(r.by_status), byRisk: counts<RegRisk | "none">(r.by_risk), byRoute: counts<RegRoute>(r.by_route) };
}

export function parseFacets(raw: unknown): RegisterFacets {
  const r = obj(raw);
  return {
    companies: arr(r.companies).map(obj).filter((c) => str(c.id)).map((c) => ({ id: c.id as string, name: str(c.name) ?? "Unnamed company" })),
    sites: arr(r.sites).map(obj).filter((s) => str(s.id)).map((s) => ({ id: s.id as string, name: str(s.name) ?? "Unnamed site", code: str(s.code), county: str(s.county), district: str(s.district), companyId: str(s.company_id) })),
    counties: arr(r.counties).filter((c): c is string => typeof c === "string"),
    districts: arr(r.districts).map(obj).filter((d) => str(d.district)).map((d) => ({ county: str(d.county), district: d.district as string })),
  };
}

const EVENTS = new Set(["prepared", "submitted", "returned", "revised", "approved", "approved_automatically", "edited"]);
export function parseHistory(raw: unknown): HistoryEvent[] {
  return arr(raw).map(obj).filter((e) => str(e.at) && EVENTS.has(String(e.event))).map((e) => ({ at: e.at as string, event: e.event as HistoryEvent["event"], note: str(e.note) }));
}

// ---- calls ----------------------------------------------------------------------------------------------------

export async function fetchRegister(f: RegisterFilters, cursor: RegisterCursor | null, limit = REG_PAGE_SIZE): Promise<RegisterPage> {
  const { data, error } = await supabase.rpc("mg_jsa_register", {
    p_filters: toRpcFilters(f), p_limit: limit, p_after_ts: cursor?.ts ?? null, p_after_id: cursor?.id ?? null,
  });
  if (error) throw new Error(error.message);
  return parseRegisterPage(data);
}
export async function fetchCounts(f: RegisterFilters): Promise<RegisterCounts> {
  const { data, error } = await supabase.rpc("mg_jsa_register_counts", { p_filters: toRpcFilters(f) });
  if (error) throw new Error(error.message);
  return parseCounts(data);
}
export async function fetchFacets(): Promise<RegisterFacets> {
  const { data, error } = await supabase.rpc("mg_jsa_register_facets");
  if (error) throw new Error(error.message);
  return parseFacets(data);
}
export async function fetchHistory(id: string): Promise<HistoryEvent[]> {
  const { data, error } = await supabase.rpc("mg_jsa_history", { p_id: id });
  if (error) throw new Error(error.message);
  return parseHistory(data);
}

/** Plain-language version of a refusal or failure. */
export function explainRegisterError(e: unknown): string {
  const m = e instanceof Error ? e.message : String((e as { message?: string })?.message ?? e);
  if (/FORBIDDEN/i.test(m)) return "Your account is not permitted to view the JSA register.";
  if (/UNAUTHENTICATED/i.test(m)) return "Please sign in again.";
  if (/INVALID/i.test(m)) return "One of the filters is not valid. Clear the filters and try again.";
  if (/fetch|network|timeout|failed to/i.test(m)) return "The register could not be reached. Check your connection and try again.";
  return "The register could not be loaded. Nothing has been changed; try again.";
}

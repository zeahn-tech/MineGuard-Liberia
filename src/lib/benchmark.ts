// ---------------------------------------------------------------------------
// Anonymous national benchmark for company analytics (migration 0071, mg_company_benchmark).
// The database decides what may be shown (at least 5 companies, medians only, no identifiers);
// this file only asks, and reads the answer defensively — an older or newer shape never breaks the page.
// ---------------------------------------------------------------------------
import { supabase } from "@/lib/supabase";
import type { PeriodKey } from "@/lib/operator-analytics";

export interface BenchmarkFigures {
  incidentsPerSite: number | null;
  injuredPerSite: number | null;
  nearMissShare: number | null;
}
export type Benchmark =
  | { available: true; periodDays: number; you: BenchmarkFigures; national: BenchmarkFigures }
  | { available: false; reason: "cohort_too_small" | "no_sites" | "not_deployed" | "error"; minCompanies?: number };

/** Days of history the benchmark is asked for, per analytics period ("all time" is capped at 2 years). */
export const benchmarkDays = (key: PeriodKey): number => (key === "30d" ? 30 : key === "90d" ? 90 : key === "12m" ? 365 : 730);

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const figures = (v: unknown): BenchmarkFigures => {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  return { incidentsPerSite: num(o.incidents_per_site), injuredPerSite: num(o.injured_per_site), nearMissShare: num(o.near_miss_share) };
};

export function parseBenchmark(raw: unknown): Benchmark {
  const o = (raw && typeof raw === "object" ? raw : null) as Record<string, unknown> | null;
  if (!o) return { available: false, reason: "error" };
  if (o.available === true) {
    return { available: true, periodDays: num(o.period_days) ?? 90, you: figures(o.you), national: figures(o.national_median) };
  }
  const reason = o.reason === "cohort_too_small" || o.reason === "no_sites" ? o.reason : "error";
  return { available: false, reason, minCompanies: num(o.min_companies) ?? undefined };
}

export async function getCompanyBenchmark(key: PeriodKey): Promise<Benchmark> {
  const { data, error } = await supabase.rpc("mg_company_benchmark", { p_days: benchmarkDays(key) });
  if (error) {
    // Release order: the app can ship before the migration is applied.
    if (error.code === "PGRST202" || /could not find the function/i.test(error.message ?? "")) return { available: false, reason: "not_deployed" };
    return { available: false, reason: "error" };
  }
  return parseBenchmark(data);
}

// Worker Voice (reports to the Ministry) per company, for the oversight screen.
// The counts come from mg_mv_summary's by_company list (, migration 0051): only
// numbers, never report text or any identity. The database only answers Ministry reviewers
// (administrators and national-scope supervisors), so everyone else must not see the columns.
import type { MinistrySummary } from "@/lib/ministry-voice-review";

export interface CompanyVoice {
  total: number;
  open: number;
  seriousOpen: number;
}

/** Mirrors mg_mv_user_is_reviewer; the database re-checks every call, this only hides the columns. */
export function canSeeMinistryVoice(user: { role?: string; scope?: string } | null | undefined): boolean {
  return !!user && (user.role === "admin" || (user.role === "supervisor" && user.scope === "national"));
}

export function voiceByCompany(byCompany: MinistrySummary["by_company"] | undefined): Map<string, CompanyVoice> {
  const out = new Map<string, CompanyVoice>();
  for (const c of byCompany ?? []) {
    out.set(c.organization_id, { total: Number(c.total) || 0, open: Number(c.open) || 0, seriousOpen: Number(c.serious_open) || 0 });
  }
  return out;
}

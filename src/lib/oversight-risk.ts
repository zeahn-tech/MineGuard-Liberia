// Company risk roll-up for the oversight screen.
// The database already computes one score per site the caller can see (mg_risk_scores, migration
// 0019). This file only groups those scores by company: it adds no weights and no thresholds, so
// the score stays equal to the sum of its factors and every number is inside the caller's scope.
// A company figure is decision support, never a determination about the company.

export interface CompanyRisk {
  /** Highest site score in the company. */
  top: number;
  /** Mean site score, rounded to one decimal. */
  avg: number;
  /** Sites that have a score (a site outside the caller's scope has none). */
  scoredSites: number;
  topSiteId: string;
}

export function companyRiskRollup(
  sites: readonly { _id: string; organizationId?: string }[],
  scores: Readonly<Record<string, { score: number }>>,
): Map<string, CompanyRisk> {
  const acc = new Map<string, { sum: number; n: number; top: number; topSiteId: string }>();
  for (const s of sites) {
    const sc = scores[s._id]?.score;
    if (!s.organizationId || typeof sc !== "number" || !Number.isFinite(sc)) continue;
    const cur = acc.get(s.organizationId);
    if (!cur) acc.set(s.organizationId, { sum: sc, n: 1, top: sc, topSiteId: s._id });
    else {
      cur.sum += sc;
      cur.n += 1;
      if (sc > cur.top) { cur.top = sc; cur.topSiteId = s._id; }
    }
  }
  const out = new Map<string, CompanyRisk>();
  for (const [org, a] of acc) out.set(org, { top: a.top, avg: Math.round((a.sum / a.n) * 10) / 10, scoredSites: a.n, topSiteId: a.topSiteId });
  return out;
}

/** Companies with the highest single-site score first; companies with no scored site are left out. */
export function riskChartRows(
  rows: readonly { organizationId: string; name: string }[],
  risk: ReadonlyMap<string, CompanyRisk>,
  limit = 10,
): { name: string; top: number }[] {
  return rows
    .flatMap((r) => {
      const c = risk.get(r.organizationId);
      return c ? [{ name: r.name, top: c.top }] : [];
    })
    .sort((a, b) => b.top - a.top || a.name.localeCompare(b.name))
    .slice(0, limit);
}

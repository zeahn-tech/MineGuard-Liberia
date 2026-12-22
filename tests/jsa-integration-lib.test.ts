// Defensive parsing and plain-language errors for the Phase 3 client layer (src/lib/jsa-integration.ts).
import { describe, expect, mock, test } from "bun:test";

// bun's module mocks are process-wide: keep every other export of the real module and replace only `supabase`.
const realSupabaseModule = await import("../src/lib/supabase");
mock.module("../src/lib/supabase", () => ({ ...realSupabaseModule, supabase: { rpc: async () => ({ data: null, error: null }), from: () => ({}) } }));
const m = await import("../src/lib/jsa-integration");

describe("parseRecordJsas", () => {
  test("keeps explicit references and contextual ones apart, and ignores malformed entries", () => {
    const r = m.parseRecordJsas({
      explicit: [{ jsa: { id: "j1", task: "Charge holes", job_date: "2026-11-10", status: "approved", auto_approved: true, top_risk: "high", site_id: "s1" }, via: [{ type: "finding", id: "f1", title: "Loose rock" }] }, { jsa: {} }, "junk"],
      contextual: [{ id: "j2", task: "Haulage", job_date: "2026-11-10", status: "submitted", site_id: "s1" }, {}],
      unavailable: 2, contextual_rule: "Same site and day.",
    });
    expect(r.explicit.map((e) => e.jsa.id)).toEqual(["j1"]);
    expect(r.explicit[0]).toMatchObject({ jsa: { autoApproved: true, topRisk: "high" }, via: [{ type: "finding", title: "Loose rock" }] });
    expect(r.contextual.map((j) => j.id)).toEqual(["j2"]);
    expect(r.unavailable).toBe(2);
  });
  test("a surprise shape is an empty answer with the standard context warning, never a crash", () => {
    for (const raw of [null, undefined, 5, "x", [], {}]) {
      const r = m.parseRecordJsas(raw);
      expect(r.explicit).toEqual([]); expect(r.contextual).toEqual([]); expect(r.unavailable).toBe(0);
      expect(r.contextualRule).toMatch(/does not show the JSA was in use/i);
    }
  });
});

describe("parseRelated / parseRiskReport / parseReviewHistory", () => {
  test("related records", () => {
    const r = m.parseRelated({ findings: [{ id: "f1", title: "Loose rock", severity: "high", status: "open", inspection_id: "n1" }], corrective_actions: [{ id: "c1", finding_id: "f1", status: "open", due_at: "2026-12-30", description: "Scale the face" }],
      incidents: [{ id: "i1", type: "injury", severity: "low", status: "reported" }], inspections: [{ id: "n1", status: "approved", when: "2026-11-10T00:00:00Z" }], contextual_inspections: [{ id: "n2", status: "draft" }] });
    expect(r.findings[0].inspectionId).toBe("n1"); expect(r.correctiveActions[0].findingId).toBe("f1");
    expect(r.contextualInspections.map((x) => x.id)).toEqual(["n2"]);
    expect(m.parseRelated(null)).toEqual({ findings: [], correctiveActions: [], incidents: [], inspections: [], contextualInspections: [] });
  });
  test("the risk report is counts only, with safe defaults", () => {
    const r = m.parseRiskReport({ total: 6, by_risk: { critical: 2, high: 2, medium: 1, low: 1 }, high_critical: { total: 4, approved: 1, pending: 2, returned: 1 },
      by_county: [{ county: "Bomi", total: 4, critical: 1, high: 2, medium: 1, low: 0 }], by_company: [{ organization_id: "o1", name: "AgriLib Mining", total: 4, critical: 1, high: 2, medium: 1, low: 0 }, { total: 1 }],
      by_site: [{ site_id: "s1", name: "Bomi Plant", code: "MGL-1", county: "Bomi", total: 4, critical: 1, high: 2, medium: 1, low: 0 }],
      trend: { grain: "week", points: [{ period: "2026-11-02", total: 3, high_critical: 2 }] }, recurring_hazards: [{ hazard: "fall of ground", jsas: 4, sites: 2, companies: 2, top_risk: "critical" }] });
    expect(r.highCritical).toEqual({ total: 4, approved: 1, pending: 2, returned: 1 });
    expect(r.byCompany[1].label).toBe("Company not recorded");
    expect(r.bySite[0].sub).toBe("MGL-1 · Bomi");
    expect(r.trend.points[0].highCritical).toBe(2);
    expect(Object.keys(r)).not.toContain("rate");
    const empty = m.parseRiskReport(null);
    expect(empty.total).toBe(0); expect(empty.byCounty).toEqual([]); expect(empty.trend.grain).toBe("month");
  });
  test("review history: unknown event names degrade to 'edited'; entries without a time are dropped", () => {
    const h = m.parseReviewHistory([{ at: "2026-11-01T00:00:00Z", by: "A", event: "approved", changes: [{ field: "hazards", before: 1, after: 2, added: ["Flyrock", 3], removed: [] }] }, { at: "2026-11-02T00:00:00Z", event: "weird" }, { event: "approved" }]);
    expect(h.map((e) => e.event)).toEqual(["approved", "edited"]);
    expect(h[0].changes[0].added).toEqual(["Flyrock"]);
    expect(h[1].by).toBe("Unknown");
  });
});

describe("plain-language reference errors", () => {
  test("each refusal from the database becomes a sentence a person can act on", () => {
    expect(m.explainReferenceError(new Error("INVALID: a JSA can only be referenced from a record at the same site"))).toMatch(/same site/);
    expect(m.explainReferenceError(new Error("INVALID: only a submitted JSA can be referenced"))).toMatch(/submitted/);
    expect(m.explainReferenceError(new Error("INVALID: that JSA is not available"))).toMatch(/not available to you/);
    expect(m.explainReferenceError(new Error("new row violates row-level security policy"))).toMatch(/not permitted/);
    expect(m.explainReferenceError(new Error("socket hang up 10.0.0.9"))).not.toContain("10.0.0.9");
  });
  test("screen links use the existing Ministry routes", () => {
    expect(m.inspectionPath("n1")).toBe("/portal/inspections/n1");
    expect(m.incidentPath("i1")).toBe("/portal/incidents/i1");
    expect(m.correctiveActionsPath).toBe("/portal/corrective-actions");
  });
});

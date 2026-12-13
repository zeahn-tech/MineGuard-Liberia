// ---------------------------------------------------------------------------
// OVERSIGHT WORKFLOW — per-company roll-ups for the Ministry's company oversight screen, built only from rows
// that screen already loads (inspection assignments, sites, site requests). Pure functions; `now` is passed in.
// An assignment belongs to the company that owns its site; assignments on sites with no known company are left out
// rather than guessed at.
// ---------------------------------------------------------------------------
import type { InspectionAssignment, SiteRequest } from "./types";
import { isAssignmentOverdue } from "./types";

export interface CompanyAssignmentRow {
  organizationId: string;
  name: string;
  overdue: number;
  open: number;
  completed: number;
}

export interface CompanyRequestRow {
  organizationId: string;
  name: string;
  pending: number;
  mismatch: number;
}

/** Per company: overdue and open-on-time assignments, and how many have been completed. Most overdue first. */
export function assignmentsByCompany(
  assignments: readonly Pick<InspectionAssignment, "siteId" | "status" | "dueAt">[],
  sites: readonly { _id: string; organizationId?: string }[],
  companyNames: ReadonlyMap<string, string>,
  now: number,
): CompanyAssignmentRow[] {
  const orgOfSite = new Map<string, string>();
  for (const s of sites) if (s.organizationId) orgOfSite.set(s._id, s.organizationId);
  const acc = new Map<string, CompanyAssignmentRow>();
  for (const a of assignments) {
    if (a.status === "cancelled") continue;
    const org = orgOfSite.get(a.siteId);
    if (!org) continue;
    let row = acc.get(org);
    if (!row) acc.set(org, (row = { organizationId: org, name: companyNames.get(org) ?? "Company", overdue: 0, open: 0, completed: 0 }));
    if (a.status === "completed") row.completed++;
    else if (isAssignmentOverdue(a, now)) row.overdue++;
    else row.open++;
  }
  return [...acc.values()].sort((a, b) => b.overdue - a.overdue || b.open - a.open || a.name.localeCompare(b.name));
}

/** Per company: site requests waiting for review, and how many of those have a position outside the chosen county. */
export function pendingRequestsByCompany(
  requests: readonly Pick<SiteRequest, "organizationId" | "companyName" | "status" | "positionCheck">[],
): CompanyRequestRow[] {
  const acc = new Map<string, CompanyRequestRow>();
  for (const r of requests) {
    if (r.status !== "pending") continue;
    let row = acc.get(r.organizationId);
    if (!row) acc.set(r.organizationId, (row = { organizationId: r.organizationId, name: r.companyName, pending: 0, mismatch: 0 }));
    row.pending++;
    if (r.positionCheck === "mismatch") row.mismatch++;
  }
  return [...acc.values()].sort((a, b) => b.pending - a.pending || b.mismatch - a.mismatch || a.name.localeCompare(b.name));
}

export interface CompanyAlertRow { organizationId: string; name: string; active: number; critical: number }

/** Per company: emergency alerts that are active right now, and how many of those are critical. Most critical first. */
export function activeAlertsByCompany(
  alerts: readonly { site_id: string; status: string; severity: string }[],
  sites: readonly { _id: string; organizationId?: string }[],
  companyNames: ReadonlyMap<string, string>,
): CompanyAlertRow[] {
  const orgOfSite = new Map<string, string>();
  for (const s of sites) if (s.organizationId) orgOfSite.set(s._id, s.organizationId);
  const acc = new Map<string, CompanyAlertRow>();
  for (const a of alerts) {
    if (a.status !== "active") continue;
    const org = orgOfSite.get(a.site_id);
    if (!org) continue;
    let row = acc.get(org);
    if (!row) acc.set(org, (row = { organizationId: org, name: companyNames.get(org) ?? "Company", active: 0, critical: 0 }));
    row.active++;
    if (a.severity === "critical") row.critical++;
  }
  return [...acc.values()].sort((a, b) => b.critical - a.critical || b.active - a.active || a.name.localeCompare(b.name));
}

export interface CompanyJsaRow { organizationId: string; name: string; awaiting: number; rejected: number }

/** Per company: JSAs submitted and waiting for a decision, and how many were rejected. Most waiting first. */
export function jsaReviewByCompany(
  jsas: readonly { site_id: string; status: string }[],
  sites: readonly { _id: string; organizationId?: string }[],
  companyNames: ReadonlyMap<string, string>,
): CompanyJsaRow[] {
  const orgOfSite = new Map<string, string>();
  for (const s of sites) if (s.organizationId) orgOfSite.set(s._id, s.organizationId);
  const acc = new Map<string, CompanyJsaRow>();
  for (const j of jsas) {
    if (j.status !== "submitted" && j.status !== "rejected") continue;
    const org = orgOfSite.get(j.site_id);
    if (!org) continue;
    let row = acc.get(org);
    if (!row) acc.set(org, (row = { organizationId: org, name: companyNames.get(org) ?? "Company", awaiting: 0, rejected: 0 }));
    if (j.status === "submitted") row.awaiting++;
    else row.rejected++;
  }
  return [...acc.values()].sort((a, b) => b.awaiting - a.awaiting || b.rejected - a.rejected || a.name.localeCompare(b.name));
}

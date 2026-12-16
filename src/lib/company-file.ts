// ---------------------------------------------------------------------------
// COMPANY FILE — the Ministry's one-glance compliance snapshot for ONE company, derived from data the
// Ministry administrator already reads (corrective actions and incidents, scoped by RLS). Pure functions so
// the numbers are unit-tested; nothing here fetches, writes or widens access.
// "Open" means not yet verified or closed: open, in progress, submitted for review, or escalated.
// ---------------------------------------------------------------------------
import type { CorrectiveAction, Incident } from "@/lib/types";

const DAY = 24 * 60 * 60 * 1000;
const OPEN_ACTION: ReadonlySet<CorrectiveAction["status"]> = new Set(["open", "in_progress", "submitted", "escalated"]);

export type CompanyFileAction = Pick<CorrectiveAction, "_id" | "siteId" | "description" | "status" | "dueAt"> & { siteName?: string };
export type CompanyFileIncident = Pick<Incident, "_id" | "siteId" | "type" | "severity" | "status" | "occurredAt"> & { siteName?: string };

export interface CompanyFileSummary {
  openActions: number;
  overdueActions: number;
  escalatedActions: number;
  openIncidents: number;
  incidentsLast90Days: number;
  /** The most overdue open actions first (then soonest due), capped for a phone screen. */
  attention: CompanyFileAction[];
}

export function summariseCompanyFile(
  siteIds: ReadonlySet<string>,
  actions: readonly CompanyFileAction[],
  incidents: readonly CompanyFileIncident[],
  now: number,
  attentionLimit = 5,
): CompanyFileSummary {
  const open = actions.filter((a) => siteIds.has(a.siteId) && OPEN_ACTION.has(a.status));
  const overdue = open.filter((a) => a.dueAt < now && a.status !== "submitted");
  const mineIncidents = incidents.filter((i) => siteIds.has(i.siteId));
  return {
    openActions: open.length,
    overdueActions: overdue.length,
    escalatedActions: open.filter((a) => a.status === "escalated").length,
    openIncidents: mineIncidents.filter((i) => i.status !== "closed").length,
    incidentsLast90Days: mineIncidents.filter((i) => i.occurredAt >= now - 90 * DAY && i.occurredAt <= now).length,
    attention: [...open].sort((a, b) => a.dueAt - b.dueAt).slice(0, attentionLimit),
  };
}

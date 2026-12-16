// ---------------------------------------------------------------------------
// CORRECTIVE-ACTION PACK — the printable one-site record of every corrective action: what was found, what was
// asked, who has to do it by when, and where it stands. Pure ordering and counting; the data is the caller's
// own already-authorised corrective-action feed (nothing here fetches or widens access).
// Order: work still open first (most overdue at the top), then verified/closed, newest first.
// ---------------------------------------------------------------------------
import type { ComplianceListRow } from "@/lib/backend";

const OPEN = new Set<ComplianceListRow["status"]>(["open", "in_progress", "submitted", "escalated"]);

export interface ActionPack {
  total: number;
  open: number;
  /** Open and past due, not counting actions already submitted for the Ministry's review. */
  overdue: number;
  escalated: number;
  closed: number;
  rows: ComplianceListRow[];
}

export function buildActionPack(rows: readonly ComplianceListRow[], siteId: string, now: number): ActionPack {
  const mine = rows.filter((r) => r.siteId === siteId);
  const open = mine.filter((r) => OPEN.has(r.status)).sort((a, b) => a.dueAt - b.dueAt);
  const done = mine.filter((r) => !OPEN.has(r.status)).sort((a, b) => (b.closedAt ?? b.createdAt) - (a.closedAt ?? a.createdAt));
  return {
    total: mine.length,
    open: open.length,
    overdue: open.filter((r) => r.dueAt < now && r.status !== "submitted").length,
    escalated: open.filter((r) => r.status === "escalated").length,
    closed: done.length,
    rows: [...open, ...done],
  };
}

// ---------------------------------------------------------------------------
// General push notification settings (client side). The server owns the rules (migrations 0063/0064/0072); this file only
// lists the fifteen approved categories with plain-language copy, reads/writes the signed-in person's choices, and turns
// server refusals into messages a person can act on. Browser permission is NEVER requested here: that only happens
// from an explicit button press (enablePush in ./emergency.ts, which shares the device's one subscription).
// ---------------------------------------------------------------------------
import { backendError, supabase } from "./supabase";

/** developersOnly categories are listed in settings only for developer accounts (the database decides who receives them). */
/** exportsOnly categories are listed only for accounts that may schedule an export (the database decides who receives them). */
/** companyOnly categories are listed only for company accounts (the database decides who receives them). */
export interface PushCategoryInfo { id: string; label: string; help: string; developersOnly?: boolean; exportsOnly?: boolean; companyOnly?: boolean }

/** Must equal public.mg_push_categories() — a test compares the two. Sensitive information is deliberately not here. */
export const PUSH_CATEGORIES: readonly PushCategoryInfo[] = [
  { id: "company_invitation", label: "Company invitations", help: "Someone has invited you to join a company, or accepted an invitation you sent." },
  { id: "company_join_request", label: "Join requests", help: "A person has asked to join a company you administer." },
  { id: "join_decision", label: "Join request decisions", help: "Your request to join a company was approved or declined." },
  { id: "membership_decision", label: "Membership changes", help: "Your company membership was suspended, restored or ended." },
  { id: "role_change", label: "Role changes", help: "Your role or site assignment in a company changed, or a worker was moved at a site you manage." },
  { id: "company_status", label: "Company status changes", help: "The status of a company you work with changed." },
  { id: "site_status", label: "Site status changes", help: "The status of a site you work with changed." },
  { id: "ca_deadline", label: "Corrective-action deadlines", help: "A corrective action is due soon or overdue." },
  { id: "ca_decision", label: "Corrective-action decisions", help: "A corrective action was accepted, rejected or closed." },
  { id: "inspection_assignment", label: "New inspection assignments", help: "An administrator or supervisor assigned you an inspection." },
  { id: "inspection_decision", label: "Inspection approved or rejected", help: "A reviewer approved or rejected an inspection you recorded. On by default; a rejection also opens a revision for you." },
  { id: "ministry_notice", label: "Ministry notices", help: "The Ministry sent a notice to company administrators." },
  { id: "help_ticket", label: "New problem reports", help: "Someone sent a problem report. For the app's developers; on by default for them.", developersOnly: true },
  { id: "export_ready", label: "Scheduled exports ready", help: "A scheduled export you chose to receive in the app is ready to download. For Ministry staff who schedule exports; on by default when you choose in-app delivery.", exportsOnly: true },
  { id: "jsa_review", label: "Job safety analysis reviews", help: "A job safety analysis is waiting for your review, or one you prepared was approved or returned for changes. For company accounts. The notification never shows the JSA itself.", companyOnly: true },
];

export type PushPrefs = Record<string, boolean>;

export async function getPushPrefs(): Promise<PushPrefs> {
  const { data, error } = await supabase.rpc("mg_push_prefs_get");
  if (error) throw backendError(error);
  const raw = (data ?? {}) as Record<string, unknown>;
  const out: PushPrefs = {};
  for (const c of PUSH_CATEGORIES) out[c.id] = raw[c.id] === true; // anything not explicitly true is off
  return out;
}

/** The categories this account may have (migration 0118: the database decides). null = the database does not offer the list yet
 *  (an older deployment), so the screen falls back to the role-name rules on each category. */
export async function getAvailablePushCategories(): Promise<string[] | null> {
  const { data, error } = await supabase.rpc("mg_push_categories_mine");
  if (error || !Array.isArray(data)) return null;
  return data.filter((v): v is string => typeof v === "string");
}

export async function setPushPref(category: string, enabled: boolean): Promise<void> {
  if (!PUSH_CATEGORIES.some((c) => c.id === category)) throw new Error("Unknown notification type.");
  const { error } = await supabase.rpc("mg_push_prefs_set", { p_prefs: { [category]: enabled } });
  if (error) throw backendError(error);
}

/** A message a person can act on. Never exposes raw database text. */
export function describePushError(e: unknown): string {
  const m = e instanceof Error ? e.message : String(e ?? "");
  if (/guest sessions/i.test(m)) return "Notification settings are not available for guest sessions. Create an account to use them.";
  if (/not available for your role/i.test(m)) return "This notification type is not available for your role.";
  if (/restricted/i.test(m)) return "This account is restricted, so notifications cannot be changed.";
  if (/push service is not supported/i.test(m)) return "This browser's notification service is not supported. Try a current version of Chrome, Edge, Firefox or Safari.";
  if (/UNAUTHENTICATED|sign in required|JWT/i.test(m)) return "Please sign in again to change notification settings.";
  if (/Incomplete push subscription/i.test(m)) return "Your browser did not finish registering this device. Please try again.";
  if (/network|fetch|offline|Failed to/i.test(m)) return "You appear to be offline. Check your connection and try again.";
  return "Could not save that change. Please try again.";
}

import { HELP_CATEGORIES, type HelpCategory } from "@/lib/backend";

export const HELP_SUMMARY_MIN = 5;
export const HELP_SUMMARY_MAX = 120;
export const HELP_DESCRIPTION_MIN = 10;
export const HELP_DESCRIPTION_MAX = 2000;

export type HelpTicketDraft = {
  name: string;
  email: string;
  summary: string;
  description: string;
  category: string;
};
export type HelpTicketProblems = Partial<Record<keyof HelpTicketDraft, string>>;

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** Why the "Report a problem" form cannot be sent yet. Empty object = ready. Mirrors mg_submit_help_ticket (0105). */
export function helpTicketProblems(d: HelpTicketDraft): HelpTicketProblems {
  const p: HelpTicketProblems = {};
  const name = d.name.trim();
  const email = d.email.trim();
  const summary = d.summary.trim();
  const desc = d.description.trim();
  if (!name) p.name = "Enter your name.";
  else if (name.length > 120) p.name = "Use at most 120 characters.";
  if (!email) p.email = "Enter your email address.";
  else if (email.length > 254 || !EMAIL.test(email)) p.email = "Enter a valid email address, like name@example.com.";
  if (summary.length < HELP_SUMMARY_MIN) p.summary = `Use at least ${HELP_SUMMARY_MIN} characters.`;
  else if (summary.length > HELP_SUMMARY_MAX) p.summary = `Use at most ${HELP_SUMMARY_MAX} characters.`;
  if (desc.length < HELP_DESCRIPTION_MIN) p.description = `Use at least ${HELP_DESCRIPTION_MIN} characters.`;
  else if (desc.length > HELP_DESCRIPTION_MAX) p.description = `Use at most ${HELP_DESCRIPTION_MAX} characters.`;
  if (!HELP_CATEGORIES.some((c) => c.value === d.category)) p.category = "Choose a category.";
  return p;
}

export const helpCategoryLabel = (c: HelpCategory | undefined): string | undefined =>
  HELP_CATEGORIES.find((x) => x.value === c)?.label;

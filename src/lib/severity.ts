// One place for how severity / urgency and report status are coloured, so the same word always
// looks the same everywhere in the app. Critical is red, High is orange, Medium is amber, Low is neutral.
export type Level = "low" | "medium" | "high" | "critical";

const LEVEL_CLASS: Record<Level, string> = {
  critical: "border-red-700 bg-red-600 text-white",
  high: "border-orange-500/60 bg-orange-500/15 text-orange-800 dark:text-orange-300",
  medium: "border-amber-500/60 bg-amber-500/15 text-amber-800 dark:text-amber-300",
  low: "border-border bg-muted text-muted-foreground",
};

/** Classes for a severity/urgency chip. Unknown values fall back to the neutral (low) look. */
export function levelChipClass(level: string | null | undefined): string {
  return LEVEL_CLASS[(level ?? "").toLowerCase() as Level] ?? LEVEL_CLASS.low;
}

/** Text-only colour for severity shown as plain text (tables, headings). */
export function levelTextClass(level: string | null | undefined): string {
  switch ((level ?? "").toLowerCase()) {
    case "critical": return "text-red-600 dark:text-red-400";
    case "high": return "text-orange-700 dark:text-orange-300";
    case "medium": return "text-amber-700 dark:text-amber-400";
    default: return "text-muted-foreground";
  }
}

const STATUS_CLASS: Record<string, string> = {
  received: "border-sky-500/60 bg-sky-500/15 text-sky-800 dark:text-sky-300",
  triage: "border-amber-500/60 bg-amber-500/15 text-amber-800 dark:text-amber-300",
  investigating: "border-violet-500/60 bg-violet-500/15 text-violet-800 dark:text-violet-300",
  action_taken: "border-emerald-600/60 bg-emerald-500/15 text-emerald-800 dark:text-emerald-300",
  action_assigned: "border-emerald-600/60 bg-emerald-500/15 text-emerald-800 dark:text-emerald-300",
  follow_up: "border-teal-600/60 bg-teal-500/15 text-teal-800 dark:text-teal-300",
  closed: "border-border bg-muted text-muted-foreground",
};

/** Classes for a report-status chip (Received, In triage, Under review, Action taken, Closed…). */
export function statusChipClass(status: string): string {
  return STATUS_CLASS[status] ?? "border-border bg-background text-foreground";
}

/** Shared shape for every chip: small, uppercase, normal weight (never bold). */
export const CHIP_BASE = "rounded border px-2 py-0.5 text-[11px] font-normal uppercase tracking-wide";

export const NO_JSA_REASONS = [
  { id: "no_jsa_existed", label: "No JSA existed for this work" },
  { id: "task_not_covered", label: "The task was not covered by a JSA" },
  { id: "emergency_or_unplanned", label: "Emergency or unplanned work" },
  { id: "not_work_related", label: "Not work related" },
] as const;

export function declarationArgs(v: string | undefined): { jsaId?: string; jsaNotApplicableReason?: string } {
  if (v?.startsWith("jsa:")) return { jsaId: v.slice(4) };
  if (v?.startsWith("none:")) return { jsaNotApplicableReason: v.slice(5) };
  return {};
}

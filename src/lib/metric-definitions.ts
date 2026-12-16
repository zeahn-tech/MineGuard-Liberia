// The written definition of each headline figure. Shown to users and kept with
// docs/32_METRIC_DEFINITIONS.MD; change both when a rule changes.
export const METRIC_DEFINITIONS = {
  openFindings: ["Open findings", "Findings that are open or acknowledged. Resolved and verified findings are not counted."],
  openActions: ["Open and overdue corrective actions", "Open means not yet verified or closed, including answers awaiting verification. Overdue means open and past the deadline. Exception: the company file and corrective-action pack do not count an answer awaiting Ministry review as overdue."],
  deaths: ["Deaths", "People reported killed, on any type of incident. An incident filed as a fatality with no number counts as one. Reports are not independently verified."],
  coverage: ["Inspection coverage", "Sites with at least one approved inspection, as a share of all sites."],
  envAlerts: ["Environmental alerts", "Unresolved observations that are measured or verified."],
  risk: ["Risk indicator", "Points from recorded findings, actions, incidents and alerts. Decision support only, not a verdict."],
  incidents: ["Incidents", "Every incident report, near misses included, dated by when it happened (UTC)."],
  periods: ["Periods", "Weeks start on Monday. A first bar marked (part) began before the chosen period."],
} as const;

export type MetricKey = keyof typeof METRIC_DEFINITIONS;

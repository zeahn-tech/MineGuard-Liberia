# Dashboard figure definitions

Mirrors `src/lib/metric-definitions.ts`. SQL: migration 0110. Times are UTC (Liberia local time).

- **Open findings.** Findings that are open or acknowledged. Resolved and verified findings are not counted.
- **Open and overdue corrective actions.** Open means not yet verified or closed, including answers awaiting verification. Overdue means open and past the deadline. Exception: the company file and corrective-action pack do not count an answer awaiting Ministry review as overdue.
- **Deaths.** People reported killed, on any type of incident. An incident filed as a fatality with no number counts as one. Reports are not independently verified.
- **Inspection coverage.** Sites with at least one approved inspection, as a share of all sites.
- **Environmental alerts.** Unresolved observations that are measured or verified.
- **Risk indicator.** Points from recorded findings, actions, incidents and alerts. Decision support only, not a verdict.
- **Incidents.** Every incident report, near misses included, dated by when it happened (UTC).
- **Periods.** Weeks start on Monday. A first bar marked (part) began before the chosen period.

## Not yet done

- Company analytics and workflow charts still count rows in the browser (complete, paged reads). Move them to database summaries before national-scale rollout.
- The national trends chart has fixed windows (30 days, 12 weeks, 12 months).

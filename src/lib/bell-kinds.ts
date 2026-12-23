/** Kinds of database-created notification that the bell shows. */
const KINDS = ["ministry_notice", "help_ticket", "export_ready", "inspection_assignment", "inspection_decision", "jsa_review"];
export const isBellKind = (kind: string) => kind.startsWith("org_") || KINDS.includes(kind);

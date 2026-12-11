// ---------------------------------------------------------------------------
// WHO MAY ADD EVIDENCE OR FINDINGS TO AN INSPECTION, AND WHEN
//
// An inspection is a record. Once it has gone to review, what is on it must not
// quietly change. The same rules are enforced in three places: this module (the
// UI and the data layer) and migration 0091 (the database, which is the real
// boundary). Keep them in step.
//
//   Evidence that is PART OF THE SUBMISSION is always accepted from the
//   inspector who owns it: photos taken for the checklist upload AFTER the
//   inspection reaches the server (offline first), so "captured before the
//   inspection was submitted" is how the original files are told apart from
//   later additions. submittedAt is stamped when the inspection reaches the
//   server and capturedAt when the file was chosen on the device.
//
//   A LATER ADDITION is governed by status and role:
//     draft / rejected : the owning inspector, supervisors, administrators
//     under review     : supervisors, administrators (the reviewers)
//     approved         : administrators only, recorded as an ADDENDUM
//   Everyone else (other inspectors, company operators) cannot add to it.
// ---------------------------------------------------------------------------

export type GovernedInspection = {
  status: string;
  inspectorId?: string;
  submittedAt?: number | null;
  reviewedAt?: number | null;
};

export type GovernanceActor = { uid?: string | null; role?: string | null };

export type AttachDecision = {
  allowed: boolean;
  /** Allowed only as an addendum to an approved inspection. */
  addendum: boolean;
};

/** Was the file captured before the inspection reached review? */
export function capturedBeforeSubmission(
  capturedAt: number | null | undefined,
  inspection: GovernedInspection,
): boolean {
  return (
    capturedAt != null &&
    inspection.submittedAt != null &&
    capturedAt <= inspection.submittedAt
  );
}

export function mayAttachToInspection(
  actor: GovernanceActor,
  inspection: GovernedInspection,
  capturedAt?: number | null,
): AttachDecision {
  const approved = inspection.status === "approved";
  if (actor.role === "admin") return { allowed: true, addendum: approved };
  if (actor.role === "supervisor") return { allowed: !approved, addendum: false };
  if (actor.role === "inspector" && actor.uid && actor.uid === inspection.inspectorId) {
    // Part of the original submission: always accepted from its inspector.
    if (capturedBeforeSubmission(capturedAt, inspection))
      return { allowed: true, addendum: false };
    const open = inspection.status === "draft" || inspection.status === "rejected";
    return { allowed: open, addendum: false };
  }
  return { allowed: false, addendum: false };
}

/** Findings: reviewers any time; an inspector until the inspection is approved. */
export function mayRecordFinding(
  role: string | null | undefined,
  inspection: GovernedInspection,
): boolean {
  if (role === "admin" || role === "supervisor") return true;
  if (role === "inspector") return inspection.status !== "approved";
  return false;
}

export type Timing = "after_submission" | "after_approval" | null;

/** Label for a file or finding added after the record was closed off. `at` is
 *  the file's capture time (or a finding's creation time). Unknown = no label. */
export function timingAgainstInspection(
  at: number | null | undefined,
  inspection: GovernedInspection,
): Timing {
  if (at == null) return null;
  if (inspection.status === "approved" && inspection.reviewedAt != null && at > inspection.reviewedAt)
    return "after_approval";
  if (inspection.submittedAt != null && at > inspection.submittedAt) return "after_submission";
  return null;
}

export const TIMING_LABEL: Record<Exclude<Timing, null>, string> = {
  after_submission: "Added after submission",
  after_approval: "Added after approval",
};

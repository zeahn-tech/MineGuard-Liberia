// Rules for the "Assign platform role" dialog, kept apart from the screen so they can be tested.
// The database stays the authority (admin only, developer accounts protected, registrar forced national);
// these checks only stop a request that would succeed but leave the person with no access, or lock the admin out.
import { COUNTIES } from "./counties";

export type AssignableRole = "admin" | "supervisor" | "inspector" | "registrar";
/** "Site" is deliberately absent: a Ministry account gets sites through assignments, which this dialog cannot make. */
export type AssignableScope = "national" | "county";

export interface RoleAssignmentInput {
  email: string;
  role: string;
  scope: string;
  county: string;
  /** The signed-in administrator's own email. */
  selfEmail?: string | null;
}

export interface RoleAssignmentCheck {
  /** Trimmed, lower-case. */
  email: string;
  scope: AssignableScope;
  county: string | undefined;
  problems: { email?: string; county?: string; self?: string };
  ok: boolean;
}

const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function checkRoleAssignment(i: RoleAssignmentInput): RoleAssignmentCheck {
  const email = i.email.trim().toLowerCase();
  const national = i.role === "registrar" || i.scope !== "county";
  const scope: AssignableScope = national ? "national" : "county";
  const problems: RoleAssignmentCheck["problems"] = {};
  if (!email) problems.email = "Enter the person's email.";
  else if (!EMAIL_SHAPE.test(email)) problems.email = "That does not look like an email address.";
  let county: string | undefined;
  if (scope === "county") {
    const match = COUNTIES.find((c) => c.toLowerCase() === i.county.trim().toLowerCase());
    if (!match) problems.county = "Choose the county this person will cover.";
    else county = match;
  }
  const me = (i.selfEmail ?? "").trim().toLowerCase();
  if (me && email === me && i.role !== "admin") {
    problems.self = "You cannot lower your own access. Ask another administrator to change your role.";
  }
  return { email, scope, county, problems, ok: Object.keys(problems).length === 0 };
}

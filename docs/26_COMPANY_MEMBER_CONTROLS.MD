# Company member controls — suspend, remove, block (migration 0054)

Screen: **Operate → Team** (company administrators only).

| Action | Effect | Reversible | Reason |
|---|---|---|---|
| **Suspend** | Access stops at once. Membership and site assignments are kept. | Yes — *Reinstate* | Required (5–500 chars) |
| **Remove** | Membership ends, site assignments are revoked, access stops. Works on active and suspended members. They can be invited again. | By re-inviting | Optional |
| **Remove and block** | Remove, plus a standing block: cannot request to join, be invited, accept an old invitation, be imported or be reinstated. Pending invitations to them are cancelled. | *Unblock* lifts the barrier only; access is **not** restored — they must be invited or approved again. | Required |

## Rules (enforced in the database, mirrored in the UI)
- Authorized by `mg_can_manage_company(org)`: an active administrator of the **same approved** company, or the Ministry. No cross-company reach.
- Never against yourself; never against a company administrator unless the Ministry.
- The reason is visible to company administrators only and is written to the audit trail (`mg_audit_row`). The affected person is notified **that** their access changed, never **why**.
- The block is enforced by triggers on `organization_members` and `organization_invitations`, so every existing and future path is covered. The bulk-import check reports a blocked address as an error row.
- Suspension clears `profiles.role`, `organization_id` **and** `operator_name` (the `profiles_org` trigger would otherwise re-derive the binding from the name). Reinstatement re-binds explicitly and refuses if the person has since joined another company.

## Screen additions
Search by name/email, filter by role and status, per-row actions menu, suspension note (when/by whom/why), *Blocked people* list with *Unblock*.

## Deployment
Apply `0055_company_member_discipline.sql` **before** the frontend. Until then the screen falls back to the old list (no suspended members, no block list).

## Known limits
- A suspension has no automatic end date; an administrator must reinstate.
- Account deletion (0039) revokes only pending/active memberships; a suspended membership of a deleted account is cleaned up by its existing delete step.

## Who may remove whom (migration 0085)

| Actor | Company's ordinary staff | Company administrators | Ministry workers' accounts (admin, supervisor, inspector, registrar) | Developer accounts |
|---|---|---|---|---|
| The company's own administrator | suspend / reinstate / remove / block | no | no | no |
| Ministry administrator | **no** (oversight stays read and administer, not removal) | suspend / reinstate / remove / block | remove accounts | never visible, never removable |
| Developer (allowlisted, verified email, active) | yes | yes | yes | yes |

* A developer is a row in `platform_developers` (keyed by user id, written only by `supabase/maintenance/grant_developer.sql`, audited). It passes `mg_has_permission` and `mg_is_admin`; it does **not** open a confidential worker-voice identity.
* The Ministry's account search and removal (`mg_admin_user_directory`, `mg_admin_account_deletion_blockers`, `mg_admin_prepare_account_deletion`) is limited to Ministry roles (admin, supervisor, inspector, registrar).
* Rollback: `supabase/maintenance/rollback_0085_developer_role.sql`. Revoke one developer: `revoke_developer.sql`.
* Site assignment (0086): `mg_assign_member_site`, `mg_unassign_member_site` and `mg_move_member_site` are for the company's own administrator, an assigned site manager (workers of their own site) and developers. The Ministry reads rosters and impact only. `site_assignments` has no client INSERT / UPDATE / DELETE (policies dropped, privileges revoked): every write is a definer function.
* Developer profiles (0086): `mg_guard_profile_update` and `provision_user_by_email` refuse any change to a developer's profile from a non-developer (`mg_can_edit_profile`).
* Rollback: `supabase/maintenance/rollback_0086_site_scope_and_developer_profile_guard.sql`.
* Join requests (0087): approving or rejecting a company's join request, changing a member's role and inviting a worker are the company's **own** administrator's acts (a developer excepted). The Ministry reads pending requests only. A company administrator acts on their own company only (pinned by tests). Ministry staff are added by an administrator through "Assign platform role"; there is no separate Ministry join-request queue.
* Rollback: `supabase/maintenance/rollback_0087_company_join_requests.sql`.

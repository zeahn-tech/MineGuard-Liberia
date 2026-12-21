# Notification categories are targeted by role in the database (migration 0118)

Origin: a read-only audit (2026-12-21) asked why people received notifications that belong to another role.

## Rule of this design

A notification reaches a person only if **(1)** it was addressed to them by a database function that selected them by role or
relationship, **and** **(2)** the database still agrees at queue time and at delivery time that their role may have that category.
The screen only mirrors the database (`mg_push_categories_mine`); it never decides who is eligible.

## Who may have each category (`mg_push_category_eligible`)

| Category | Eligible |
| --- | --- |
| company_invitation, join_decision, inspection_assignment, inspection_decision | any signed-in account (delivery then checks the specific invitation, request, assignment or inspection) |
| membership_decision, role_change | anyone who holds or held a company membership |
| company_join_request, company_status, site_status, ministry_notice | active company administrators |
| ca_deadline, ca_decision | active company administrators, site managers and safety officers of an approved company (the roles of migration 0046), a legacy single-account operator, and Ministry staff (admin, supervisor, inspector) |
| help_ticket | active platform developers with a confirmed email |
| export_ready | accounts allowed to schedule an export (`mg_export_report_allowed`) |

Company workers, company supervisors and onboarding officers are **not** eligible for corrective-action notices: they can read the
action but cannot act on it.

## What the migration enforces

- Settings: `mg_push_prefs_get` reports a category the person may not have as off; `mg_push_prefs_set` refuses to turn one on.
- Queue: `mg_push_enqueue` queues nothing for an ineligible person.
- Delivery: `mg_push_audience_ok` checks eligibility first and is **deny by default**: every kind has an explicit rule.
- Derived notifications: `mg_notifications_sync` is allow-listed (`ca_deadline`, `ca_decision`, `report_status`) and role-checked;
  other kinds are dropped and counted as `rejected`. Stored deadlines a person is no longer eligible for are resolved.
- `public.notifications` no longer accepts client INSERT; database functions (`mg_notify` and friends) write it.

## Adding a category later

1. Add it to `mg_push_categories()`, `mg_push_category_for`, the constraints, and `PUSH_CATEGORIES` (a test compares the two lists).
2. Add its `when` arm to `mg_push_category_eligible` **and** an explicit arm to `mg_push_audience_ok`. A category with no arm is
   refused, by design.
3. Add the role cases to `tests/notification-role-targeting-0118.test.ts`.

## Not changed here (decisions left open)

- Corrective-action deadlines are still derived in the browser and stored through `mg_notifications_sync`. A server-side sweep (as for
  licence expiry) would remove the browser from the path, but needs a scheduler decision.
- Worker/Ministry Voice notices keep their own design and are not listed in the bell.
- Licence and grace-period notices stay in-app only.

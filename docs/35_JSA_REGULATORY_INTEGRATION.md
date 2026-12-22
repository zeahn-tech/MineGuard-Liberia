# 35 · JSA regulatory integration (Phase 3)

Migration `0119_jsa_regulatory_integration.sql`. Rollback: `supabase/maintenance/rollback_0119_jsa_regulatory_integration.sql`.
Not applied to any environment by the pull request that adds it.

## 1. What the audit found, and what is true now

Rechecked against `main` (`cf87a0e`) and the production schema before any work.

| Audit gap | Status on main | What this change does |
|---|---|---|
| JSA not linked to inspections | Still true. No JSA column or table links existed. | Explicit link through findings; same-site-same-day context shown separately and labelled. |
| JSA not linked to incidents | Still true. Incidents stand alone. | Optional `incidents.jsa_id`. |
| JSA not linked to corrective actions | Still true. Corrective actions belong to findings only. | No new link. JSA → finding → corrective action is navigable. The corrective-action workflow is untouched. |
| JSA submit/review notifications missing | Still true (no `notifications` rows were written for JSA). | Three events through the existing notifications table. |
| Risk filtering / geographic risk reporting incomplete | Partly done by the register (risk filter, risk chart). | Risk monitoring panel: county, company, site, trend, high/critical approval status, recurring hazards. |
| Historical review information incomplete | Partly done (`mg_jsa_history`: event + note). | Reviewer identity, dates, outcome, comment, previous and revised values. |

## 2. Existing architecture reused (nothing duplicated)

* `notifications` table, its `(user_id, source_key)` uniqueness, and the `mg_notify()` helper (best-effort, de-duplicated, history kept).
* The register's scope and filter functions (`mg_jsa_register_args`, `mg_jsa_risk_rank`, `mg_can_access_site_row`, the `jsa.read` permission) and its UI.
* `mg_can_review_jsa` rule for who reviews (company administrator; site manager, safety officer or supervisor assigned to the site), and `mg_jsa_auto_approves` for the self-approval mechanism.
* Row-level security of every table involved. The lookups are `SECURITY INVOKER`, so each row is filtered by its own table's policy (company isolation, Ministry geographic scope, the Registrar's exclusion, the 0116 second-factor rule).
* `audit_log` and its geographic policy from 0114. The review history reads it as the caller.

## 3. New relationships (all explicit, all optional)

* `findings.jsa_id` and `incidents.jsa_id`: nullable, `on delete set null`, partial indexes.
* A `BEFORE INSERT OR UPDATE OF jsa_id` trigger (`SECURITY INVOKER`) refuses a reference unless the JSA is **readable by the writer**, at the **same site**, and **not a draft**.
* Who may set or clear a reference: whoever can already insert or update that finding or incident under the existing policies. No new write authority was created.
* **Inspection ↔ JSA**: *explicit* = JSAs referenced by the inspection's findings. *Contextual* = same site and the JSA job date equals the inspection date (UTC). The screen and the API label contextual results "does not show the JSA was in use during the inspection". Contextual results are limited to 20.
* **Incident ↔ JSA**: a reference records relevance only. The screen says it is not a finding of cause or responsibility.
* **JSA ↔ corrective action**: through the finding. Corrective-action ownership, due dates, evidence and completion remain in the existing corrective-action screens; the JSA view only links to them.
* Incidents have no corrective-action link in the existing model, so none is shown. (Product decision D8.)

## 4. Notifications

| Event | Recipients | Not sent when |
|---|---|---|
| JSA submitted for review | The company's eligible reviewers (same rule as `mg_can_review_jsa`), **never the preparer** | The submission is approved automatically (company administrator, site manager, safety officer): there is nothing to review. Suspended or removed members. Other companies. |
| JSA approved by a reviewer | The preparer | Automatic approvals. |
| JSA returned for changes | The preparer | |

* In-app only (`notifications.kind = 'jsa_review'`, link `/operate/jsa`). Titles and bodies carry the site name only: no task text, hazards or reviewer comment. The reviewer's explanation is read on the JSA itself, by the preparer who is entitled to it.
* One notification per person per event (`source_key = jsa:<event>:<jsa id>:<row version>`): retries and repeated updates cannot duplicate; a resubmission is a new event and notifies again. History is the `notifications` table itself (read and dismissed times).
* A failure inside the notification code raises a warning and never blocks the JSA workflow.
* Ministry staff are **not** notified of company submissions: no approved regulatory workflow requires it.
* **Push is not added.** In-app notifications have no preference toggle; push notifications do. Adding a JSA push category means replacing six shared push functions and constraints (as 0113 did for exports). That is a change to the shared pipeline and needs your approval (D6). Until then, existing push categories and the enqueue trigger are unchanged (tested).
* "JSA requires attention" (event D) is **not implemented**: no existing workflow defines it (D7).

## 5. Risk monitoring

`mg_jsa_risk_report(filters)` runs as the caller (row-level security decides what is counted) with the same filters as the register, so the monitor and the list always describe the same JSAs. It counts submitted JSAs only (drafts are excluded, as in the register) by each JSA's highest-rated hazard.

Provides: by risk level; high/critical approved vs awaiting vs returned; by county, company and site (top 15); trend by week (ranges up to 121 days) or month; recurring hazards (hazard wording that appears in two or more JSAs, with distinct site and company counts).

Limits, stated on screen: these are counts of JSAs, **not incident rates or safety-performance measures** (there is no hours-worked denominator, and larger companies have more JSAs). A share is only the share of the JSAs in the same row. Recurring hazards are matched on the wording entered (case and spacing ignored); the same hazard worded differently counts separately. The date range in force is shown.

## 6. Review history

`mg_jsa_review_history(jsa)` reads the audit log **as the caller**, so the 0114 geographic policy applies; it only adds a name-resolving helper (`mg_jsa_actor_names`, `SECURITY DEFINER`) that returns display names only for people who acted on that JSA, only to Ministry staff with scope over its site; email addresses are never returned. Shows event, who, when, the reviewer comment, and for edits the previous and revised values (text fields in full up to 300 characters; hazards as counts with added and removed names). The audit log is not written, and no policy on it was changed.

## 7. Decisions that need authorization (not invented here)

| # | Decision | Current behaviour preserved |
|---|---|---|
| D1 | Should Ministry see company **drafts**? | The register shows submitted JSAs only. Table policy still allows drafts to Ministry roles. New links and reports exclude drafts. |
| D2 | Must **every** JSA get independent approval? | Self-approval for company administrators, site managers and safety officers is unchanged. Notifications follow it. |
| D3 | Which work activities legally require a JSA? | No rule added. Nothing reports a "missing" JSA. |
| D4 | Are JSA attachments mandatory? | No attachment feature added. |
| D5 | Must every incident reference a JSA? | No. The reference is optional; the incident screen says so. |
| D6 | Add a **push** category for JSA events? | Not added (§4). |
| D7 | What is "JSA requires attention" and who is told? | Not implemented. |
| D8 | Should incidents link to corrective actions? | Existing model unchanged. |
| D9 | Should company users see the inspections/findings linked to their JSA? | The lookups work for any reader, but only the Ministry register shows them. The company JSA page is unchanged. |
| D10 | Contextual window: same day only, or ± N days? | Same day (UTC). |

## 8. Deployment plan

1. Review the pull request. Merge only after review.
2. **Staging is at migration 0091** and must be brought to 0116 first; test 0119 only after that.
3. Apply `0119` to staging with explicit authorization; run the checks below.
4. Production: only with explicit authorization, after staging passes.
5. Checks after applying: a Bomi inspector cannot read a Grand Cape Mount JSA's history or risk figures; a worker's submission notifies the site's reviewers and not the worker; an administrator's own submission notifies nobody; an aal1 session with a verified authenticator reads none of it.

**Impact on existing data:** two nullable columns, two partial indexes, one trigger on each of three tables (`findings`, `incidents`: validation; `job_safety_analyses`: notifications), one widened check constraint on `notifications.kind`. No data is rewritten. The `job_safety_analyses` trigger runs only when `status` changes.

**Rollback:** the script restores the previous constraint (after deleting `jsa_review` notifications) and drops the functions, triggers and indexes. It **drops `jsa_id` on findings and incidents and so discards recorded references**; export them first if they must be kept.

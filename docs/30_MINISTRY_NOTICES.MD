# 30 — Ministry notices to company administrators (migration 0095)

Code: `src/pages/MinistryNotices.tsx` (Ministry composer + history, `/portal/notices`), `src/pages/operate/OperatorNotices.tsx` (company inbox, `/operate/notices`), `src/lib/notices.ts` (limits, validation, labels; unit-tested), `src/lib/backend.ts` (`api.notices`). Database: `supabase/migrations/0095_ministry_notices.sql`. Rollback: `supabase/maintenance/rollback_0095_ministry_notices.sql`. Tests: `tests/ministry-notices.test.ts` (real Postgres), `tests/ministry-notices-ui.test.tsx` (composer through real React), plus the updated push tests.

## 1. What it is
One notice, written once by a Ministry administrator, delivered in a single step to **every active company administrator of every approved company**, or only to companies that have **at least one site in the chosen counties**. Before this, the only Ministry-to-company messages were side effects of specific actions (company or site status, licence grace period) addressed to one company at a time.

## 2. Who can do what
| Person | Can |
|---|---|
| Ministry administrator (permission `notices.broadcast`) and the platform developer | preview the audience, send, read the sent history |
| Ministry supervisor / inspector, company staff, public and guest accounts | nothing (the database refuses every call) |
| Company administrator | **receive** and read their own copy (bell, `/operate/notices`, optional push) |

The permission is checked **in the database on every call**; hiding the menu entry is only a courtesy.

## 3. Who receives a notice (exactly)
Active `company_admin` members of companies whose status is `approved`, whose account is neither deleted nor restricted. With a county list: only companies with a site in one of those counties. Suspended, deactivated or pending companies, ended or suspended memberships, other company roles, Ministry staff and the public never receive a notice. If nobody matches, nothing is sent and nothing is recorded (`NO_RECIPIENTS`).

## 4. Safety properties (each has a test)
* **All or nothing**: recipients are written by one statement inside the same transaction as the record; any failure rolls everything back, and a count mismatch aborts (`DELIVERY_MISMATCH`).
* **Retry-safe**: the screen creates one request id per notice; sending the same id again returns the first result (`duplicate: true`) and delivers nothing twice. Changing the text creates a new id.
* **Confirm step**: the screen shows the audience size and a summary first; "Go back and edit" sends nothing.
* **Rate limit**: 10 notices per sender per hour (`RATE_LIMITED`), serialised per sender so parallel calls cannot slip past it.
* **Immutable record**: `ministry_notices` rows cannot be updated or deleted by anyone (trigger), are audited (`audit_log`, `ministry_notices.insert`), and the table is closed to every client role (RLS on, no policy, no grant).
* **Privacy**: the Ministry sees counts only (companies, administrators, how many have read it), never who read it. Each recipient reads only their own row; one company administrator can never see another's.
* **Limits**: title 3–150 characters, message 10–1000 characters, urgency Information / Important / Urgent, at most the 15 official counties (`county_codes`). The screen limits are compared with the migration by a test.

## 4a. Where companies see it
* The notification **bell** (kind `ministry_notice`, links to `/operate/notices`).
* **Ministry notices** page (company administrators only). Dismissing from the bell does not remove it here; opening the page marks the shown notices as read.
* **Push** (optional): an eleventh opt-in category, `ministry_notice`, default OFF like the others. Content-free payload (the phone says only "You have a new MineGuard notification"), fixed route, 5 per user per category per hour, 6-hour expiry, and the audience is re-checked when the message is sent (a person removed, demoted or whose company was suspended in the meantime gets nothing). Changes: `mg_push_categories`, `mg_push_category_for`, `mg_push_audience_ok`, `mg_push_prefs_set` (now 1–11), the enqueue trigger, both CHECK constraints, `supabase/functions/_shared/push/general.ts`, `public/sw.js`, `src/lib/general-push.ts`.

## 5. Operating notes
* Granting the permission to another role is one row in `public.permissions` (`notices.broadcast`); only `admin` holds it today.
* A notice is not an emergency alert. Emergencies keep their own site-targeted path (doc 21).
* Email and SMS are not part of this feature.
* Production: apply 0095 through the normal pipeline after the usual re-audit; no data migration, nothing is sent by the migration itself. Rollback keeps the `ministry_notices` table as the permanent record.

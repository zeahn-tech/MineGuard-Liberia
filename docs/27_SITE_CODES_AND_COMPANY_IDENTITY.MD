# 27 — Site codes, company identity and the licence grace period (migrations 0065, 0066 and 0067)

## 1. What changed
- **Site codes are allocated by the database.** Format `MGL-<county prefix>-<number>`, e.g. `MGL-BOMI-0001`. The number is zero-padded to **four digits up to 9999 and written in full from 10000 on** (`MGL-SINOE-9999`, then `MGL-SINOE-10000`). A per-prefix counter row (`site_code_counters`) is incremented atomically inside a BEFORE INSERT trigger on `sites`; the app no longer computes codes. The format check accepts 4 to 9 digits. Existing codes are never rewritten; counters start at the current maximum per prefix.
- **A code is permanent** (`sites.code` cannot be updated). Ownership lives in `organization_id`; the company is not part of the code. A site that changes county keeps its code.
- **The county is validated and stored canonically.** The 15 official counties live in the frozen table `county_codes` (prefix = the first six letters the app always used, so every existing code stays valid): Bomi BOMI · Bong BONG · Gbarpolu GBARPO · Grand Bassa GRANDB · Grand Cape Mount GRANDC · Grand Gedeh GRANDG · Grand Kru GRANDK · Lofa LOFA · Margibi MARGIB · Maryland MARYLA · Montserrado MONTSE · Nimba NIMBA · River Cess RIVERC · River Gee RIVERG · Sinoe SINOE. Matching ignores case, spaces, hyphens and other punctuation, and the county is **stored as the canonical name** (`bomi`, `Bo-mi!!` → `Bomi`; ` GRAND   bassa` → `Grand Bassa`), on insert, on a county change, and in company site requests. **Since 0066 a county containing a digit is refused** (`Bo1mi`, `Nimba3`, `Sin0e` → `INVALID_COUNTY`, SQLSTATE 22023; 0065 used to drop the digit and store `Bomi`), as is any non-county (`Atlantis`). Legacy rows keep their spelling and are never rewritten: the sites trigger resolves a county only when a row is inserted or its county is changed, so an old row whose county contains a digit keeps working until someone changes that county. The register-site and site-request forms are a fixed dropdown.
- **Owner-run loads** (SQL editor, seeds, restores; no signed-in user) may supply a code, but it must be well formed **and carry the prefix of the site's own county**; nothing is written to the counters unless it does.
- **Companies:** a Ministry licence number is mandatory for new companies (NULL for existing ones). Rules: 5–30 characters after removing spaces and hyphens, letters/digits/`/` only, at least one digit, never `APL-…` (application number) or `CLC-…` (category code); an unrecognised shape is a warning only. Uniqueness is judged on the normalised form (uppercase, spaces and hyphens removed, `/` kept) and on a normalised name (letters and digits only, case-insensitive), across pending, approved and suspended companies; only `deactivated` ones are excluded.
- **Licence integrity (guard on every write):** the licence is validated on every insert and change, even by direct SQL; a client role (authenticated/anon) can never change it by direct update; an existing number changes only through `mg_set_company_licence` **with a reason** (stored with who and when in `licence_change_reason/at/by`, and recorded by the existing organizations audit trail); it can never be cleared back to NULL.
- **Companies created from owner-run site inserts** (an unknown operator name) are created **pending review**, flagged in `status_reason`, never approved, and appear on the registrar to-do list. Signed-in sessions still get `UNKNOWN_COMPANY`. An owner-run seed that really wants approved demo companies says so explicitly: `select set_config('mg.seed_mode', 'on', true);` in its own transaction. Affected flows: SQL loads/restores/seeds that insert sites with an operator name that is not yet a company (test fixtures that did this now register the company first). Not affected: the app's own `runSeed` (it runs as a signed-in admin and already required registered companies).
- **Grace period:** companies with no licence number may keep **requesting** sites until the date in ONE named setting, `platform_settings.licence_grace_until_for_site_requests` (a real date `YYYY-MM-DD`). The 30-day default is written **only when the setting table is first created**; if the row is later deleted, re-applying the migration does not bring it back. A missing, blank, malformed or past value means OFF. A bad date is refused at write time with a clear message (`INVALID_SETTING`), and if a bad value ever got in, requests are refused as "off" with a message that names the unusable setting. **Every change is audited** (who, when, before and after, in `audit_log`). After the grace period, such companies cannot request sites until a number is recorded; their existing sites and operations are never affected.
- **The grace period gates only the REQUEST, not the Ministry's decision (read from `mg_decide_site_request`, 0037; 0065 does not touch it).** The function checks only: signed in, `sites.insert` permission, decision is `approved` or `rejected`, request still `pending`, and for approval a site of the same company that already exists. It never reads the company's licence or the grace date. So **a request made during the grace period can still be approved (or declined) by the Ministry after the grace period has ended**, and registering the site first is not licence-gated either; a *new* request from the same company is refused with `LICENCE_REQUIRED` at the same moment. Proven by `tests/site-code-0066.test.ts` (N-3). The function is unchanged; if you want approvals blocked after the grace date, that is a separate decision and change.
- **0066 (follow-up, audit N-1): county digits.** `mg_county_canonical(text)` and `mg_county_prefix(text)` are replaced (same signatures, security definer, `search_path`, grants: internal helpers, no client role). No data is changed. Rollback: `supabase/maintenance/rollback_0066_county_reject_digits.sql` (restores the 0065 definitions verbatim). **Written and tested on a scratch PostgreSQL only: not applied to staging or production; production waits for your approval.**
- **0067: the Ministry sets the grace date itself (screen, no SQL).** *Companies → "Licence grace period" card.* One platform-wide date, set by the Ministry for companies; companies never set it and there are no per-company dates. Everything 0065 does is unchanged (fail-closed, inclusive last day, re-applying a migration never resets or extends the setting, only company site **requests** are gated, companies with a licence are unaffected). Details:
  - **Who:** the permission `platform_settings.write` in the `permissions` table, granted to exactly **admin** and **registrar**, the two Ministry roles (`profiles.role`). The gate is `mg_has_permission()`, which reads only `profiles.role`, never `organization_members`; migration 0032 already guarantees a government role holds no company, so a company membership can never carry the permission. Supervisors, inspectors, operators, company administrators, company supervisors and every other account get `FORBIDDEN` from both functions, and the card does not render for them. The Ministry changes who holds it by editing `public.permissions` (an owner-run change); a registrar still comes only from the existing owner script `assign_company_registrar.sql`, and nothing in this feature lets a registrar approve or promote anyone.
  - **Functions** (security definer, `search_path = public`, execute for signed-in users only, never anon/public): `mg_set_licence_grace_until(p_date date, p_reason text)`, `mg_company_licence_status()` (company administrators, below) and `mg_licence_grace_status()` → `{until, is_active, days_left, companies_without_licence}` (companies with no licence number and status other than `deactivated`). `platform_settings` stays closed to client roles (RLS on, no policy, no grant). `mg_licence_grace_until()` is unchanged. There is still exactly one place the date is stored.
  - **Rules:** a **reason of 5 to 300 characters is always required** (`REASON_REQUIRED`), also for switching off; a **past date is refused** (`PAST_DATE`; to end the grace period pass `null`, the "Switch off grace period" action); a date **more than 365 days ahead is refused** (`MAX_GRACE_EXCEEDED`). The cap is the named constant `c_max_grace_days` inside `mg_set_licence_grace_until`; to change it, ship a new migration that redefines the function (and update this paragraph and `GRACE_MAX_DAYS` in `src/lib/licence-grace.ts`, which only limits the picker). Today is allowed (the last day is inclusive).
  - **Audit:** the write goes through the table, so the 0065 guard (date validation) and the audit trigger still run. The function passes the reason in the transaction-local setting `mg.grace_change_reason`; the trigger adds `Reason: ...` to the summary and `details.reason` (plus the existing `before`, `after`, `database_user`) to the `audit_log` row, with the actor's email. Direct SQL changes carry no reason and keep the exact 0065 format. A call that does not change the value writes no audit row and sends no notification.
  - **Notification:** every **other** administrator gets an in-app notification (old value, new value, who, reason; link `/portal/companies`). The person who made the change does not.
  - **Not on the card:** the "last changes" list is left out. `audit_log` is readable only with `audit.read`, which the registrar does not hold, and the existing audit views are not changed by this feature; read the history on the Audit page (administrators) or with the query in section 6.
  - **What the company administrator sees and is told (read-only).** `mg_company_licence_status()` answers only for an **active company administrator of an approved company**; everyone else (workers, company supervisors, site managers, pending or revoked members, the Ministry's own accounts, signed-out users) gets `FORBIDDEN`. It returns whether the company's licence number is on record and, if not, the grace state (`grace_active` with the last day and days left, or `grace_ended`). The operator screens show it two ways: a **banner on every operator page** while the company has no licence number (blue with more than 14 days left, amber at 14 or fewer, red once new site requests are blocked), and a **Licence number card on the Company page** (shows the recorded number when there is one). It has no controls: only the Ministry's registrar records a licence number and only the Ministry sets the date. Companies with a licence number see no banner.
  - **Notifications to company administrators.** Every time the Ministry sets, extends or switches off the date, each active company administrator of an approved company **without a licence number** gets an in-app notification ("Licence number needed": the new last day, or that the grace period ended, and to ask the Ministry registrar to record the licence number; link `/operate/company`). Companies with a licence number, companies that are not approved, and people who are not company administrators get nothing. A change that leaves the value as it was notifies nobody. Applying 0067 while the grace period is active also sends each such administrator **one** notice (once only: re-applying adds nothing). There is no scheduled reminder job in this platform, so nothing is sent as the date approaches; the banner (amber from 14 days) is the reminder, and an automatic reminder is a possible follow-up.
- **Not changed:** Worker Voice / Ministry Voice site codes, CR- tracking codes.

**Change the grace period (after 0067 is applied): use the screen.** Sign in as a Ministry administrator or registrar → Companies → **Licence grace period**. Pick the new last day (past days and days more than 365 ahead cannot be chosen), write the reason, **Save grace date**, read the confirmation ("Companies without a licence number can request new sites until <date>. After that they cannot until a licence number is recorded. Existing sites are not affected.") and confirm. **Switch off grace period** is a separate action with its own confirmation and also needs a reason. The card also shows the current date (or Off), whether it is active, the days left and how many companies still have no licence number. The change is audited and the other administrators and the company administrators concerned are notified.

**Owner's fallback (SQL; also the only way before 0067 is applied).** Never edit the audited migration file. A direct change is still validated and audited, but carries no reason and sends no notification, so prefer the screen:
```sql
update public.platform_settings set value = '2027-01-31' where key = 'licence_grace_until_for_site_requests';  -- set / extend
update public.platform_settings set value = null          where key = 'licence_grace_until_for_site_requests';  -- switch off
```

## 2. Environment state and the staging rehearsal
| Environment | Applied migrations | Note |
|---|---|---|
| Repo `main` | 0001–0064 | 0062–0064 are the push migrations (PR #81). |
| Production (`ewukneoblhogtreeekqc`) | 0001–0064, identical to `main` (history fingerprint match at last check) | 0062–0064 were applied from the **reconstructed** files. **0065 is not applied.** |
| Staging (`iwmgrcfmgqldrdkplbtr`) | 0001–0064 + the amended 0065 (rolled back and re-applied, see below) | Staging ran the original push files. A registry-only copy of production (12 companies, 9 sites) is loaded; its reference data tables are empty. |

0065 touches no push object; the only function shared with the push work is `mg_notify` (7-argument signature, unchanged).

**Rehearsal after the re-audit (staging only; scenarios ran as signed-in or owner-run sessions inside rolled-back transactions):** rolled back the earlier 0065 (history ended at 0064, 9 sites and 12 companies intact) and re-applied the amended file; `verify_0065_editor.sql` all PASS. Results: company without licence / one-argument old call → `LICENCE_REQUIRED`; `APL-123` → `INVALID_LICENCE`; `MEL 2111/16` accepted; duplicate licence (`mel-2111/16`) and duplicate name (`staging test ONE!`) refused; unrecognised-but-valid format accepted (warning only); preview flags three near matches; registrar adds a licence, a change **without** a reason is refused, **with** a reason it is stored with who/why; clearing to NULL, `APL-12345`, `!!!###$$$ 99`, `NODIGITS` by direct SQL all refused; sites in Nimba/Lofa continue the copied sequence (`MGL-NIMBA-0003`, `MGL-LOFA-0001`, `MGL-NIMBA-0004`); an old-app insert sending `MGL-NIMBA-0001` is stored as `MGL-NIMBA-0005`; `bomi`, `Bo-mi!!`, `Bo1mi`, ` GRAND   bassa` stored as `Bomi`/`Bomi`/`Bomi`/`Grand Bassa` (0065 behaviour: since 0066 `Bo1mi` is refused); a county change to `  river-cess ` stored as `River Cess`; counter at 9998 → `MGL-SINOE-9999`, `-10000`, `-10001`; owner-run wrong-prefix and junk-prefix codes refused with no stray counter row; `Grand Cape Mt` and `Narnia` refused; every `sites.code` update (alone and with county + operator) refused; owner-run insert with a new operator → pending review, no licence, on the to-do list; signed-in unknown operator → `UNKNOWN_COMPANY`; the seed path yields an approved demo company; site requests: grace on → accepted (county stored canonically), `Atlantis` refused, grace ended yesterday → refused, last day accepted, switched off → refused, with a licence → accepted; `2027-13-45` refused at write time with a clear message; the setting changes appear in `audit_log`.
**0066 rehearsal (a local scratch PostgreSQL 16 and the in-memory test database only: staging and production were not touched).** 0001–0065 applied, a snapshot taken (sites incl. a legacy `Nimba2` row, counters with `SINOE` at 9998, grace set to `2027-02-14`), 0066 applied, snapshot again, 0066 applied a second time, snapshot again: the only difference is the definition of the two county functions (`sites`, counters, grace setting, companies, audit rows, every other function, trigger and index, and the two functions' grants and attributes are identical, and the second apply changes nothing). `Bo1mi`, `Bomi2`, `1Bomi`, `Nimba3`, `Grand Bassa 2` refused (22023) by the functions, on insert, on a county change and in `mg_request_site`; `bomi`, `Bo-mi!!`, ` GRAND   bassa`, `river-cess` still canonical; a refused insert consumes no number; 9998 → `MGL-SINOE-9999`, `-10000`, `-10001`; a legacy `Nimba2` row can still be renamed and its county fixed. The rollback script returns function definitions with the same hash as before 0066 and `Bo1mi` is accepted again; re-applying 0066 restores the refusal. `verify_0065_editor.sql` all PASS (the legacy-county row stays REVIEW), including new row 17.
**Not provable on staging:** real parallelism (the connector is one session; 50 parallel sessions, including across 9999, pass on a local PostgreSQL 16 — `tests/site-code-concurrency.pg.test.ts`), and behaviour on messy real data (production's own audit is clean).

## 3. PRODUCTION RUNBOOK (one list; production is NOT authorised until you say so)
**Before the window**
1. PR #80 reviewed and approved; the default grace length (30 days from the first apply) is acceptable — you can change it by SQL afterwards (section 1).
2. Confirm production is still at 0001–0064 and identical to `main`, and nothing else is waiting to deploy.
3. **Backup.** Dashboard → Database → Backups: note the latest backup time (and point-in-time recovery if your plan has it). Take a manual dump: `pg_dump "$PRODUCTION_DATABASE_URL" --format=custom --file=mineguard_prod_before_0065_$(date +%F).dump`, then `pg_restore --list` on it to prove it reads. Store it securely.
4. **Run the audit** (read-only): Dashboard → the **production** project (URL must show `ewukneoblhogtreeekqc`) → SQL Editor → paste `supabase/maintenance/site_code_prefix_audit_editor.sql` → Run. (psql alternative: `psql "$PRODUCTION_DATABASE_URL" -f supabase/maintenance/site_code_prefix_audit.sql`.) Read it:
| Section | A good result |
|---|---|
| `0 overview` | counts as expected (last known: 9 sites / 12 companies / latest `0064`); `is 0065 already applied?` = `not applied (expected)` |
| `1 prefixes in use` | one row per county prefix with its site count and highest number (each becomes a counter start); a row `(not MGL-<LETTERS>-<digits>)` = odd old codes (untouched; tell me) |
| `2 counties as typed` | every county ends `-> <PREFIX>`; `UNRESOLVED` = not an official county spelling |
| `3 UNRESOLVED counties (expect none)` | **no rows** (a row = a site whose county could not be re-entered if edited; it keeps working) |
| `4 code prefix differs from its county` | informational; usually none (a site that moved county keeps its code) |
| `5 code not MGL-<LETTERS>-<at least 4 digits> (expect none)` | **no rows** |
| `6 company names that collide (expect none)` | **no rows** (otherwise the name index is skipped with a WARNING; the trigger still blocks new duplicates) |
| `7 companies by status` | counts per status (none has a licence yet: the registrar to-do list) |
   Stop and send me the output if sections 3, 5 or 6 show rows. (Production at last read-only check: 9 sites, 12 companies, no odd codes, no unresolved counties, no collisions.)
5. Announce the window; low traffic. Keep the gap between steps 8 and 11 short (section 4).

**Apply (production)**
6. SQL Editor on production (re-check the project ref) → paste the whole `supabase/migrations/0065_site_code_hardening.sql` → Run. Expect success and no WARNING (a WARNING about the name index = legacy name collisions; the migration still succeeded).
7. Record it: `insert into supabase_migrations.schema_migrations (version, name, statements) values ('0065','site_code_hardening', array['-- applied from supabase/migrations/0065_site_code_hardening.sql (PR #80)']);`
7a. **0066 (county digits; only after approval; one transaction, idempotent):** SQL Editor on production → paste `supabase/migrations/0066_county_reject_digits.sql` → Run, then `insert into supabase_migrations.schema_migrations (version, name, statements) values ('0066','county_reject_digits', array['-- applied from supabase/migrations/0066_county_reject_digits.sql']);`. Rollback C below.
7b. **0067 (grace period control; only after approval and after the re-audit; one transaction, idempotent; apply BEFORE the merge in step 10, so the card finds its functions).** Backup first (step 3 covers it; take a fresh dump if more than a day has passed). SQL Editor on production (re-check the project ref `ewukneoblhogtreeekqc`) → paste `supabase/migrations/0067_grace_period_control.sql` → Run (expect success, no WARNING). Record it: `insert into supabase_migrations.schema_migrations (version, name, statements) values ('0067','grace_period_control', array['-- applied from supabase/migrations/0067_grace_period_control.sql']);`. Re-applying is harmless: it never changes the setting. Applying it while the grace period is active sends each company administrator without a licence number one in-app notice (re-applying adds none). Rollback D below.
8. **Verify:** run `supabase/maintenance/verify_0065_editor.sql` (read-only: one SELECT, no writes). Every row must say PASS. REVIEW rows are explained by the text (legacy counties/codes/prefixes that you already saw in the audit; row 17 says REVIEW until 0066 is applied and PASS after). Any FAIL → **Rollback A**. **Production uses only `verify_0065_editor.sql`.** `verify_0065.sql` runs write probes and is **scratch or staging only**: never run it against production.
8a. **Verify 0067:** run `supabase/maintenance/verify_0067_editor.sql` (read-only: one SELECT). Rows 1-5, 7 and 8 must say PASS (row 1: the permission is held by exactly admin and registrar; row 2: all three functions exist); row 6 is informational and shows the current grace date (production's last known value: 2026-12-28; it must be unchanged by applying 0067). Any FAIL → **Rollback D**.
9. Spot check: `select * from public.site_code_counters order by prefix;` — each number equals the highest number from audit section 1. `select * from public.platform_settings;` shows the grace date.
9a. **Set the grace end date explicitly.** The date was written when the migration was first applied (apply day + 30), so a late deploy silently shortens the period. Read it: `select * from public.platform_settings;`. Decide the real end date and set it: `update public.platform_settings set value = '<YYYY-MM-DD>' where key = 'licence_grace_until_for_site_requests';` then read it again to confirm. The change is audited (`audit_log`, entity `platform_settings`). Nothing here runs without your go-ahead. Remember that the Ministry can still decide requests made during the grace period after it ends (section 1).

**Deploy**
10. Merge PR #80 (auto-deploys). Watch the deploy finish.

**Post-deploy**
11. UI checks (no real data needed): Companies page — licence field, to-do list with the grace date; registering a company without a licence is refused with a clear message; register-site and site-request forms show the county dropdown.
11a. **UI check for 0067 (after the deploy):** sign in as a Ministry administrator → Companies shows the **Licence grace period** card with the current date, status, days left and the number of companies without a licence number. Do **not** change production's date just to test: the change-and-audit path is covered by the scratch-database tests; try a real change on staging. Sign in as a registrar: the card is visible. Sign in as a company administrator and a company supervisor: no card (the Companies page is not available to them) and calling the functions returns `FORBIDDEN`. On a phone-sized window the card fits without sideways scrolling. Sign in as a company administrator of a company **without** a licence number: the banner shows the last day and days left on every operator page, and the Company page shows the Licence number card; they also have one "Licence number needed" notification. A company administrator of a company **with** a licence number sees no banner (the Company page card shows the number).
12. Run the **post-deploy query set** (section 6) once, and again after the first real site is registered (its code must continue the county's sequence, e.g. `MGL-GBARPO-0004`).
13. Registrar: enter a licence number for every company on the to-do list before the grace date. Companies auto-created by owner-run inserts show as "pending review".

**Rollback**
- **Rollback D (0067 only):** run `supabase/maintenance/rollback_0067_grace_period_control.sql`, then `delete from supabase_migrations.schema_migrations where version = '0067';`. It drops the three functions, deletes the `platform_settings.write` permission rows and puts the 0065 audit trigger function back verbatim. It does **not** touch the grace setting (its value is kept), `audit_log` rows already written, or `mg_licence_grace_until()` / `mg_request_site()`. If the app with the card is already deployed, the card simply disappears (it hides itself when the function is missing), and the date is changed by SQL again. Order when rolling back several: D, then C, then A or B.
- **Rollback C (0066 only):** run `supabase/maintenance/rollback_0066_county_reject_digits.sql`, then `delete from supabase_migrations.schema_migrations where version = '0066';`. It restores the 0065 county functions verbatim and touches no data (`Bo1mi` is accepted again and stored as `Bomi`). If 0066 is applied and you roll back 0065 as well, run Rollback C first, then A or B, and delete both history rows.
- **Rollback A (before step 10, app not deployed):** run `supabase/maintenance/rollback_0065_site_code_hardening.sql`, then `delete from supabase_migrations.schema_migrations where version = '0065';`. Issued codes and canonical counties stay. It restores the pre-0065 functions verbatim; proven to return a database to the exact pristine-0064 schema (same 1,122-object fingerprint).
- **Rollback B (after step 10):** revert the PR #80 merge commit and let it deploy (the app must stop sending licence numbers and expecting database codes), then run the rollback script and delete the history row. First export what would be lost: `select id, name, licence_number, licence_change_reason, licence_changed_at from public.organizations where licence_number is not null;` and `select * from public.platform_settings;`. `audit_log` rows written by 0065 are append-only and stay. Re-applying 0065 later rebuilds counters from the current maximum.

## 4. The old-app window (after step 8, before step 11)
| Old-app action | Result |
|---|---|
| Register a site (sends a client-computed `code`) | Works. A signed-in insert always gets a database-allocated code (the `sites_code_guard` trigger); the client's value is ignored, so a stale or duplicate client code cannot collide. **Cosmetic:** the old app writes its own audit summary ("Registered site <code> …") from the code IT computed, which can differ from the stored code; the stored `sites.code` and the database audit row carry the real one. |
| Approve a site request / demo seed | Works (same insert path; approval itself is unchanged). |
| Bulk import | Unaffected (it imports people against existing site codes and never creates sites). |
| County typed as free text | Case/spacing/punctuation variants of an official county pass and are stored canonically. A real mistake (`Grand Cape Mt`, `Bomi County`) or text with a digit (`Bo1mi`, after 0066) is refused (`INVALID_COUNTY`); the old app shows its generic "We couldn't register the site" message, not the reason. Retype with the official name. |
| Register a company (old app sends only the name) | Fails with `LICENCE_REQUIRED` (accepted); generic message in the old app. |
| Company administrator requests a site | Works for a company with a licence, and for one without it while the grace period is on; a bad county fails; after the grace period a company without a licence fails (generic message in the old app). |

## 5. Break-glass: bypassing the immutability or licence guards
Only the table owner can do this (`ALTER TABLE … DISABLE TRIGGER`). It needs a **named reason, a ticket and an approver**, and it must write an audit entry **before and after**. Use one transaction, change one thing, and run verification afterwards. (Tested, rolled back, on a scratch database.)
```sql
begin;
-- 1. MANDATORY audit entry BEFORE touching the guard
insert into public.audit_log (actor_id, actor_label, action, entity_type, entity_id, summary, details)
values (null, 'break-glass: <your name>', 'break_glass.trigger_disabled', 'trigger', 'sites_code_guard',
        '<one-line reason and ticket>',
        jsonb_build_object('reason', '<why>', 'ticket', '<id>', 'approved_by', '<name and role>', 'database_user', session_user));
-- 2. disable, make ONE minimal change, enable again
alter table public.sites disable trigger sites_code_guard;      -- licence guard: public.organizations / organizations_licence_guard
update public.sites set code = '<corrected code>' where code = '<mistyped code>';
alter table public.sites enable trigger sites_code_guard;
-- 3. MANDATORY audit entry recording what changed
insert into public.audit_log (actor_id, actor_label, action, entity_type, entity_id, summary, details)
values (null, 'break-glass: <your name>', 'break_glass.trigger_enabled', 'trigger', 'sites_code_guard',
        'guard re-enabled; changed <old> to <new> (<ticket>)', jsonb_build_object('before', '<old>', 'after', '<new>', 'ticket', '<id>'));
commit;
```
4. **Afterwards run `verify_0065_editor.sql`** (all PASS; rows 3 and 15 confirm the guards are enabled and the codes consistent) and keep the two audit entries with the ticket. A code changed this way must also be changed on any printed sign or QR that carries it. Never leave a guard disabled: `select tgname, tgenabled from pg_trigger where tgname in ('sites_code_guard','organizations_licence_guard');` must show `O` (enabled).

## 5a. Pre-launch clean-up: deleting TEST companies together with their records
The platform never deletes a company from the app (`organizations are never deleted`, migration 0010), and the database refuses to delete a company that still has records. While every company on production is a test company, the owner can remove them with `supabase/maintenance/purge_test_companies.sql` (owner-run in the SQL Editor; not a migration; not callable from the app). It follows the database's foreign keys outward from `organizations`, so it deletes the company **and** its sites, site codes, incidents, inspections, findings, corrective actions, evidence rows, emergency alerts, site requests, Worker Voice / Ministry Voice reports about those sites, invitations, memberships and imports.
- **Kept:** all user accounts (company staff are only detached from the company), Ministry staff, other companies, the site-code counters (a deleted code is never reused) and the audit log. **Not deleted:** files in Storage (delete the evidence/attachment folders in the dashboard) and the test logins (Supabase → Authentication → Users).
- **Safe by default:** the file ends with a **dry run** that lists, table by table, what would be deleted. To execute, repeat the call with `p_execute = true` and the exact phrase it prints (`DELETE <n> COMPANIES`, so you must have read the count). One transaction; an error rolls everything back; guards on the affected tables are switched off for the delete and back on before it ends (the last result row must say `true`); two break-glass audit entries (`break_glass.purge_started` / `purge_finished`) record it. Take a backup first (step 3 of the runbook).
- **Launch lock:** when real data exists run `insert into public.platform_settings (key, value) values ('production_data_locked','true') on conflict (key) do update set value = 'true';`. From then on the script refuses to run at all (even as a dry run).
- **Tests:** `tests/purge-test-companies.test.ts` rehearses it on the shared fixture (dry run changes nothing, exact phrase, other companies and accounts untouched, guards re-enabled, audit entries, all-companies mode, unknown names, launch lock) and the file was run on a scratch PostgreSQL 16.

## 6. Monitoring, alert recommendations and the post-deploy query set
**Alerts to configure** (Supabase → Logs Explorer saved queries / your log drain; thresholds are suggestions):
| Signal | Why | Suggested alert |
|---|---|---|
| Postgres log lines containing `INVALID_COUNTY` | an old client or a typo; a burst means a form regressed | more than 20 in 10 minutes |
| `CODE_IMMUTABLE`, `CODE_PREFIX_MISMATCH`, `INVALID_CODE_FORMAT` | someone or something tried to change or forge a code | any occurrence |
| Allocator trouble: `integer out of range`, `canceling statement due to statement timeout` or lock timeouts mentioning `mg_allocate_site_code` / `site_code_counters` | the counter or its row lock is misbehaving | any occurrence |
| `LICENCE_CLEAR_BLOCKED`, `LICENCE_VIA_FUNCTION_ONLY`, `REASON_REQUIRED` | attempts to bypass the licence rules | any occurrence (a few `REASON_REQUIRED` from registrars are normal) |
| `INVALID_SETTING` | someone tried to write a bad grace date | any occurrence |
| `audit_log` rows with `action like 'platform_settings.%'` or `'break_glass.%'` | the grace setting or a guard was changed (0067 rows carry `details->>'reason'`; a row with no reason was a direct SQL change) | notify the owner on every row |
| Postgres log lines containing `PAST_DATE`, `MAX_GRACE_EXCEEDED` or, from `mg_set_licence_grace_until` / `mg_licence_grace_status`, `FORBIDDEN` | someone tried to set a bad date or a non-Ministry account called the function (a few `PAST_DATE` / `MAX_GRACE_EXCEEDED` from the screen are normal) | any `FORBIDDEN` from these functions; more than 5 of the others in an hour |
| Grace period ends within 7 days while companies still lack a licence | registrars must act | email/Slack on the day |
Logs Explorer example: `select timestamp, event_message from postgres_logs where event_message like '%CODE_IMMUTABLE%' or event_message like '%INVALID_COUNTY%' order by timestamp desc limit 100` (check the table name in your dashboard).

**Post-deploy query set** (all read-only; run in the SQL editor):
```sql
-- 1 counters vs codes (counter must be >= the highest code number per prefix)
select c.prefix, c.last_number as counter, max(((regexp_match(s.code, '^MGL-[A-Z]+-([0-9]+)$'))[1])::bigint) as highest_code
  from public.site_code_counters c left join public.sites s on s.code like 'MGL-' || c.prefix || '-%' group by c.prefix, c.last_number order by 1;
-- 2 no duplicate codes, and no code with a short number part
select code, count(*) from public.sites group by code having count(*) > 1;
select code from public.sites where code ~ '^MGL-[A-Z]+-[0-9]{1,3}$';
-- 3 counties not in canonical spelling (legacy rows are expected; new ones must not appear)
select county, count(*) from public.sites where county not in (select county from public.county_codes) group by county;
-- 4 invalid licence numbers (must be none) and companies still without one
select name, licence_number from public.organizations where licence_number is not null
   and (upper(btrim(licence_number)) ~ '^(APL|CLC)[[:space:]]*-' or length(regexp_replace(licence_number, '[[:space:]-]', '', 'g')) not between 5 and 30
        or regexp_replace(licence_number, '[[:space:]-]', '', 'g') !~* '^[A-Z0-9/]+$' or licence_number !~ '[0-9]');
select name, status, status_reason from public.organizations where licence_number is null and status <> 'deactivated' order by status, name;
-- 5 licence changes and their reasons
select name, licence_number, licence_change_reason, licence_changed_at, licence_changed_by from public.organizations where licence_changed_at is not null order by licence_changed_at desc limit 50;
-- 6 the grace setting and who changed it
select key, value, updated_at from public.platform_settings;
select created_at, actor_label, summary, details->>'reason' as reason from public.audit_log where entity_type = 'platform_settings' order by created_at desc limit 20;
-- 7 guard triggers enabled ('O' = enabled)
select tgname, tgenabled from pg_trigger where tgname in ('sites_code_guard','organizations_identity_guard','organizations_licence_guard','platform_settings_guard','platform_settings_changelog');
-- 8 break-glass entries (should be none unless approved)
select created_at, actor_label, summary from public.audit_log where action like 'break_glass.%' order by created_at desc;
```

## 7. Accepted risks
- **Unicode lookalikes (F-8):** company names are compared on letters and digits; a Cyrillic "А" and a Latin "A" are different letters, so two names that look identical can both be registered. Licence numbers are restricted to ASCII letters, digits and `/`, so lookalikes cannot enter them. Accepted: the registrar's possible-duplicate preview and human review are the control.
- **O versus 0 and similar (F-8):** licence numbers are compared after normalisation only; `MEL 2111/16` and `MEL 2lll/16` or `O` for `0` are different numbers. Accepted; the format warning and human review catch most.
- **Licence with and without the slash (F-8):** `MBL 1008/14` and `MBL 100814` normalise differently and can both exist. Accepted until the Ministry confirms the official shapes (the soft format check already warns).
- **Counter lock held until commit (F-10):** allocating a code locks that county's counter row until the registering transaction commits, so concurrent registrations in the same county queue behind each other. Registrations are short, and a rolled-back registration releases the number with no gap; a very long transaction that registers a site would delay others in the same county. Accepted; different counties never contend.
- The pre-0065 app cannot show the reason for a refused county (section 4).
- **Non-ASCII numerals in a county (found while testing 0066; NOT yet decided):** 0066 refuses the digits 0–9. A county typed with a non-ASCII digit (for example Arabic-Indic `Bo٣mi` or fullwidth `Bo１mi`) is still accepted and stored as `Bomi`, like any other non-ASCII character (they are ignored, as in 0065). The register-site and site-request forms are a fixed county dropdown, so only a direct API/SQL call can send such text. Closing it would mean an allow-list (ASCII letters, spaces and punctuation only), a further behaviour change that needs your decision.

## 8. Findings from the rehearsal that are NOT caused by this change
1. **Staging reference data is empty** (`permissions` has 0 rows on staging and 32 on production; admin areas/boundaries, risk config, retention policy, templates, meta are empty too), so permission-gated functions refuse on staging unless a permission is inserted (the rehearsal did that inside rolled-back transactions). Not loaded here by decision.
2. **Push-schema drift, one difference between staging and (repo + production):** `push_subscriptions.user_id` references `profiles(id)` with `ON DELETE CASCADE` on staging, without it on production and in the repo (0040 creates it plain). It does not affect 0065; the practical effect is limited to whether a deleted account is anonymised or fully removed. Decide separately.

## 9. Tests and scripts
- In-memory database (cannot reach any real one): `tests/site-code-hardening.test.ts`, `tests/site-code-audit-findings.test.ts` (one test per re-audit finding), `tests/site-code-idempotency.test.ts` (re-applying, including after the grace setting was deleted).
- Real PostgreSQL parallelism: `tests/site-code-concurrency.pg.test.ts` (50 parallel sessions, and across the 9999 boundary). Runs only against a disposable local database through `tests/helpers/disposable-pg.ts` (`SITE_CODE_PG_ALLOW_WRITES=yes`, host local, database name containing test/scratch/disposable, never a Supabase URL); the guard is covered by `tests/disposable-pg-guard.test.ts`.
- 0066 and the N-3 probe: `tests/site-code-0066.test.ts` (digit counties on every path, legacy rows, the 9999 boundary, grants and attributes, apply twice with no data change, rollback restores the 0065 definitions, and the Ministry-decides-after-grace probe); the real-PostgreSQL file also has a 0066 test (50 parallel sessions, 10 with a digit county).
- 0067: `tests/grace-period-control.test.ts` (in-memory PostgreSQL: the permission rows, who may call the functions, validation, audit, notifications, immediate effect on site requests, re-apply changes nothing, grants) and `tests/grace-period-ui.test.tsx` (the card: hidden without the permission, validation, confirmations, errors, where it is mounted).
- Scripts: `supabase/maintenance/site_code_prefix_audit(_editor).sql`, `verify_0065_editor.sql` (read-only, the one for production), `verify_0065.sql` (write probes: scratch or staging only), `rollback_0065_site_code_hardening.sql`, `rollback_0066_county_reject_digits.sql`, and for 0067 `verify_0067_editor.sql` (read-only, the one for production) and `rollback_0067_grace_period_control.sql`.

## 10. Follow-ups (not in this change)
1. A licences table: one company can hold several licences; this change stores one primary licence number per company.
2. A company registration number (e.g. `MGC-000123`): database-generated at approval, unique, immutable, shown on company and site records; a separate branch, separate from the site code.
3. A screen for registrars to correct a licence with a reason (the function and API support it; the screen only enters a first number today).
4. Tighten the soft licence-format rule once the Ministry confirms the official formats; consider a strict site-code `CHECK` once an audit shows every existing code conforms.

## Site requests and duplicate sites (migration 0068)

**One way in.** A site is created in exactly one place, the `sites` table. A Ministry administrator can register it directly
(Sites, Register site) or approve a company's request (Site requests, Review and approve). Both end in the same row, with the code
allocated by the database (0065) and the status `pending_verification`. A request by itself creates nothing.

**Approval is one database call.** `mg_approve_site_request(request, edits, note)` locks the request, requires it to be pending and
the company still approved, applies the Ministry's optional corrections (name, county, district, community, mineral type,
position, notes), validates them (official county, position inside Liberia, lengths), creates the site for the request's company
id (never by name), links the request, records the decision and tells the company administrators what changed. Any failure rolls
back everything. A second approval (another administrator, a double click) fails with `REQUEST_NOT_PENDING` and creates nothing.
It needs the same permission as registering a site (`sites.insert`, administrators only). `mg_decide_site_request` is unchanged
and still serves declining (and the previous app version during a deploy).

**No duplicate sites.** One company cannot have two sites with the same name (case, spaces and punctuation ignored) in the same
county. Direct registration, approval, renaming and moving a site are all covered (`DUPLICATE_SITE`, naming the existing site
code). A unique index (`sites_company_name_county_uq`) is the race-safe arbiter. If existing data already collides when 0068 is
applied, the index is skipped with a WARNING (resolve the clashes and re-run; the trigger still blocks new duplicates).

**Requests are checked when they are made.** A requested position must be inside Liberia (the same box as the site form), and a
company cannot request a site it already has, so every request that reaches the Ministry can be approved.

Rollback: `supabase/maintenance/rollback_0068_atomic_site_approval.sql` (roll the app back first).

## The request note stays on the request (migration 0069)

A company's "Notes for the Ministry" on a site request is a one-time message to the Ministry. It is shown on the request card
(Site requests) and is **never copied to the site**. The site's Notes are the Ministry's own: the approval review starts them empty
and stores only what the Ministry types there. The Ministry's reply to the company is the decision note on the request. The same
migration cleared, once, the site notes that were exact copies of their request's note (each cleared site has the normal audit entry;
the requests keep their notes). Rollback: `supabase/maintenance/rollback_0069_request_note_not_on_site.sql`.


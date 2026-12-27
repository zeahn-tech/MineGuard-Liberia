# Test-data retention — PR1: classification, developer controls, preview

PR1 records which data is test data. **It deletes nothing and schedules nothing.**

## What is in it
- `0125`: developer accounts (active or revoked) cannot be deleted, demoted, restricted or anonymised; a grant is revoked only with the owner switch in `revoke_developer.sql`.
- `0126`: every public table is classified `enrol` or `protected` in `mg_test_data_rules()`; manifest, registry and state tables; developer RPCs requiring `aal2`.
- Screen: `/#/developer/test-data`.

## Choosing items (0127)
The developer ticks records group by group; nothing is ticked for them. Records that could not survive without a ticked
one (and its eligible files) are listed and must be ticked too. Accounts are only ever ticked directly. Batches can be
repeated and items taken off again, until enrolment is closed. Steps 3 and 4 below are replaced by this.

## Files
| Result | Meaning |
|---|---|
| `include` | exactly one record points at the file, that record is enrolled, and the owner agrees with the folder |
| `developer_protected` | developer avatar, or only developer records point at it |
| `needs_review` | orphaned, referenced by more than one record, wrong owner, or unknown bucket |
| `after_cutoff` | uploaded, or only referenced, after the cutoff |

Only `include` can enter the registry (enforced by a trigger). A later cleanup must act on the registry only and re-check
references first. A new column that stores a Storage path goes in `mg_test_data_file_refs()`.

## Adding a table
Add it to `mg_test_data_rules()` in a new migration and call `mg_require_aal2`. An unclassified table blocks enrolment and fails `tests/test-data-registry-0126.test.ts`.

## Using it (after deployment, each step authorised by the owner)
1. Both developers enrol a second factor on Account Security, then sign in again.
2. Reactivate the revoked grant with `grant_developer.sql`.
3. Open the screen, choose the cutoff, create the preview, check every table and file.
4. Enrol by typing the phrase. This happens once.
5. Before real companies are accepted, run `mg_test_data_close_enrolment('CLOSE TEST DATA ENROLMENT')`.

## Refused attempts
Logged in `test_data_refusals` and, once per account/function/hour, in `audit_log`. Accounts without a portal role are pooled; after 50 rows in an hour new callers are pooled too, and a counter stops near 1000. This is a reviewed exception in `tests/public-surface-matrix.test.ts`.

## Local stack check
`scripts/local-stack/verify-test-data.mjs` (see its README).

## Known limits
- Existing sign-in issue (not from this change): taking more than a few seconds to type the second-factor code can sign you out. Enter the code promptly.
- Data created after enrolment is not enrolled.
- A developer cannot remove their last verified factor. A lost authenticator needs `recover_developer_factor.sql` (owner-run). Verify a spare factor first where possible.
- Calls with no sign-in, and aal1 calls by accounts that have a factor (stopped earlier by 0116), are not in `test_data_refusals`; see the API logs.
- Deleting evidence or report attachments later would cascade to their access logs; PR2 must archive them first.
- Before enrolling, stop all testing and choose a cutoff of "now": activity after the cutoff blocks enrolment.
- Data created after enrolment stays. Enrol once, as late as possible, then close enrolment before registrations open.

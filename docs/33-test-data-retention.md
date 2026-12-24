# Test-data retention — PR1: classification, developer controls, preview

PR1 records which data is test data. **It deletes nothing and schedules nothing.**

## What is in it
- `0125`: developer accounts (active or revoked) cannot be deleted, demoted, restricted or anonymised; a grant is revoked only with the owner switch in `revoke_developer.sql`.
- `0126`: every public table is classified `enrol` or `protected` in `mg_test_data_rules()`; manifest, registry and state tables; developer RPCs requiring `aal2`.
- Screen: `/developer/test-data`.

## Adding a table
Add it to `mg_test_data_rules()` in a new migration and call `mg_require_aal2`. An unclassified table blocks enrolment and fails `tests/test-data-registry-0126.test.ts`.

## Using it (after deployment, each step authorised by the owner)
1. Both developers enrol a second factor on Account Security, then sign in again.
2. Reactivate the revoked grant with `grant_developer.sql`.
3. Open the screen, choose the cutoff, create the preview, check every table and file.
4. Enrol by typing the phrase. This happens once.
5. Before real companies are accepted, run `mg_test_data_close_enrolment('CLOSE TEST DATA ENROLMENT')`.

## Known limits
- Data created after enrolment is not enrolled.
- Refused attempts are not logged (the refusal rolls the transaction back).
- Removing a second factor is not blocked.
- Deleting evidence or report attachments later would cascade to their access logs; PR2 must archive them first.
- Tested on PGlite only; not yet on a real Supabase stack or in a browser.

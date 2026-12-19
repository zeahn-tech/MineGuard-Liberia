# Ministry JSA register (Phase 2)

The Ministry view of `/portal/jsa` (component `src/components/JsaRegister.tsx`). Company members keep the existing page at `/operate/jsa`, unchanged.

## What it shows
Every submitted JSA within the signed-in Ministry user's oversight scope, newest first (drafts are not shown): company, site, county and district, task, job date, preparer, highest risk, review state, reviewer, auto-approval flag. Details: hazards, consequences, controls, PPE, reviewer comment, version, history.

## How access works (unchanged)
Nothing in the permission model changed. The register functions are `SECURITY INVOKER`: the existing `jsa read` row policy decides every row. Registrar and company users are refused by the `jsa.read` check. Filters only narrow; unknown or malformed filters are refused by the database, and the page drops them from the address first.
One narrow `SECURITY DEFINER` lookup (`mg_jsa_person_names`) returns only the names of people who prepared or reviewed a JSA the caller may already read, because staff cannot read other people's profiles.

## Database (migration 0115, not applied by this change)
`mg_jsa_register` (one page, keyset paging), `mg_jsa_register_counts` (totals and breakdowns, asked for when filters change), `mg_jsa_register_facets` (filter menus), `mg_jsa_history` (event timeline from the audit trail), `mg_jsa_register_args`, `mg_jsa_risk_rank`, `mg_jsa_person_names`. One derived column `sort_at` and two indexes. Rollback: `supabase/maintenance/rollback_0115_ministry_jsa_register.sql`.

## Filters
Company, site, county, district, review state, highest risk, approval route, submitted date range, text search. All combine. Deep links: `/portal/jsa?company=<id>&status=submitted`.

## Known limits
- No region filter: production has no region records. District uses the site's own district text.
- A filter combination that matches nothing must scan to prove it; counts are computed when filters change, not on page turns.
- Revision history shows events and reviewer notes, not earlier wording of the JSA.

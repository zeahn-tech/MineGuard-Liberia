# 31 — Audit follow-ups: design note (proposals only, no code)

Source: read-only duplicate/access audit, Dec 2026. Phases 1–4a shipped as PRs #188–#191
(orphan page removed, one shared Security page, Share app removed from portal shells,
Summary Report reached from Company Oversight). This note covers what was deliberately
**not** coded yet because each item needs an owner decision first.

## A. Feedback channels (currently five surfaces)
| Surface | Who | Purpose |
|---|---|---|
| Report a problem (`/help/report`) → Developer inbox | any signed-in non-guest | bugs / app problems, goes to developers |
| Feedback and questions → Public Feedback inbox | verified public accounts | questions to the Ministry, answered in app |
| Service ratings (doc 29): app, feedback answer, report outcome | per kind | quality of the *service*, never about companies |
| "Was this page helpful?" (public pages only) | anyone, no account | anonymous counters |

Proposal: present them to users as **two** doors — *Support* (problem or question) and
*Rate* (stars) — without touching the databases or permissions. The helpful vote stays on
public pages (it is not in the portals). **Decision needed:** keep the helpful vote? (Dropping
it loses the only no-account signal on public content.)

## B. Notices
Several components show Ministry-to-company messages: `MinistryNotices` (send) and
`OperatorNotices` (receive), `CompanyLicenceNotice(View)`, `LicenceGraceCard(View)`,
`CountyPositionNotice`, the notification bell, and `PublicNotices`. Proposal: audit for a
single presentational notice component with severity styling from `src/lib/severity.ts`;
no behaviour change. **Decision needed:** none — design review only.

## C. Summary Report body into Oversight (follow-up to PR #191)
PR #191 reaches the report from Oversight. Folding the report body into the Oversight page
itself would make a very long mobile screen; proposal is to keep it a sub-page of Oversight.

## D. Extensions (one at a time; each needs your go-ahead and may need a migration)
1. **Company file** (Ministry): one page per company combining licence status, sites, notices
   and open corrective actions, built from data `CompanyDetail` and Oversight already read.
2. **Licence status/expiry on the company Overview** (read-only; reuse `licence.ts`).
3. **Scheduled exports** for the Ministry (needs a scheduler and a delivery channel — design first).
4. **Printable corrective-action pack** per site (client-side print styles, like the Summary Report).
5. **Role-based help centre** (extends `PublicHelp`, no new data).

## E. Open verification items
- JSA approval: confirmed by the owner — company administrators, site managers, safety
  officers and supervisors approve; JSAs by company admins/site managers/safety officers are
  auto-approved. Not verified from the migrations in this audit; worth one read of 0043.
- Emergency "New alert" is already hidden unless the database returns manageable sites, so
  Ministry roles never see it (an earlier audit ruling to hide it was wrong and is withdrawn).

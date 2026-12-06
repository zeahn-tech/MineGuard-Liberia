# 29 — Service ratings and "Was this page helpful?" (migration 0075)

Code: `src/lib/ratings.ts` (types, validation, summary mapping, vote guard; unit-tested), `src/components/StarRating.tsx`, `RatingPrompt.tsx`, `AppRatingCard.tsx`, `HelpfulVote.tsx`, `RatingsPanel.tsx`. Database: `supabase/migrations/0075_service_ratings.sql`. Rollback: `supabase/maintenance/rollback_0075_service_ratings.sql`. Tests: `tests/service-ratings.test.ts` (real Postgres), `ratings-lib.test.ts`, `ratings-ui.test.tsx`.

## 1. What a rating is, and is not
A rating measures **the service a person received**. It is **never** a statement about a company, site or person, and it is **never** joined to risk scores, report triage, inspections or enforcement (master directive principle 5, ADR-06, ADR-12). Nothing in this feature changes any existing table, function, policy or trigger.

## 2. What can be rated, by whom
| Kind | What | Who | When |
|---|---|---|---|
| `feedback_response` | The Ministry's answer to the person's own feedback or question | the verified public account that sent it | once the message is *answered* or *closed* with a written answer |
| `report_outcome` | How the person's own report was handled | the verified public account that owns it, **or** an anonymous reporter holding the tracking code | once triage ended (*verified*, *dismissed* or *referred*) |
| `app` | The platform itself | any signed-in, non-anonymous, active account (public, company member, Ministry staff) | any time, one rating per account |
| page helpfulness | "Was this page helpful?" on Help, Safety, Glossary, Notices, About | anyone, no account | any time |

- A rating is 1–5 stars with an optional plain-text comment (500 characters, at most two web links). A person can change their own rating; there is one per person per item.
- Anonymous reporters: the server-minted tracking code is the credential. Only reports **without** an account owner can be rated this way, one rating per report, only after triage ended. Every failure returns the same message, so the function reveals nothing about any code. Network rate limits apply.
- **Anonymous surface.** `rate_report_by_code` and `record_page_helpful` are executable by the `anon` role, so both are added, on purpose, to the anonymous allowlist in `supabase/checks/security_posture.sql` (the post-deployment posture check fails without that, by design). Both validate every input against a fixed shape, are rate limited per network and globally, and return no data. Reviewers should confirm this surface is acceptable before release; removing either function disables only anonymous rating / anonymous page votes.
- Rating is always optional and never blocks a task. It needs a connection (ratings are not queued offline).
- Restricted and deleted accounts cannot rate. Guests (anonymous sessions) cannot rate except by tracking code.

## 3. Privacy rules (enforced in the database, not the app)
- `service_ratings` and `content_helpful_daily` are closed tables: row-level security on, **no grants** to any client role. All access is through `security definer` functions that re-check who is calling.
- Ministry reviewers (administrators and supervisors) get `mg_ratings_summary(days)`: per kind, count, average, a 1–5 distribution and the change since the previous period of equal length. A kind with **fewer than 5 ratings in the period shows its count only**: no average, no distribution, no previous-period figure and **no comments**. Comments never carry a rater identity.
- Helpful votes store **only counters** per page per day. No person, device or address. Because they are anonymous they can be inflated, so the screen labels them *indicative*. The browser also remembers one vote per page per day as a courtesy; that is not a security control.
- `service_ratings.rater_id` references `profiles` **on delete cascade**, so a deleted account's ratings go with it. The table is deliberately **not audited**: an audit row would pin the rater's profile (`audit_log.actor_id`) and change how account deletion treats someone whose only activity is a rating. `mg_touch_row` still stamps `updated_at`, `updated_by` and `row_version`.

## 4. Where it appears
- **Public account:** *Feedback and questions* (rate an answer), *My reports* (rate a finished report), *My profile* (rate the platform).
- **Anonymous reporters:** the public *Check report status* page, once the report is finished.
- **Company members and Ministry staff:** *My profile* (rate the platform).
- **Public information pages:** a one-tap "Was this page helpful?" under the content.
- **Ministry reviewers:** the *Feedback and questions* screen shows the ratings summary above the queue (30 days, 90 days or 1 year).

## 5. Not built: a company "compliance standing" (PROPOSED — needs a Ministry decision)
A government-issued rating of companies was considered and **deliberately not built**. It must not ship until the Ministry decides the method, because a wrong or unfair figure harms real businesses and workers, and the platform's own rules forbid unexplainable scores and any link to guilt or enforcement. If the Ministry wants it, the recommended design is:
1. Called *Compliance standing*, shown as bands (*Meets requirements*, *Needs improvement*, *Priority oversight*, *Insufficient data*), **not stars**, so it cannot be confused with service ratings.
2. Versioned, effective-dated, admin-edited and audited weights, like `risk_config`; every standing shows its factor breakdown and is reproducible by version.
3. Inputs a company can influence and the Ministry can defend (corrective-action timeliness, findings resolved, licence status, reporting completeness). **Not** raw incident counts: there are no worker-hours, and counts would punish honest reporting (doc 28).
4. A human reviewer approves each standing before anyone sees it; the company sees its own breakdown and has a dispute window; every step is audited.
5. Public visibility behind a feature flag, **off** by default; nothing links to enforcement or to community reports.

## 6. Operations
- Apply 0075 through the normal pipeline (it is additive and idempotent). Rolling back loses only ratings and helpful counters.
- No new secret, edge function, environment variable or storage bucket.

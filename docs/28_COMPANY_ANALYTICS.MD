# 28 — Company safety analytics: metric definitions, exports and the national benchmark (migration 0071)

Applies to: `/operate/analytics` (Safety analytics) and the small charts on the company Overview, Incidents, Findings, Corrective actions and Sites pages. Code: `src/lib/operator-analytics.ts` (all arithmetic, unit-tested), `src/components/OperatorCharts.tsx` and `OperatorMiniCharts.tsx` (drawing), `src/lib/benchmark.ts` (benchmark client), `supabase/migrations/0071_company_benchmark.sql` (the only database change).

## 1. Who sees what
Everything is built from records the signed-in account can already read under Row Level Security. No chart reads a table the account could not read before, and no new data path was added except the benchmark (section 6).

| Panel group | Who sees it |
|---|---|
| Key figures (incidents, near misses, injured, fatalities), Incidents, Sites (incidents), Job safety analyses, How you compare | every **active** member of an **approved** company |
| Findings | every active member (findings are readable by all members) |
| Corrective actions (ageing, backlog, outstanding by site) and the *Days to close an action* key figure | company administrators, site managers, safety officers (`canWorkCorrectiveActions`; the database rule is the authority) |
| Top reporters (named workers) | company administrators, site managers, safety officers |

Two differences that are **not** missing data:
- A worker sees only the job safety analyses they can read (their own, plus any they may review), so JSA charts can differ between members of the same company.
- Role-gated panels do not appear at all for other roles.

**Empty states.** Every panel that a role may see is always drawn. With no data it says so ("No data yet in this period.", "No findings recorded yet.", "No outstanding corrective actions.") instead of disappearing, so two accounts never look different just because one has records. The only panel that hides itself is *How you compare*, and only on a technical failure or while the database function is not installed.

## 2. Period and time buckets
- One selector drives the page: **Last 30 days / Last 90 days / Last 12 months / All time** (default 90 days). It is kept in the URL (`?period=`) so a view can be shared.
- A record belongs to the period if its date is inside the window **and not in the future**. Incidents are dated by **when they occurred** (`occurred_at`), not when they were reported. JSAs are dated by **submission** (or creation, while still a draft).
- Buckets use the **viewer's local time**: 30 days → per day, 90 days → per week (weeks start **Monday**), 12 months and all time → per month.
- **Empty buckets are kept as zeros** so a quiet week shows as quiet.
- **All time** always draws between **6** and **36** monthly buckets: never fewer (a young company still gets a timeline) and never more (the oldest months beyond 36 are left off the chart; totals in the key figures still include them).
- **Chart scale.** The count axis always reaches at least **4**, and stacked bars share one maximum thickness, so one or two records read as small and bars do not change width with the period.
- Findings and *Days to close an action* are **not** period-filtered (they describe the whole record); their panel notes say so.

## 3. Metric definitions
| Metric | Definition |
|---|---|
| Incidents | Incident reports in the period (all types, near misses included). |
| Near misses | Incidents with type `near_miss`. |
| Other incidents | Every incident that is not a near miss. |
| Near-miss ratio | Near misses ÷ other incidents, one decimal. **Not shown** (a dash) when there are no other incidents, because a ratio of zero would mislead. A higher ratio with fewer harmful incidents usually means healthier reporting. It is a prompt to look, not a score. |
| Injured / Fatalities | Sums of the incident's `injured` and `fatalities` fields. Negative or non-numeric values count as 0. |
| By severity / type / status | Counts of the period's incidents. Status keeps workflow order (reported → investigating → closed) with zeros kept. |
| By weekday | Incidents in the period by day of the week, local time. |
| Incidents by site | Grouped by **site id** (two sites with the same name stay separate bars and show their codes); top 10 sites that had incidents. Counts, **not rates**. |
| Outstanding corrective actions | Status `open`, `in_progress` or `escalated` (the company still owes a response). `submitted` (waiting for verification) is not outstanding. |
| Days-overdue bands | Outstanding actions: not yet due, 1–7, 8–30, over 30 whole days past the deadline. |
| Corrective-action backlog | At the **end of each bucket**: created by then and not yet verified or closed (so a submitted action still counts), and how many of those were already past their deadline. Rebuilt from creation, deadline and closing dates. |
| Days to close an action | Average and median days from creation to `closedAt` for **verified or closed** actions, one decimal. Actions with a closing date before their creation date are ignored. |
| Findings by severity / status | Counts of all findings on the company's sites (critical → low; open → acknowledged → resolved → verified). |
| JSA activity | JSAs per bucket by status (approved, awaiting review, rejected, draft). |
| Highest hazard risk per JSA | Each JSA counted once, at its highest-rated hazard. JSAs with no hazards are left out. |
| Top reporters | Per worker in the period: incident reports submitted and JSAs filed, most active first. |

**Counts are not rates.** There are no worker-hours in the system, so a larger or busier site will normally report more. The panels say so. Do not read them as a safety ranking of sites.

## 4. Exports
- **Export incidents (CSV)** downloads the period's incidents: date, site code, site, type, severity, status, fatalities, injured, oldest first. No descriptions and no names. Cells that start with `=`, `+`, `-`, `@` or a tab are prefixed with an apostrophe so a spreadsheet cannot run them as a formula; commas, quotes and line breaks are escaped. The file opens correctly in Excel (byte-order mark).
- **Print / Save as PDF** uses the browser's print dialog, exactly like the Ministry summary report; there is no server-side PDF. In the dialog choose *Save as PDF* (on a phone: *Print → Save as PDF*). The menu, buttons and period picker are hidden in print, the page prints with the company name, the period and the date, panels do not split across pages, and the suggested file name is `<Company> safety analytics - <period> - <date>`. The PDF contains what is on screen for that account and period, including Top reporters if the account may see it.

## 5. Data volume
The analytics read incidents and sites completely, in ordered pages (the same `allRows` reader the rest of the company screens use), and JSAs in pages of 500 (`listAllJsas`, up to 20,000 rows), so no total is silently cut off by a server row cap. Everything is then totalled in the browser. If a company ever outgrows that, the next step is a database-side aggregate; it was deliberately **not** built now (counts are small and a second implementation would risk the SQL and the screen disagreeing about local-time buckets).

## 6. The national benchmark ("How you compare")
**Why a database function.** A comparison needs figures from other companies, which Row Level Security (rightly) never lets a company read. `mg_company_benchmark(p_days integer default 90) → jsonb` is the one narrow exception. It is read-only.

**What it returns** (for the last `p_days` days, clamped to 7–730; "All time" asks for 730): for the caller's own company and as the **median across all approved companies that have at least one site**:
- incidents per site
- people injured per site
- near misses as a % of incidents (companies with no incident in the window are left out)

Per-site figures keep a large company from looking worse than a small one for size alone. Values are rounded to one decimal.

**Privacy rules, enforced inside the function (not in the app):**
1. The caller must be an **active member of an approved company**; anyone else gets `FORBIDDEN`. Signed-out, `anon` and `public` cannot execute it.
2. **Nothing is returned unless at least 5 approved companies with sites are in the comparison** (`{available:false, reason:"cohort_too_small"}`). The near-miss median additionally needs 5 companies that have incidents of their own, otherwise it is `null`.
3. It never returns a company name or id, a site, a person, a record, a **ranking or percentile**, or the **cohort size**. The only numbers about the cohort are the fixed minimum (5) and the medians.
4. `SECURITY DEFINER` is required to read across companies; `search_path` is empty and every object is schema-qualified. Execute is revoked from `public` and `anon` and granted to `authenticated`.
5. Companies that are pending, suspended or deactivated never count towards the five.

**Residual risk, stated plainly.** A median of five companies is one real company's value (rounded to one decimal). A member cannot tell which company, but when the group is small the figure is less anonymous than it looks, and the cohort grows as companies register. Raising the minimum is a one-line change (`c_min`) in a new migration that redefines the function; do that if the Ministry wants a stronger guarantee. There is no noise added and no per-company disclosure at any size.

**Releasing it.** The app ships safely before the migration: a missing function is read as "not deployed" and the panel simply stays hidden. Migration 0071 was applied to staging, then production (history row `0071`), and the function body matched the repository on both. **Rollback:** `supabase/maintenance/rollback_0071_company_benchmark.sql` (drops the function; nothing depends on it, and the panel hides again).

## 7. Tests
- `tests/operator-analytics.test.ts`, `tests/operator-analytics-charts.test.ts`: all arithmetic above (periods, buckets, zero-fill, 6/36-month limits, near-miss ratio, ageing, backlog, time to close, JSA, site grouping, CSV escaping and formula defusing, benchmark parsing).
- `tests/company-benchmark.test.ts`: the database function on PGlite (medians, cohort minimum, unapproved companies excluded, near-miss rule, window clamp, non-members refused, anon refused, read-only, no identifiers in the answer).
- `tests/analytics-print.test.ts`: the print layout contract (button, controls hidden in print, panels kept together, file name).
- `tests/ux-states-contract.test.ts`: the repository rule about empty screens.

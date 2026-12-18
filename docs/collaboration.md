# Working on MineGuard in parallel

Several people and several Claude sessions change this repository at the same time.
These are the practical rules that keep `main` stable. They apply equally to every contributor.

## 1. What protects `main` today

The **Protect main** ruleset requires a pull request, up-to-date branches, and two passing checks:

| Check | What it runs |
| --- | --- |
| `Validate` | TypeScript, ESLint, the normal build, the **production-configuration build + bundle verification**, and the full test suite (which includes the route-integrity and access-boundary tests) |
| `rls-security-test` | The RLS / grants / migration regression suites |

"Up to date" means GitHub tests the result of merging your branch into current `main`.
After someone else merges, your PR must be brought up to date and re-run.
When a release deploys, the same CI gate runs again before the production build.

Not currently enabled (maintainer's decision): the "Update branch" button, delete-branch-on-merge, auto-merge, a merge queue. Until then, update your branch yourself (section 3).

## 2. Files that change a lot (and how to avoid colliding)

Measured on the last 150 commits to `main`:

| File | Changes | Why it collides | Rule |
| --- | --- | --- | --- |
| `src/lib/backend.ts` | 19 | Every feature adds API functions | Add new functions in a clearly separate block; never reformat or reorder existing code |
| `src/pages/PortalLayout.tsx` | 10 | Navigation entries, badges | Touch only your entry; one open PR at a time should restructure it |
| `src/pages/operate/OperatorLayout.tsx` | 9 | Same, operator side | Same. It also holds the operator guard: see section 5 |
| `src/main.tsx`, `src/routes/*` | 5+ | Routes | Section 4 |
| `src/pages/Auth.tsx`, `Oversight.tsx`, `NationalMap.tsx` | 5-8 | Large screens many features extend | Keep changes small and local; say so in the PR |
| `public/sw.js`, `src/lib/nav-attention.ts` | 4 | Offline/notification and badge logic | Tell the maintainer before restructuring |
| `supabase/migrations/` | - | Two branches pick the same next number | Use the next free number **on current `main`** when you open the PR; if CI reports a collision after an update, renumber yours (never someone else's) |

Coordination rules:

1. **Say what you touch.** Tick the shared-file boxes in the PR template; open a **draft PR early** so others can see the overlap.
2. **One restructuring at a time.** If you are moving or reformatting a shared file, check open PRs and branches first (`git fetch && git branch -r --sort=-committerdate`). Do not start a second restructuring of the same file.
3. **Small and short-lived.** Aim to merge within about three days. Long-running branches are where conflicts come from.
4. **Do not "tidy" shared files** (formatting, import reordering, renames) inside a feature PR.
5. **Never edit another contributor's open branch** without agreeing it with them.

`CODEOWNERS` lists these files and requests the maintainer's review. It is advisory and not enforced.

## 3. Keeping a long-running branch in sync

```bash
git fetch origin --prune
git log --oneline HEAD..origin/main -- src/main.tsx src/routes src/lib/backend.ts   # what moved that matters to you
git merge origin/main        # merge, not rebase: the branch is shared and the history uses merge commits
bunx tsc -b --noEmit && bunx eslint . && bun test
```

- Do this at least every day or two, **and** immediately before pushing for review, and when a PR touching a shared file lands.
- Fix problems in the merge commit itself; do not leave a broken merge for CI to find.
- If a conflict looks bigger than expected, stop and ask: do not resolve something you do not understand.

### Resolving a conflict

Do not blindly keep both sides, even when both look additive. For each hunk:

1. Understand what each side was trying to do (`git log origin/main -p -- <file>`).
2. Check for **duplicate routes/imports**, **wrong order** (`pages.ts` alphabetical, `*` catch-all last), and **lost guards** (every route still wrapped by the right `<RequireX>`).
3. Confirm both contributors' intended changes survived.
4. Run the route tests, `tsc` and `eslint` (above) before committing the merge.

## 4. Routes, pages and access: what the tests expect

Route files: `src/routes/pages.ts` (lazy page registry, **alphabetical**), `operatorRoutes.tsx`, `staffRoutes.tsx`, and `main.tsx` for public, registrar and account routes.

Three test files protect them: `tests/route-model.test.ts` (the parser), `tests/routes-integrity.test.ts` (structure and guards) and `tests/route-access-boundaries.test.tsx` (runs the real guards for every kind of user). They read the real route tree with the TypeScript compiler, not by searching text.

| I want to... | Do this |
| --- | --- |
| Add a page | Add it to `pages.ts` in alphabetical position, then a `<Route>` inside the right area. Areas are guarded for you: `/portal` (staff), `/operate` (operator), `/registry` (registrar), `/account` (public account), `/portal/templates` (administrator) |
| Add a **public** page | Put it under `/public`, which needs nothing. Anywhere else, add one entry with a **reason** to `tests/fixtures/public-routes.json`. Anything unguarded and unlisted fails CI (private by default) |
| Remove or rename a route on purpose | Delete/replace its line in `tests/fixtures/required-routes.json` in the same PR. A route that vanishes without that edit fails CI, which is how a bad merge is caught |
| Add a new kind of guard | Add it to `RequireAuth.tsx`, then extend the personas and expectations in `tests/route-access-boundaries.test.tsx`. Weakening a guard changes who can open pages and will fail those tests |
| Change who may see an area | That is an access-policy change: update `ZONES` in `routes-integrity.test.ts` and `ZONE_AUDIENCE` in `route-access-boundaries.test.tsx` and say so prominently in the PR |

Failing messages say what is wrong and what to edit. Do not weaken or delete these tests to get green; if one looks wrong, say so in the PR.

## 5. Things that are easy to get wrong

- The operator guard is **inside** `OperatorLayout.tsx` (it wraps its own `<Outlet/>` in `RequireOperator`), not in `operatorRoutes.tsx`. The tests understand this; do not remove that wrapper.
- A **database change is the real access boundary**. Route guards are a convenience in front of it; never rely on a route guard alone to protect data.
- The production build uses different flags (`VITE_MINEGUARD_ENV=production`) from the normal build. CI now builds both before merge; if `Verify production bundle` fails, the message says which production rule broke.
- If a test fails intermittently, do not just re-run until green: note the test name in the PR and tell the maintainer, so flakiness gets fixed instead of normalised.

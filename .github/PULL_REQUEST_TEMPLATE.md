## What and why
<!-- One or two sentences: what changes, and why it is needed. -->

## Keeping in sync with `main`
- [ ] I merged the latest `origin/main` into this branch, and the date/commit is: <!-- e.g. 2026-12-17, 2af904c -->
- [ ] Any merge conflict was resolved by reviewing each side (not by keeping both blindly)

## Shared files this PR touches
<!-- Tick what applies. These files change often; see docs/collaboration.md for the coordination rules. -->
- [ ] `src/lib/backend.ts`
- [ ] Layouts: `PortalLayout.tsx`, `OperatorLayout.tsx`, `RegistryLayout.tsx`
- [ ] Routes: `src/main.tsx`, `src/routes/*`
- [ ] `src/components/RequireAuth.tsx` (access control)
- [ ] `public/sw.js`, `src/lib/nav-attention.ts`
- [ ] `supabase/migrations/` (my migration number is the next free one on current `main`: `____`)
- [ ] None of the above

## Routes and access (skip if no routes or guards changed)
- [ ] New routes are inside the right guarded area, or I added the page to `tests/fixtures/public-routes.json` **with a reason**
- [ ] Removed routes are also removed from `tests/fixtures/required-routes.json`
- [ ] New pages are added to `src/routes/pages.ts` in alphabetical position

## Verification
- [ ] `bunx tsc -b --noEmit`, `bunx eslint .` and `bun test` pass locally
- [ ] CI is green (Validate includes the production-configuration build check)

## Risk and rollout
<!-- Does this touch production data, migrations, secrets or push/notification behaviour? Anything a reviewer should look at first? -->

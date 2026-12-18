# Adding a page or route without merge conflicts

`src/main.tsx` used to hold every lazy page import and both portal route trees.
Every feature branch appended to the same lines, so each PR after the first
conflicted (#194, #195, #196).

Now:

- `src/routes/pages.ts` – lazy page registry, one per line, **alphabetical**. Insert yours in sorted position, never at the end. A test enforces the order.
- `src/routes/operatorRoutes.tsx` – `/operate/*` (company portal) routes.
- `src/routes/staffRoutes.tsx` – `/portal/*` (Ministry portal) routes.
- `src/main.tsx` – public routes, the registrar area, account area and app bootstrap.

Tests that assert on route wiring as text read it through `tests/helpers/app-source.ts`.
Route structure and access control are checked by `tests/routes-integrity.test.ts`
and `tests/route-access-boundaries.test.tsx` (see `docs/collaboration.md`).

## If `git merge origin/main` conflicts in these files

Do **not** keep both sides blindly, even when both look additive. Resolve each hunk
deliberately, then check:

1. **Duplicate routes or imports** – the same path or page added twice by two branches.
2. **Order** – `pages.ts` stays alphabetical; the `*` catch-all stays last; a static
   path stays correct relative to a `:param` sibling.
3. **Guards** – every route you keep still has the right `<RequireX>` wrapper for its area.
4. **Both contributors' changes survived** – compare against `git diff origin/main...HEAD` and the other side's PR.

Then run `bun test tests/route-model.test.ts tests/routes-integrity.test.ts tests/route-access-boundaries.test.tsx`
plus `bunx tsc -b --noEmit` and `bunx eslint .` before committing the merge.

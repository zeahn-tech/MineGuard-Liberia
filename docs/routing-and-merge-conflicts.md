# Adding a page or route without merge conflicts

`src/main.tsx` used to hold every lazy page import and both portal route trees.
Every feature branch appended to the same lines, so each PR after the first
conflicted (#194, #195, #196).

Now:

- `src/routes/pages.ts` – lazy page registry, one per line, **alphabetical**. Insert yours in sorted position, never at the end.
- `src/routes/operatorRoutes.tsx` – `/operate/*` (company portal) routes.
- `src/routes/staffRoutes.tsx` – `/portal/*` (Ministry portal) routes.
- `src/main.tsx` – public routes and app bootstrap only.

Tests that assert on route wiring read it through `tests/helpers/app-source.ts`.
If `git merge main` still conflicts in these files, both sides are additive: keep both.

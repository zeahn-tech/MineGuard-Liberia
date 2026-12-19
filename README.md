# MineGuard Liberia

**National mining oversight, safety, compliance, environmental monitoring & intelligence platform.**

> Not an official Government of Liberia system. Designed for potential government adoption — no government approval, partnership, seal, dataset or statistic is claimed or implied.

Live app: <https://zeahn-tech.github.io/MineGuard-Liberia/>

MineGuard Liberia gives the Ministry, mining companies, workers and communities one platform for the mining-site registry, field inspections, incident management, the compliance chain (inspection → finding → corrective action → verification), environmental observations, community and worker reporting, an explainable site-risk engine and a national GIS map. Field operations are **offline-first**: submissions are persisted on-device before any network attempt and sync with idempotent dedupe.

Built with React 19 + Vite + TypeScript, a **Papery** editorial design system (paper `#F0EEE6`, ink accents, serif hierarchy), and **Supabase** (Postgres + Row Level Security, Auth, Storage, Realtime, Edge Functions). RLS policies, guard triggers and security-definer RPCs are the server-side authorization boundary; the interface never grants access by hiding buttons.

---

## Who it is for

| Audience | Entry point | What they do |
|----------|-------------|--------------|
| Communities and the public | `/report`, `/public` | Report a concern with a tracking code (no account needed), read Ministry-approved safety information, glossary and notices. An optional verified account (`/account`) tracks the person's own reports and feedback |
| Workers | `/voice` | Raise safety or labour concerns through **Worker Voice**, to their company or confidentially to the Ministry (two separate channels) |
| Company teams | `/operate` | Company workspace: sites, findings, corrective actions, incidents, JSAs, team and analytics. Join with an invitation (`/invitation`, `/join`) |
| Ministry staff | `/portal` | Administrators, supervisors and inspectors work within a geographic scope. Registrars use the licensing workspace at `/registry` |

## Features

| Area | What it does |
|------|--------------|
| Command Center & Oversight | Statistics computed from real data, never hardcoded; company oversight table with risk, recency and overdue indicators |
| Mining-site registry | Sites with codes (`MGL-<COUNTY>-0001`), status lifecycle, company site requests approved atomically, explainable risk scores |
| Field inspections | Configurable templates (Ministry-administered), GPS capture with accuracy, assignment-based inspector workflow, draft → review → approve/reject, revisions |
| Compliance chain | Findings, corrective actions and verification, plus a printable site action pack |
| Offline queue | Local drafts and submission queue for inspections, incidents and observations; auto-sync on reconnect; server-side `clientRef` dedupe; offline evidence bytes queued in IndexedDB; service worker precaches all build assets so every page works offline |
| Evidence | Photo/video/audio/document attachments (≤25MB) with captions and access-controlled downloads on inspections, incidents and observations |
| Incidents | Configurable types, severity, company-controlled status workflow |
| Job Safety Analysis | Company JSAs with supervisor review; Ministry JSA register at `/portal/jsa` |
| Environment | Observations with explicit verification states: observed / measured / verified / unverified / alleged |
| Community reports & feedback | Public submission, tracking code, human triage (a report is never an accusation); verified public accounts can link reports, send feedback and rate the service they received |
| Worker Voice | Company-directed and Ministry-confidential channels; the Ministry reviews its own channel separately |
| Emergency alerts | Supplementary coordination aid with opt-in web push. It does not replace sirens, radios or approved emergency procedures, and is not approved for operational use |
| Notices & push | Ministry notices to company administrators; opt-in, content-free general push notifications |
| Licence oversight | Register of company licence expiry and grace periods, warnings 30 days ahead, reasons required and audited |
| Public content | Draft → review → approved → published lifecycle with four-eyes publishing; approved statistics snapshots only |
| Analytics & exports | Company safety analytics with an anonymous national benchmark; scheduled CSV exports delivered in-app (email optional) |
| National map | Sites, incidents, observations and boundaries (national to community), verified data visually distinct from reports |
| Audit log | Append-only trail of consequential actions, geographically scoped for Ministry readers |
| Access control | Ministry roles (admin / supervisor / inspector / registrar), company roles (company admin, supervisor, safety officer, worker, …), public users and guests; geographic scope and company tenant isolation enforced by Postgres RLS and re-derived per call |
| Two-factor sign-in | TOTP authenticator support; accounts with a verified authenticator are held to an `aal2` session by the database itself (docs/34) |
| PWA | Installable, offline app shell, maskable icons |

## Quick start

```bash
bun install          # or npm install / pnpm install
bun run dev          # local dev server on :5173
bun run typecheck    # tsc -b --noEmit
bun run lint         # eslint .
bun test             # automated test suite (bun:test)
bun run test:e2e     # Playwright flow + accessibility tests (stubbed backend)
bun run build        # typecheck + production build to dist/
bun run verify       # typecheck + lint + build + tests
```

Copy `.env.example` for the optional build-time variables (for example the public VAPID key and the export-email switch).

## Database

The schema lives in `supabase/migrations/` (currently `0001` to `0116`, applied in filename order; each change ships with a rollback under `supabase/maintenance/` where one applies). Do **not** paste migrations into production by hand.

- **Production** migrations are applied only by the `Database migrations (production)` workflow (`db-migrate.yml`) from `main`: validate → plan (dry run) → apply, with the apply step waiting on the GitHub `production` environment approval. Setup, secrets and recovery: [`docs/db-deployment.md`](docs/db-deployment.md)
- **Staging** rehearsals use `db-rehearsal.yml` (manual)
- Migration numbering rules and clash handling: [`supabase/migration-policy.json`](supabase/migration-policy.json), [`supabase/migration-renumbering.md`](supabase/migration-renumbering.md)
- Supabase **Edge Functions** (`supabase/functions/`): `account-delete`, `ai-assist`, `company-admin-invite`, `emergency-dispatch`, `export-email`, `notify-push`, `report-evidence-upload`, `worker-voice-push`

The Supabase URL and anon key in `src/lib/supabase.ts` are public client identifiers by design. Never share the service-role key.

## Deployment

The frontend deploys to GitHub Pages through `.github/workflows/deploy-production.yml`:

1. **Settings → Pages → Source: GitHub Actions** (not "Deploy from a branch")
2. Merge to `main`. The CI gate (typecheck, lint, build, full test suite, RLS/security suites) runs first, then the production build, deployment and post-deploy verification

The build is repository-aware (it serves from `/<repo>/` on GitHub Pages; override with `PUBLIC_PATH=/custom/base/`). Routing uses `HashRouter`, so deep links need no server configuration. Any static host also works: `bun run build` and serve `dist/`.

> **Frontend deployment never applies database migrations.** Those are a separate, approval-gated step (see Database above and `docs/14_DEPLOYMENT_OPERATIONS.MD`).

> **Blank screen or `manifest.webmanifest` 404 after deploying?** GitHub Pages is serving the repository source instead of the built app. Confirm **Settings → Pages → Source** is **GitHub Actions**, confirm the **Deploy production** workflow ran green under **Actions**, then re-run it on `main` and hard-refresh.

### GitHub Actions

| Workflow | Trigger | Purpose |
|----------|---------|---------|
| `ci.yml` | pull requests to `main`, manual, reused by deploy | `Validate` (typecheck, lint, build, production-config build, bundle verification, full tests) and `rls-security-test`. Never deploys |
| `deploy-production.yml` | push to `main`, manual re-run | Runs the CI gate, builds and deploys the frontend to GitHub Pages |
| `db-migrate.yml` | push to `main` touching migrations or functions, manual | Validates and plans production migrations; applies them only after `production` environment approval, then deploys Edge Functions |
| `db-rehearsal.yml` | manual | Rehearses migrations against the staging project |
| `codeql.yml` | push and PR to `main`, weekly | Code scanning |
| `backup.yml` | nightly (+ Sunday drill), manual, **optional** | Encrypted database backups and restore drill; skipped until configured, never blocks a deploy |

`main` is protected: changes arrive by pull request with an up-to-date branch and both `Validate` and `rls-security-test` passing. Working in parallel with other contributors: [`docs/collaboration.md`](docs/collaboration.md).

Live-database tests (`tests/live-anon.test.ts`) are opt-in: `RUN_LIVE_TESTS=1 bun test tests/live-anon.test.ts`.

## Project structure

```
src/
  lib/           Data layer (backend.ts, backend-react.ts), Supabase client, types and the
                 client-side authorization mirror, offline queues, evidence, ratings, notices
  pages/         Landing, Auth, Ministry portal (/portal), company workspace (pages/operate),
                 registrar workspace (/registry), public pages, account, voice, emergency, safety
  routes/        Route tables for staff and operator areas
  components/    Shared components, shadcn/ui primitives in components/ui/
supabase/
  migrations/    Postgres schema: tables, RLS, guard triggers, security-definer RPCs, storage policies
  functions/     Edge Functions (see Database)
  maintenance/   Rollback and maintenance SQL
  cron/          Scheduled-job definitions
tests/           bun:test suites (including real-Postgres RLS suites); e2e/ holds Playwright specs
docs/            Engineering documentation (see below)
scripts/         Migration tooling, backup/restore, icon and seed generators
public/          Manifest, icons, service worker (sw.js)
```

## Documentation

`docs/` is the authoritative engineering record: master directive and product spec (00–01), architecture (system, database, security, offline, GIS, evidence, AI governance, design system, API; 02–10), implementation status and ADRs (11–12), test strategy, deployment and data governance (13–15), pilot readiness (16), and one document per later feature (17–34: performance baseline, multi-company administration, site status dashboard, UX states, emergency alerts, Worker Voice, Ministry Voice, public content, Public User release, company member controls, site codes, company analytics, service ratings, Ministry notices, audit follow-ups, metric definitions, scheduled exports, Ministry JSA register, `aal2` enforcement), plus `PUSH_NOTIFICATION_IMPLEMENTATION.md`, `db-deployment.md` and `collaboration.md`.

Requirement classifications are explicit (`IMPLEMENTED`, `VERIFIED`, `PROPOSED`, `REQUIRES GOVERNMENT/OWNER CONFIRMATION`). Functionality is never documented that does not exist.

## Security notes

- All access control lives in Postgres RLS policies, guard triggers and security-definer RPCs, never in config secrecy
- Role and scope live in `public.profiles` and are administrator-controlled; self-elevation is impossible (guard trigger plus the data layer)
- Public users are identified by the database (authenticated, non-anonymous, no staff role, no active company membership, not restricted), never by the browser; anonymous guests are read-only
- Accounts with a verified authenticator need an `aal2` session for the data API (restrictive `mg_aal2_required` policies), so a password alone is not enough even through direct API calls
- The audit log is append-only; community report submission is rate-limited inside the `submit_community_report` RPC; a report is a concern, never an accusation
- Evidence sits in a **private** storage bucket whose read policy re-derives role and tenant before any read
- Push notifications are opt-in and content-free; emergency alerts are a supplementary aid only

## License

See [LICENSE](./LICENSE).

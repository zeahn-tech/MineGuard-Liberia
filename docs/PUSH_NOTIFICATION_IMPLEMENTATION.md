# General push notifications — implementation record

Branch `feature/general-push-notifications`. Scope: nine approved *general* categories (a tenth, `inspection_assignment`, was added by 0082 and an eleventh, `inspection_decision`, by 0097 a twelfth, `ministry_notice`, by 0098 and a thirteenth, `help_ticket` (new problem reports, developers only, on by default for them), by 0108 — see doc 30 — and a fourteenth, `export_ready` (a scheduled export is ready to download in the app, Ministry staff who schedule exports only, on by default when they choose in-app delivery), by 0113 — see doc 32). Emergency alerts (`emergency-dispatch`, doc 21)
and Worker / Ministry Voice (`worker-voice-push`, docs 22 / 23) are **separate, unchanged pipelines**.

## 0. Status vocabulary (read this first)

| Word | Meaning here |
|---|---|
| **Implemented** | the code is in the branch |
| **Tested** | covered by an automated test that passes (`bun test`: 2084 pass, 7 skipped, 0 fail on this branch; `tsc`, `eslint` (0 errors) and `bun run build` pass) |
| **Deployed** | running in a Supabase project or hosting environment — **nothing here is deployed** |
| **Production-verified** | observed working on real devices against production — **nothing here is** |

| Capability | Implemented | Tested | Deployed | Production-verified |
|---|---|---|---|---|
| Preferences, outbox, enqueue, claim/record, lifecycle triggers (0062–0064, reconstructed from staging) | yes (on `main`) | yes (PGlite) | **unknown — not checked against production** | no |
| Owner-change delivery guard (0072) | yes | yes (PGlite) | no | no |
| Audience re-check at delivery: company admin / pending request / pending invitation / active membership (0074) | yes | yes (PGlite) | no | no |
| Emergency claim delivers only to the recipient's own device (0073, finding F3) | yes | yes (PGlite, regression in `emergency-alerts`) | no | no |
| `notify-push` Edge Function + dispatcher | yes | dispatcher logic only (fake sender); the Deno/web-push wiring is **not** executed by any test | no | no |
| Service worker general branch + click guard | yes | yes (sandboxed `vm`, fake registration) | no | no |
| Preferences card, layout bridge, sign-out cleanup | yes | logic + static wiring; **no rendered-UI or real-browser test** | no | no |
| Real push to a real device; mobile layout | — | **not tested** | no | no |

## 1. Architecture

```
business action ─► notifications row ─(trigger, never blocks the action)─► mg_push_enqueue ─► general_push_outbox
                                                                                             │ (idempotent: unique notification_id)
cron (1/min, secret) ─► notify-push ─► mg_push_claim (re-checks eligibility, rate limit, 6 h expiry, owner) ─► deliveries (leased 5 min)
                                      └► web-push (VAPID, content-free payload) ─► mg_push_record (current lease only)
device: sw.js ─► fixed wording + fixed route "./#/portal" ─► sign-in gate (RequireAuth) ─► in-app bell shows the real detail
```

Reused unchanged: `push_subscriptions`, VAPID helper (`_shared/push/vapid.ts`), endpoint validation (`endpointAllowed`, `mg_push_endpoint_allowed`),
status classification (404/410 expire, 429/5xx/network retry, other 4xx reject), `notifications` as the source of truth.

## 2. Database (all forward-only)

| Migration | Contents |
|---|---|
| `0062_push_subscription_lifecycle` | registration refused for guests / restricted / deleted; restriction or deletion revokes subscriptions; deletion scrubs secrets |
| `0063_general_push_notifications` | `push_preferences`, `general_push_outbox`, `general_push_deliveries`; all functions below; trigger on `notifications` |
| `0064_push_endpoint_policy` | https + allow-listed push services only |
| `0072_general_push_gap_fixes` (new) | see §6 finding F1. Rollback: `supabase/maintenance/rollback_0072_general_push_gap_fixes.sql` |
| `0073_emergency_claim_owner` (new) | see §6 finding F3: the **only** change to the emergency pipeline (one function, two marked additions). Rollback: `rollback_0073_emergency_claim_owner.sql` |
| `0074_general_push_audience` (new) | `mg_push_audience_ok` + claim skips `audience changed`. Rollback: `rollback_0074_general_push_audience.sql` (restore the 0072 claim **first**, then drop the helper) |

0062–0064 are **reconstructed** from staging (their headers say so): their hashes differ from whatever was applied. Treat production state as unverified (§8).

| Function | Caller | Purpose |
|---|---|---|
| `mg_push_categories()`, `mg_push_category_for(kind,key)`, `mg_push_rate_config()` | internal | the nine categories, notification-kind mapping, 5 / user / category / hour |
| `mg_push_prefs_get()`, `mg_push_prefs_set(jsonb)` | `authenticated` | own choices; default **off**; guests and restricted accounts refused |
| `mg_push_enqueue(uuid)` + trigger | owner / `service_role` | idempotent queueing; skips ineligible accounts and categories that are off |
| `mg_push_claim(int)`, `mg_push_record(...)` | `service_role` | delivery under a lease; only the current lease holder can record |
| `mg_push_prune(int)`, `mg_push_queue_stats()` | `service_role` | retention (≥ 7 days, default 30) and monitoring |
| `mg_push_subscription_owner_changed()` (0072) | trigger | fails queued deliveries when a device changes owner |
| `mg_push_audience_ok(user, notification)` (0074) | internal | company admin still admin of that company; request/invitation still pending; membership still active and the recipient's; malformed keys fail closed |

Tables have RLS on and **no** client grants; they are reachable only through these functions.

## 3. Categories

`company_invitation`, `company_join_request`, `join_decision`, `membership_decision`, `role_change`, `company_status`, `site_status`, `ca_deadline`, `ca_decision`.
Kept **in-app only**: employee information and changes, confidential incident details, community report details, Worker / Ministry Voice report information, any other
sensitive personal or organisational information. A test asserts no such category exists in the database, the Edge Function or the UI list; adding one needs a documented privacy review and approval.

## 4. Behaviour

* **Preferences**: Profile page (shared by company, registry, portal and account layouts) → "Push notifications". Per-category switches, default off, separate from the bell and from emergency / Voice policy.
* **Permission**: requested only when the person presses "Allow notifications on this device" (`enablePush`). Layouts mount a headless bridge that only *refreshes* an existing subscription.
* **One subscription per device** is shared with emergency alerts. The general card deliberately has no "turn off" button (it would also silence emergency alerts); it says where to do that.
* **Payload**: `{"v":1,"t":"gn","c":"<category>"}` — no text, ids, names or URLs. Wording (one identical sentence for every category, so a lock screen never reveals the kind of event) and route are fixed in `public/sw.js`; unknown category/version shows generic wording; a tap can only open the app (scope guard).
* **Sign-out** (`src/lib/push-lifecycle.ts`, migration 0090, **supersedes the revoke-on-every-sign-out rule**): the server decides through `mg_push_sign_out(endpoint, reason)` (3 s bound, any failure falls back to the safe default). *Idle timeout* and *deliberate sign-out on a personal device* keep the device registered but mark it **signed out** (`push_subscriptions.signed_out_at`); a signed-out device only ever receives content-free messages (general and Voice pushes already were; `mg_emergency_claim_push` now sends an **empty title**, so the service worker shows only "CRITICAL emergency alert — Open MineGuard for details"). *Deliberate sign-out on a shared device* (the default, `device_trust = 'shared'`) revokes the row and removes the browser subscription, as before. Signing back in clears the signed-out state. A browser remembers which account registered a subscription; a *different* account drops it and must opt in itself, and a different account taking over an endpoint never inherits the previous person's trust. Subscriptions created before this change have no marker and are adopted by the signed-in account.
* **The person's choice** ("This is my own phone: keep alerts on after I sign out"): a switch on both push cards (`PushDeviceTrust.tsx`, RPCs `mg_set_push_device_trust` / `mg_push_device_status`) and a one-time prompt at sign-out when push is on and the device is still shared (`sign-out-flow.ts`, `SignOutPushPrompt.tsx`): *Stay signed in* / *Sign out and stop alerts* / *It's my phone: keep alerts on*. The lookup is time-boxed (1.5 s); any failure or a not-yet-loaded prompt signs out normally. Mid-sign-in screens (cancel MFA / password reset) use `signOutNow` and never prompt.
* **Commanders** see who is reachable only while signed out (`push_signed_out` in `mg_emergency_dashboard`, a "Signed out, generic alert only" row and a per-person note). Such people are not counted as unreachable, and the page says they must sign in to read the alert.

## 5. Security controls and evidence

| Control | Evidence |
|---|---|
| No confidential content in payloads / lock screen | `general-push-dispatch` (payload is exactly `{v,t,c}`), `sw-general-push` (payload text/URL never displayed) |
| Fixed, validated routes; payload URL cannot steer navigation; out-of-scope click targets fall back to app root | `sw-general-push` |
| Auth before details | route `./#/portal` sits behind `RequireAuth`; the SW shows no detail |
| Eligibility re-checked at delivery (account, preference, notification still pending, audience, live subscription) | `general-push` DB suite |
| Restricted / deleted accounts: revoked, scrubbed, cannot register, never queued | `general-push` DB suite |
| Stale subscriptions: 404/410 expire; 6 h expiry; 5 attempts; leases | `general-push` + `general-push-dispatch` |
| Shared device: owner-change guard (0072), account-switch refusal | `general-push` (0072 test), `push-lifecycle` |
| Signed-out reachability (0090): sign-out matrix, trust ownership, empty emergency title, dashboard, privileges | `push-signed-out`, `sign-out-push-flow`, `sw-general-push` |
| HTTPS / allow-listed endpoints preserved | DB suite + dispatcher (private, loopback, IPv6, http never contacted) |
| Idempotent, never blocks the business action | `general-push` (double enqueue → one row; trigger swallows errors with a warning) |
| Function has no user door; own secret; secrets never logged | `general-push-dispatch` static checks |
| Emergency / Voice not modified | `git diff main -- supabase/functions/emergency-dispatch supabase/functions/worker-voice-push` is empty; their suites pass |

## 6. Findings

* **F1 (fixed, 0072)** `mg_push_claim` sent a queued message to whoever *currently* owned the subscription row, and `mg_register_push_subscription` moves an endpoint to the signed-in user. On a shared device a message queued for A could reach B.
* **F2 (fixed, client)** sign-out did not revoke the device's subscription, and `refreshPushRegistration` silently re-registered it for whoever signed in next.
* **F3 (fixed, 0073 — authorized separately)** the *emergency* claim `mg_emergency_claim_push` (0040) joined `push_subscriptions` by id without checking the subscription still belonged to the delivery's recipient: the same shared-device window as F1, for emergency alerts (whose payload includes the alert title). 0073 closes such rows as `service_rejected` ("not sent: device changed owner") and never returns them; signature, payload, privileges, leases and retry limits are unchanged. Regression test in `tests/emergency-alerts.test.ts`.
* **F4 (reviewed, no gap)** the Worker Voice claim (0053) resolves subscriptions at claim time by the recipient's own `user_id`; nothing to fix.

## 7. Required configuration (names only — never record values here)

| Item | Where | Notes |
|---|---|---|
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Edge Function secrets | the **same** pair `emergency-dispatch` uses; a different pair would invalidate existing subscriptions |
| `VITE_VAPID_PUBLIC_KEY` | build variable | same public key; without it the UI says push is not set up |
| `NOTIFY_PUSH_SECRET` | Edge Function secret | **new, its own** long random string; not shared with `WORKER_VOICE_PUSH_SECRET` or emergency secrets |
| scheduler | `supabase/cron/notify-push-sweep.sql` (commented template) | pg_cron + pg_net; every minute; header `x-sweep-secret` |

## 8. Deployment instructions (none performed; each step needs authorization)

1. **Read before writing.** `supabase migration list` against the target project and `select jobid, jobname, schedule, active from cron.job where jobname like 'mineguard-%'`. Record which of 0062, 0063, 0064 are applied. Never `db push` blindly (project memory: 0047–0054 were previously unrecorded remotely).
2. Rehearse on staging through the repo's migration pipeline (`scripts/db/cli.mjs`, `docs/db-deployment.md`): apply any of 0062–0064 that are missing, then 0072, 0073 and 0074 in order. Re-run `bun test tests/general-push.test.ts`.
3. Set `NOTIFY_PUSH_SECRET` (and confirm the three `VAPID_*` secrets exist). Do not print them.
4. Deploy `notify-push`. The `functions` step of `db-migrate.yml` now does this automatically (after the migrations apply, with `--no-verify-jwt`); set `NOTIFY_PUSH_SECRET` **before** the merge so it is usable at once (without it the function answers 401 and sends nothing). Manual alternative: `supabase functions deploy notify-push --no-verify-jwt --use-api`.
5. Call it once manually with the header; expect `{"ok":true,"claimed":0,...}`; a call without the header must return 401.
6. Create the cron job from the template only after step 1's listing shows no job with that name.
7. Merge the branch (**`main` auto-deploys the web app**; the service worker ships with it). Order matters little: before the DB is ready the card shows a plain "could not save" message and nothing is queued.
8. Device test: enable on a real Android and an iOS home-screen install; trigger each category with a test account; confirm lock-screen text, tap → sign-in → bell; sign out and confirm nothing arrives.
9. Fill in the Production-verified column above only after step 8.

## 9. Rollback

* Fastest stop: `select cron.unschedule('mineguard-notify-push-sweep');` — queued rows expire after 6 hours and are never pushed late.
* Remove delivery: delete the function (`supabase functions delete notify-push`).
* Database: run the rollback files in reverse order — `rollback_0074_…` (restore the 0072 claim first), `rollback_0073_…` (re-opens F3), `rollback_0072_…` (re-opens F1). Do **not** drop 0063 tables; the data is small and harmless.
* App: revert the merge commit; the previous `sw.js` ignores general payloads except as an "emergency-style" notification, so also unschedule the cron first.
* Kill switch for individuals: `update public.push_preferences set enabled = false where ...` (owner only).

## 10. Known limitations

* Audience re-check (0074) covers the kinds whose notification keys name an entity. Decisions about the recipient themself, membership removal and corrective actions are not re-checked beyond account, preference and "still pending" (corrective-action rows are resolved by the notification sync when they stop applying).
* Every tap opens the sign-in-gated `/portal` entry, then the role's home; there are no per-category deep links. This is deliberate: a deep link would need the role's area to be known before sign-in, and the payload may not carry it.
* Push is best-effort (no signal, battery saver, blocked notifications, iOS only for installed web apps); the bell is the full record.
* Between a claim and the push-service call there is an inherent few-second window; ownership is checked at claim time.
* The Worker Voice sweep secret / scheduler could not be verified from here (no production access); verify through an authorized environment.
* Not tested: real push delivery, real browsers, mobile layout (the card uses the existing `paper` / flex-wrap styling and is **unverified** on small screens); the Deno / `web-push` wiring of `notify-push` is not executed by any test.

## 11. Testing

`bun test` (all) · `bun test tests/general-push.test.ts tests/general-push-dispatch.test.ts tests/sw-general-push.test.ts tests/push-lifecycle.test.ts tests/general-push-client.test.ts` · `bunx tsc -b --noEmit` · `bunx eslint .` · `bun run build`.
Regression: `emergency-alerts`, `emergency-client`, `voice-push`, `worker-voice*`, `ministry-voice*`, `voice-hardening*`, `notifications` all pass.

## 12. Follow-ups (branch `feature/push-signin-prompt-and-emergency-sweep`)

**After-sign-in offer** (`GeneralPushBridge` → `PushSignInPromptView`, rules in `src/lib/push-lifecycle.ts`). After the layout refreshes this account's subscription, a one-tap card "Turn on notifications for this account?" appears only when: the browser already allows notifications for the site, this account has no subscription on this device (typically after a sign-out or an account switch), and the person has not said no. It never appears when the browser is blocking or has not been asked (so it can never become a back-door permission prompt), when push is unsupported or unconfigured, within 7 days of "Not now", or after the person turned push off on purpose (`disablePush` records an opt-out, cleared when they turn it on again). The choice is stored per account in this browser only. Only the button calls `enablePush`. Tested: `tests/signin-push-prompt.test.tsx` (logic, wiring, rendered view). Implemented and tested; **not deployed, not production-verified**.

**Emergency retry sweep** (`supabase/cron/emergency-dispatch-sweep.sql`). The template had a gap: `emergency-dispatch` is deployed **with** JWT verification, so Supabase's gateway rejects a cron call that carries no valid JWT before the function runs. The template now also sends the project's public anon key as `Authorization: Bearer`, which passes the gateway; the function then takes the sweep path on `x-sweep-secret` (checked before `Authorization`) and ignores the anon key. The deployment of `emergency-dispatch` is unchanged. Needs three placeholders: project ref, anon key, `EMERGENCY_SWEEP_SECRET` (its own secret). Tested statically (`tests/emergency-sweep-template.test.ts`); the cron job itself is **not created** (production action, needs the secret).

## 13. Reachability after sign-out (migration 0090)

**Problem.** Signing out, or the 30-minute idle timeout, revoked the device on the server, so a signed-out field worker silently received nothing, emergency alerts included, until they signed in again.

**Change.** See the *Sign-out* and *The person's choice* bullets above. Account restriction/deletion still revokes every subscription (0062); nothing widens who is notified or what a message says; the owner-change guards (0072, 0073) are unchanged.

**Residual risks, stated plainly.**
* A signed-out device on a *shared* phone that was never marked personal and timed out by inactivity still shows the generic alert text (no title, no site, no instructions) on its lock screen. That is the price of not losing the safety channel; the choice and the sign-out prompt let a person on a shared phone say no.
* If the sign-out request cannot reach the server (offline, session already expired), a *deliberate* sign-out removes the browser subscription (safe default); an *idle* sign-out cannot mark the row signed-out, so that device keeps receiving the normal alert until the person returns. Closing this needs a server-side staleness rule and is **not** part of 0090.
* A signed-out personal device has no expiry: it is cleaned up when the push service reports it gone, when the person turns notifications off, or when the account is restricted/deleted. A maximum signed-out age (for example 90 days) is a sensible follow-up.
* Not verified on real Android/iOS devices; the iOS web-app rules in section 9 still apply.

**Deploy.** Apply `0090_push_signed_out_reachability.sql` **before** the client (the new client calls `mg_push_sign_out`; against an older database a sign-out falls back to the safe default). Rollback: `supabase/maintenance/rollback_0090_push_signed_out_reachability.sql` (revokes signed-out devices, restores the previous function bodies, drops the columns; deploy the previous client with it).

## 14. App-icon badge (Badging API)

The installed app shows a number on its home-screen icon: how many things are waiting, never what they say (safe on a signed-out device).

* **App open, signed in:** `NotificationBell` sets the badge to the bell's unread count (`src/lib/app-badge.ts`, 0 clears it, capped at 99) and records it in a tiny cache entry (`mgbadge-v1`, deliberately not prefixed `mineguard-` so the shell upgrade never wipes it).
* **App closed:** the service worker adds one per push (all push kinds) to that stored count and sets the badge. Pushes are serialised so back-to-back arrivals are all counted; nothing is counted while a window is visible, because the page keeps the badge in step with the bell.
* **Sign-out** (manual or idle) clears it (`AppBadgeAuthSync`); opening the app already signed out does not, because pushes that arrived meanwhile are still waiting.
* **Best-effort:** an unsupported browser, notifications not allowed (iOS requires them) or a storage error never affects the alert itself.
* **Platforms:** iOS 16.4+ (home-screen app, notifications allowed) shows a number; Android Chrome follows the notification and many launchers show a dot rather than a number; desktop Chrome/Edge show a number. Not verified on real devices.

## Role targeting (0118)

Who may have each category, and how settings, queue and delivery enforce it, is in `docs/35_NOTIFICATION_ROLE_TARGETING.md`.

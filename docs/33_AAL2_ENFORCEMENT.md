# 33 — Server-side two-factor enforcement (migration 0115)

## What it guarantees
An account with a **verified authenticator** can use the data API only with a session that proved the second factor (JWT `aal = aal2`). A password alone — even through a direct API call that skips the app — gets nothing:

| Surface | How it is blocked at aal1 |
|---|---|
| Tables via REST, Realtime | restrictive policy `mg_aal2_required` on every `public` table |
| Files via the Storage API | the same policy on `storage.objects` |
| RPCs / `SECURITY DEFINER` functions (bypass RLS) | `mg_pre_request()`, registered as PostgREST's pre-request hook (`pgrst.db_pre_request` on role `authenticator`); answers **HTTP 403 `insufficient_aal`** |

Not affected: accounts with no verified authenticator, guests (anonymous sessions), `anon`, the service role (Edge Functions authenticate the caller themselves). Nobody is exempt for being a developer.

## How the app behaves
- Enrolling an authenticator makes the current session aal2, so nothing changes for the person who just set it up.
- A session that is aal1 for an enrolled account (a stale one from before 0115, or a password step not yet completed) is sent to the code screen by `RequireAuth` and the sign-in page; the code is verified by `mfaSignInVerify`.
- Queued offline work refused with `insufficient_aal` stays queued (retryable) and goes through after the code is entered.

## Safety design
- The hook **fails open** if its own check errors (the table policies still apply), so a fault cannot take the whole API down.
- `mg_aal2_satisfied()` treats a token with no `aal` claim as aal1 (GoTrue always sets it).
- Rollback without a deployment: `supabase/maintenance/disable_aal2_enforcement.sql` (removes the hook setting and all `mg_aal2_required` policies; idempotent; touches no data).

## New tables
`supabase/checks/security_posture.sql` fails the deployment if a `public` table lacks the policy. Add it in the same migration as the table:

```sql
select public.mg_require_aal2('public.my_new_table'::regclass);
```

## Rehearse before production
1. Run **Database rehearsal (staging)** on this branch (see `docs/db-deployment.md`): it applies 0115 to a copy of production's schema and runs the posture check, which now also asserts the policies and the hook.
2. On staging, with a test account that has an authenticator: sign in with the password only and confirm the app stops at the code screen; call any REST/RPC endpoint with that aal1 token and confirm HTTP 403 `insufficient_aal`; enter the code and confirm everything works.
3. Confirm the **developer** accounts (without an authenticator) still have full access, and with one, work at aal2.
4. Only then merge and approve the `production` environment.

## Known limits
- Views owned by the database owner (not `security_invoker`) are covered by the hook for REST calls but not by table policies.
- A deployment without PostgREST ≥ 9 pre-request support would skip the hook; the posture check requires the setting to be registered, not that it is honoured, so the staging test in step 2 is required.
- Recovery codes and WebAuthn are not implemented (a lost authenticator is removed by the program office).

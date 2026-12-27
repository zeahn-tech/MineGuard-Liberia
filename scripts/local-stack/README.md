# Verify migrations 0125 and 0126 on a disposable local Supabase

Writes and removes synthetic accounts. It refuses any target that is not on this machine. Needs Docker, the Supabase CLI,
`psql` and Node 22+.

```sh
supabase init            # only if supabase/config.toml is missing; do not commit it
# in supabase/config.toml set  [auth.mfa.totp] enroll_enabled = true, verify_enabled = true
# and raise [auth.rate_limit] sign_in_sign_ups, token_verifications for the test run
supabase start && supabase db reset
export SUPABASE_URL=http://127.0.0.1:54321
export SUPABASE_ANON_KEY=...            # from `supabase status`
export SUPABASE_SERVICE_ROLE_KEY=...    # from `supabase status`
node scripts/local-stack/verify-test-data.mjs     # run once per freshly reset database
```

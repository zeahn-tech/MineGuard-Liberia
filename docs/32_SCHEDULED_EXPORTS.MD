# 32 — Scheduled exports by email (migration 0112)

**Status:** built and tested; **nothing is emailed until you complete the steps below.** Schedules can be created in the app
before then; they simply wait.

## What it does
Ministry staff schedule a CSV that is emailed at **06:00 UTC (Liberia time)**, weekly (a weekday) or monthly (a day 1–28).

| Report | Who may schedule it |
|---|---|
| Company oversight (name, status, sites, open/overdue actions, incidents in 30 days, last inspection) | Administrators only |
| Licence expiry register (licence number, last valid day, state, days left) | Administrators, registrars, supervisors |

## Safety decisions
- **The file goes only to the owner's own sign-in email.** There is no recipient field, so a schedule cannot send company data to
  another address. (Sending to colleagues would be a separate, deliberate feature.)
- **Administrators only for company oversight.** That function respects row-level scope; a server-side run cannot reproduce a
  county-scoped view, so scoped roles are not offered it. The on-screen export also has risk-score and worker-report columns that
  are computed in the app; the emailed file has the server-side columns only.
- **Every run re-checks the owner** (active account, still allowed that report). If not, the schedule switches itself off and says why.
- The function is reachable only with its own secret; provider error bodies are never logged or stored; CSV cells that start with
  `= + - @` are neutralised against spreadsheet formula injection.
- A CSV in an inbox is outside MineGuard's control. Treat the emailed files as confidential.

## Setup (once; you do this, not the pipeline)
1. **Pick a mail provider.** The function uses **Resend** (https://resend.com): create an account, **verify a sending domain**, and
   create an API key with *sending access*.
2. **Set the Edge Function secrets** (Supabase → Edge Functions → Secrets):
   - `RESEND_API_KEY` — the key from step 1
   - `EXPORT_EMAIL_FROM` — e.g. `MineGuard Liberia <exports@your-verified-domain>`
   - `EXPORT_EMAIL_SECRET` — a new long random string, **not** reused from any other function
3. **Merge this PR.** The pipeline applies migration 0112 and deploys `export-email` (`--no-verify-jwt`, like `notify-push`). Until
   the secrets exist it answers 401 / "not configured" and claims nothing.
4. **Create the cron job** from `supabase/cron/export-email-sweep.sql` (fill the project ref and the secret). It ticks every 15 minutes;
   each schedule is claimed once, so it never sends twice.
5. **Test:** create a weekly schedule for today's weekday, run `update public.export_schedules set next_run_at = now()` for that row in
   the SQL editor, wait for the next tick, and check the inbox. Monitor with `select * from net._http_response order by created desc limit 10;`.

## Not included (ask if wanted)
Sending to other people; a "send now" button; the on-screen export's risk-score columns; other reports.

Rollback: `supabase/maintenance/rollback_0112_export_schedules.sql` (schedules are lost) and `unschedule` the cron job.

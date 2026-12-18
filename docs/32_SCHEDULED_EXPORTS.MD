# 32 — Scheduled exports: in the app or by email (migrations 0112 + 0113)

**Status:** built and tested. A schedule is delivered one of two ways, chosen when it is created:

| Delivery | Needs | Migration |
|---|---|---|
| **In the app** (a notification, then a download inside the signed-in app) | One cron job. **No mail provider, no domain, no secret.** | 0113 |
| **By email** (the CSV is emailed to the owner's own sign-in address) | A mail provider (Resend) with a verified sending domain, three secrets and its own cron job. | 0112 |

**Email is hidden in the app until it is set up:** the "By email" choice appears only when the app is built with `VITE_EXPORT_EMAIL_ENABLED=true`. Set that only after the email setup below is complete and tested; until then people can choose only "In the app", so nobody schedules an email that would never arrive. (The database still accepts email schedules, which is how migration 0112 shipped; the flag is a screen-level safeguard, and an email schedule only ever goes to its owner's own address.)

**Nothing is delivered until the matching setup below is done.** Schedules can be created in the app before then; they simply wait.

## What it does
Ministry staff schedule a CSV, delivered at **06:00 UTC (Liberia time)**, weekly (a weekday) or monthly (a day 1–28).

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

## Delivery in the app (migration 0113) — no domain or mail service needed

**How it works.** At 06:00 the owner gets a notification in the app's bell ("Your scheduled export is ready"), linking to *Scheduled
exports* (`/portal/exports`, or `/registry/exports` for registrars). If they allowed push notifications, their device also shows the
standard MineGuard message. Pressing **Download** builds the CSV at that moment, from the latest data, with the same authorised report
functions the email uses, run as the owner.

**Safety decisions (read before approving for production)**
- **The file is never stored and never sent anywhere.** The notification and the push message contain no report name, company, figure or
  file; the push message is the same fixed, content-free wording used by every other MineGuard push category. The CSV exists only in the
  browser of the signed-in owner who pressed Download.
- **Owner only.** `mg_export_download` serves a schedule only to its owner, only for in-app schedules, and re-checks at every call that
  the account is active and still allowed that report (an administrator-only report stops the moment the role changes).
- **Audited.** Every download writes `export_schedule.download` (who, which report, how many rows, when) to the audit log.
- **Rate limited.** At most 6 downloads per person per minute.
- **No new recipient path.** There is still no recipient field; the sweep only notifies the schedule's own owner.
- **Both channels never collide.** The email function claims email schedules only; the in-app sweep claims in-app schedules only.
- **Downloaded files are outside MineGuard's control.** Treat them as confidential, store them on managed devices, and delete them when done.
- Push is an optional convenience on top of the in-app notification. It uses the existing general push pipeline (rate limit, expiry,
  delivery-time eligibility check) and is **on by default only for a person who chooses in-app delivery**; they can turn it off under
  notification settings ("Scheduled exports ready", listed only for accounts that may schedule exports).

**Setup (once; you do this, not the pipeline)**
1. **Merge this PR.** The pipeline applies migration 0113. Nothing is delivered yet.
2. **Create the cron job** from `supabase/cron/export-notify-sweep.sql` (Database → Extensions: enable `pg_cron`). Check
   `select jobid, jobname, schedule, active from cron.job where jobname like 'mineguard-%';` first.
3. **Test:** create an in-app weekly schedule for any day, then in the SQL editor (as the project owner)
   `update public.export_schedules set next_run_at = now() where id = '<schedule id>';` and `select public.mg_export_notify_sweep();`
   (it returns `{"notified":1,...}`). Open the bell, follow the link, press **Download**.
4. **Push (optional):** needs the existing general push setup (VAPID keys, `NOTIFY_PUSH_SECRET`, `supabase/cron/notify-push-sweep.sql`).
   Without it, in-app delivery still works and the bell shows everything.

Rollback: `supabase/maintenance/rollback_0113_export_in_app_delivery.sql` (in-app schedules are lost; email schedules are kept), then
re-apply 0108 and 0112 as that file says, and `unschedule` the cron job.

## Delivery by email (migration 0112)

**Setup (once; you do this, not the pipeline)**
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
Sending to other people; a "send now" for email schedules (in-app schedules have Download); the on-screen export's risk-score columns; other reports.

Rollback: `supabase/maintenance/rollback_0112_export_schedules.sql` (schedules are lost) and `unschedule` the cron job.

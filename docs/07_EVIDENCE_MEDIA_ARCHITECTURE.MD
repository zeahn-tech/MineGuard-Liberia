# 07 — Evidence & Media Architecture

**Status:** backend + field attachment UI implemented (2026-09-23); offline
attach implemented (on-device queue, 2026-09-23); camera capture and batch
upload remain planned.

## Data model [IMPLEMENTED — extended 2026-10-06, EVD-1]

`evidence` collection: `storagePath` (Supabase Storage private bucket
`evidence`, path `{uid}/{evidenceRowId}__{fileName}`), `parentType`
(**inspection / incident / observation / community_report /
corrective_action** — the last two added by migration 0013), `parentId`,
`siteId` (**mandatory except community-report attachments**, which belong
to no site — migration 0013 made the column nullable for that staff-only
triage case), `kind` (photo/video/audio/document — derived from MIME),
`fileName`, `mimeType`, `sizeBytes`, `caption`, `capturedAt`,
`uploadedById`, **`sha256`** (lowercase-hex digest of the uploaded bytes,
CHECK-pinned format; null only for pre-0013 rows), `createdAt`.

The digest is computed twice independently — once when capture enters the
offline queue (recorded on the queued item), once by the data layer at
upload — and a mismatch is refused (`EVIDENCE_HASH_MISMATCH`) rather than
stored; queued replays re-hash their bytes first and refuse corruption
(`EVIDENCE_CORRUPT`, parked, never uploaded).

## Upload flow [IMPLEMENTED 2026-09-23]

`src/lib/backend.ts` `evidence.upload`, aligned with the corrected
`storage.rules` join contract:

1. The caller must have a role; the site must exist and be visible to the
   uploader (`canAccessSite`) — evidence can only be attached to records in
   the caller's scope. `siteId` is mandatory.
2. The metadata doc **id is generated first without a write** (`doc(collection(...))`)
   so the storage object name can embed it:
   `evidence/{uid}/{docId}__{fileName}`. `storage.rules` parses the doc id
   from the object name and joins it back to this metadata doc on every read
   to re-derive role + tenant.
3. Bytes upload to that path (25MB cap re-checked server-side by rules).
4. The metadata doc is created exactly once via `setDoc` — rules forbid
   evidence updates (`allow update: if false`), so patching after the fact is
   impossible by design; the create carries the final `storagePath`.
5. The write is audit logged with kind and parent type.

## Rules [IMPLEMENTED]

1. Bytes exist in Cloud Storage before the metadata record is readable; a
   device-local URI is never persisted as a media reference. Offline captures
   are held in an on-device IndexedDB queue and only become evidence records
   after the real upload succeeds (see Field UI).
2. Size limit of 25 MB enforced in the data layer *and* server-side.
3. Uploads and metadata writes are authenticated; the uploader identity and
   timestamp are stored server-side (provenance).
4. Every evidence write is audit logged.
5. Storage reads re-derive the caller's role/tenant from `/users/{uid}` and
   join the object to its metadata doc (no role-blind reads).

## Field UI [IMPLEMENTED 2026-09-23]

`src/components/EvidenceSection.tsx`, wired into all three record detail
pages — inspection (`/portal/inspections/:id`), incident
(`/portal/incidents/:id`) and environmental observation
(`/portal/environment/:id`):
- Attach photo/video/audio/document (max 25MB) with optional caption.
- Thumbnail grid with kind, size, timestamp, caption; click-to-open via
  `evidence.getUrl`.
- Visible to staff and to operators on their own sites' records; upload
  hidden for unassigned accounts (server still re-checks).
- **Offline attach [IMPLEMENTED 2026-09-23 — extended 2026-10-06]** —
  when offline, or on a connectivity failure (never on a policy denial),
  the file bytes are saved in the on-device IndexedDB queue
  (`src/lib/offline-evidence.ts`) and rendered as "queued for upload".
  Session 4: every enqueue computes + records the SHA-256 (verified before
  each replay), failures are classified with jittered exponential backoff
  up to a max attempt count (then parked, never dropped), a file whose
  parent was created offline waits on its `parentRef` and uploads once the
  parent receives its server id, and a device that cannot persist the bytes
  raises `NotSavedError` so the file shows FAILED instead of "saved on
  device". The queue manager (doc 05) lists, retries, exports and discards
  queued files with confirmation. Because the evidence list rule is
  parent-joined and cannot be watched safely by a generic collection
  listener, the section refreshes via a post-upload nonce rather than a
  live watcher.

## Serving and ACL [IMPLEMENTED — mint gate, 2026-09-26]

`evidence.getUrl` requires authentication and now mints through the
`evidence_url` SECURITY DEFINER RPC (migration 0006): the server re-derives
the caller's CURRENT role/tenant (`mg_can_access_site`) at every mint, clamps
the TTL server-side (client requests 120s; hard bounds 30–300s), logs the
mint to the definer-only `evidence_url_audit` table, and only then returns
the storage path for signing. The storage-layer read policy (metadata join +
`mg_can_access_site`) remains the second, independent layer. Since migration
0013 the mint gate, the storage read policy AND the metadata read policy all
admit **site-less** rows for staff accounts only — one predicate across every
evidence read path. A leaked link
expires in ≤120s; a permission change refuses the next mint immediately.
Full rationale and residuals: doc 04, "File access"; test coverage:
`tests/evidence-url.test.ts`.

## Retention [PROPOSED — REQUIRES GOVERNMENT CONFIRMATION]

Evidence retention schedules, legal hold, and export-for-proceedings workflows
depend on the adopting institution's records policy and are not implemented.

## Reporter evidence for community reports (migration 0077)

Two different kinds of file can now sit on one community report, and they are kept apart on purpose:

| | Reporter evidence | Staff verification evidence |
|---|---|---|
| Who sends it | The person who made the report, with the tracking code | Signed-in Ministry staff (admin, supervisor, inspector) |
| Status | Unverified claim, unscanned | Part of the reviewer's own case file |
| Table / bucket | `report_attachments` / `report-uploads` | `evidence` / `evidence` (unchanged) |
| Who can read | Staff only (RLS, storage policy, audited open RPC) | Unchanged |

How a reporter upload works: the report is saved first and returns its tracking code; each file then goes to the `report-evidence-upload` Edge Function (no login, tracking code is the credential, same trust model as `rate_report_by_code`). The database decides whether the report can still take a file: still awaiting triage, within 72 hours of submission, at most 5 files and 30 MB, 10 MB per file, 20 files a minute per network. "Unknown code", "already in review" and "expired" get one identical answer. The function checks what the file really is from its bytes (photos, short video, audio and PDF only), removes metadata from photos (JPEG, PNG, WebP: EXIF, GPS, XMP, text and time chunks), hashes the stored bytes, stores them and records a row with a generic label such as `photo-1.jpg`. No original file name and no uploader identity is stored. The browser also shrinks photos before sending.

Honest limits: video, audio and PDF are stored as received and may carry location or device data (the form says so). There is no antivirus engine unless `REPORT_SCAN_URL` is configured: files get built-in content checks only (hidden scripts/programs, active PDF content, broken media structure), and a file that could not be fully inspected is recorded `unscanned`; staff always see exactly what ran. A reporter cannot add files after the page is closed or after triage begins. Deleting a community report cascades to its file rows but not to the bytes in the bucket.

Deploy order: 0077 is applied first; the production pipeline (`db-migrate.yml`, `functions` job, after the `production` approval) then deploys `report-evidence-upload` with `--no-verify-jwt` (reporters have no login). `INVITE_ALLOWED_ORIGIN` must be set as a Supabase secret (it is shared with the other public-facing functions). Manual equivalent: `supabase functions deploy report-evidence-upload --no-verify-jwt --use-api`. Until the function exists, the form still submits the report and tells the reporter the files could not be sent. Rollback: `supabase/maintenance/rollback_0077_report_attachments.sql`. Tests: `tests/report-attachments.test.ts`, `report-evidence-handler.test.ts`, `report-evidence-client.test.ts`.

### How staff view reporter files (same design as inspection and incident evidence)
The staff card ("Reporter evidence", `ReporterEvidenceSection`) mirrors `EvidenceSection`'s evidence cards: a **photo** is shown inside the card (its link is fetched automatically; loading, error with "Try again", and "Reload" states); a **PDF** or any other file gets an icon tile with **Open** (the browser's own viewer, in a new tab) and **Download**; every file has both buttons. Differences, on purpose, because the files come from the public: only photos are drawn inside the app (they were re-written by the server with metadata removed and cut at their end marker); PDFs open in a new tab rather than inside the card; video and audio are opened or downloaded, not played in the card; a file flagged `quarantined` is never fetched or opened; every file shows its safety-check label. Each link is made through `mg_report_attachment_url`, so every view, open and download is audited (a photo's inline view logs one open when the card appears). Links last 120 s. The "download-only, never rendered inline" wording in the header comment of migration 0077 is superseded by this section (an applied migration is not edited).


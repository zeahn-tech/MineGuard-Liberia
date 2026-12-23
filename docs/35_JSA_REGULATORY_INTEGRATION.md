# JSA regulatory integration (Phase 3)

## Migrations
- 0119: optional JSA references on findings and incidents, related-record lookups, in-app notifications, risk report, review history.
- 0120: `jsa_review` push category, built on 0118 role targeting. Off until a person turns it on. Active company administrators, site managers, safety officers and supervisors of approved companies only. Workers get the in-app notice only.
- 0121: JSA photos, incident JSA declaration, incident / corrective-action links.

## Rules
- A JSA needs at least 1 photo to be submitted and holds at most 3 (JPEG, PNG or WebP, 10 MB). Self-approving roles included. Photos are fixed once submitted.
- A new incident entered by a person references a JSA or records why none applied. It never requires a JSA to exist. Reports queued offline before this rule replay as `legacy_offline_report`.
- Only Ministry staff link an existing corrective action to an incident at the same site. Actions are still created through findings.
- Company users see only records that explicitly refer to a JSA and that they can already read; no Ministry same-day context.
- Unchanged: who may review, and automatic approval for company administrators, site managers and safety officers.

## Not decided
Ministry visibility of drafts (kept: submitted only), legal JSA requirements, a "requires attention" workflow.

## Limits
Offline reporters may be unable to load the JSA list, so can only give a reason. Escalation-created incidents have no declaration until staff add one. Removing a photo before submission is not audited.

## Deployment
1. Catch staging up with main's migrations.
2. Apply 0119, 0120, 0121 to staging and test; deploy the Edge Function that uses `_shared/push/general.ts`.
3. Merge (front end deploys), then apply to production promptly. Browsers on an old cached build cannot file incidents or submit JSAs after 0121 until they update.

## Rollback
Run `supabase/maintenance/rollback_0121…`, then `0120…`, then `0119…`. 0121 drops photo records, declarations and links: export first. Image files and the bucket remain.

## Migration 0122

Ministry staff do not read company drafts (including returned JSAs being revised). A recorded photo file cannot be deleted or replaced. The register search also matches hazard wording. Audit entries describing a draft state are never shown to Ministry staff. A photo record requires an uploaded file. AI-assisted JSAs need a reviewer.

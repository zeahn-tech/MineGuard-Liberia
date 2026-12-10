-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0089 — the Inspections list knows which rows
-- came from an assignment.
--
-- Inspectors now start from assignments (0088); administrators and supervisors
-- can still record an unscheduled inspection, and every inspection that
-- pre-dates 0079 has no assignment. Staff need to SEE which is which, so the
-- list row gains one key, 'assignmentId' (null = unassigned).
--
-- Purely additive: same function, same signature, same ordering and paging; one
-- extra key in the JSON each row already returns, so existing clients ignore it.
-- CREATE OR REPLACE keeps the grants 0014 / 0011 set.
--
-- Idempotent. ROLLBACK: re-run the mg_inspections_page definition from 0014.
-- ===========================================================================

begin;

create or replace function public.mg_inspections_page(
  p_before timestamptz default null,
  p_before_id uuid default null,
  p_limit integer default 500
)
returns setof jsonb
language sql
stable
security invoker
set search_path = public
as $mg$
  select jsonb_build_object(
    '_id', i.id,
    'siteId', i.site_id,
    'siteCode', s.code,
    'siteName', s.name,
    'county', s.county,
    'status', i.status,
    'submittedAt', case when i.submitted_at is null
                        then null
                        else extract(epoch from i.submitted_at) * 1000 end,
    'createdAt', extract(epoch from i.created_at) * 1000,
    'inspectorId', i.inspector_id,
    'assignmentId', i.assignment_id,
    'cursorAt', extract(epoch from i.created_at) * 1000,
    'cursorId', i.id::text
  )
  from public.inspections i
  join public.sites s on s.id = i.site_id
  where (p_before is null
         or (i.created_at, i.id) < (p_before, p_before_id))
  order by i.created_at desc, i.id desc
  limit coalesce(greatest(p_limit, 1), 500)
$mg$;

commit;

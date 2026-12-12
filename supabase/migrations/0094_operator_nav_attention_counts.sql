-- ============================================================================
-- MINEGUARD LIBERIA — migration 0093: "needs attention" counts for the COMPANY portal menu (forward-only)
--
-- Companion to 0092 (staff portal). mg_operator_nav_attention_counts() returns how many items are waiting on each row of the
-- company (operator) menu, in one call. A count says HOW MANY, never WHAT.
--
--   team             join requests waiting for the company administrator ('pending' members of their own company)
--   findings         findings 'open' at the company's sites (nobody has acknowledged them yet)
--   corrective_actions  corrective actions 'open', 'in_progress' or 'escalated' at the company's sites (the company has to act)
--   emergency        emergency alerts 'active' that this person can see
--   voice_review     Worker Voice reports 'received' that this person is allowed to review (the table's own policy decides)
--
-- WHO SEES WHAT. SECURITY INVOKER: every count goes through the caller's own row-level security. The function answers only
-- for company (operator) accounts; Ministry staff and anonymous callers get zeros / nothing. The team count additionally
-- requires the caller to be an active company administrator of that company, checked inline from the caller's own membership row
-- (the read policy alone would also admit Ministry oversight, and no helper function is needed).
-- "Ministry requests" is deliberately not counted: its table is closed to direct reads and is not worth a privileged function.
-- Rollback: supabase/maintenance/rollback_0093_operator_nav_attention_counts.sql
-- ============================================================================

begin;

create or replace function public.mg_operator_nav_attention_counts()
returns jsonb
language sql stable security invoker set search_path = public
as $mg$
  select case
    when auth.uid() is null then '{}'::jsonb
    when coalesce((select role::text from public.mg_profile()), '') <> 'operator' then
      jsonb_build_object('team', 0, 'findings', 0, 'corrective_actions', 0, 'emergency', 0, 'voice_review', 0)
    else jsonb_build_object(
      'team',
        (select count(*) from public.organization_members m
          where m.status = 'pending' and m.user_id <> auth.uid()
            and exists (select 1 from public.organization_members a
                         where a.user_id = auth.uid() and a.organization_id = m.organization_id
                           and a.org_role = 'company_admin' and a.status = 'active')),
      'findings',
        (select count(*) from public.findings where status = 'open'),
      'corrective_actions',
        (select count(*) from public.corrective_actions where status in ('open','in_progress','escalated')),
      'emergency',
        (select count(*) from public.emergency_alerts where status = 'active'),
      'voice_review',
        (select count(*) from public.worker_voice_reports where status = 'received')
    ) end
$mg$;

revoke all on function public.mg_operator_nav_attention_counts() from public, anon;
grant execute on function public.mg_operator_nav_attention_counts() to authenticated;

commit;

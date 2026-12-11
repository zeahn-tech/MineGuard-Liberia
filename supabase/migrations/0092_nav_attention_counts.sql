-- ============================================================================
-- MINEGUARD LIBERIA — migration 0092: "needs attention" counts for the portal navigation (forward-only)
--
-- WHAT. mg_nav_attention_counts() returns one small JSON object with how many items are waiting on each tab of the staff
-- portal's side menu / mobile drawer, so the menu can show a count badge on a row (e.g. a company's new site registration
-- request appears on "Site Requests"). One call for the whole menu instead of one query per tab.
--
-- WHAT A COUNT MEANS (a count says HOW MANY are waiting, never WHAT):
--   companies          organizations in 'pending_review'                       (administrator only)
--   site_requests      site_registration_requests in 'pending'
--   inspections        inspections 'submitted' or 'under_review'               (reviewers: admin / supervisor)
--   corrective_actions corrective actions 'submitted' or 'escalated', plus open / in-progress ones past their due date (reviewers)
--   incidents          incidents 'reported' (nobody has taken them up yet)     (reviewers)
--   emergency          emergency alerts 'active'
--   community          community reports 'submitted'                           (reviewers)
--   feedback           public feedback 'new'                                   (reviewers; the table's own policy)
--   voice_ministry     Ministry worker-voice reports 'received'                (Ministry reviewers; the table's own policy)
--
-- WHO SEES WHAT. SECURITY INVOKER: every count is read through the caller's own row-level security, so a scoped regulator
-- counts only what they could already open. Nothing is widened, no row content is returned. Anonymous callers get nothing.
--
-- REALTIME. site_registration_requests and public_feedback are added to the supabase_realtime publication (only when missing)
-- so a new request moves the badge without a refresh. ministry_voice_reports is deliberately NOT published: its rows are
-- confidential and the badge catches up on the next refresh / return to the app.
-- Rollback: supabase/maintenance/rollback_0092_nav_attention_counts.sql
-- ============================================================================

begin;

create or replace function public.mg_nav_attention_counts()
returns jsonb
language sql stable security invoker set search_path = public
as $mg$
  select case when auth.uid() is null then '{}'::jsonb else jsonb_build_object(
    'companies',
      case when public.mg_is_admin()
        then (select count(*) from public.organizations where status = 'pending_review') else 0 end,
    'site_requests',
      (select count(*) from public.site_registration_requests where status = 'pending'),
    'inspections',
      case when public.mg_is_reviewer()
        then (select count(*) from public.inspections where status in ('submitted','under_review')) else 0 end,
    'corrective_actions',
      case when public.mg_is_reviewer()
        then (select count(*) from public.corrective_actions
               where status in ('submitted','escalated')
                  or (status in ('open','in_progress') and due_at < now())) else 0 end,
    'incidents',
      case when public.mg_is_reviewer()
        then (select count(*) from public.incidents where status = 'reported') else 0 end,
    'emergency',
      (select count(*) from public.emergency_alerts where status = 'active'),
    'community',
      case when public.mg_is_reviewer()
        then (select count(*) from public.community_reports where status = 'submitted') else 0 end,
    'feedback',
      (select count(*) from public.public_feedback where status = 'new'),
    'voice_ministry',
      (select count(*) from public.ministry_voice_reports where status = 'received')
  ) end
$mg$;

revoke all on function public.mg_nav_attention_counts() from public, anon;
grant execute on function public.mg_nav_attention_counts() to authenticated;

do $$
declare t text;
begin
  if not exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    return; -- no Realtime in this environment
  end if;
  foreach t in array array['site_registration_requests', 'public_feedback'] loop
    if to_regclass(format('public.%I', t)) is not null
       and not exists (select 1 from pg_publication_tables
                        where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = t) then
      execute format('alter publication supabase_realtime add table public.%I', t);
    end if;
  end loop;
end $$;

commit;

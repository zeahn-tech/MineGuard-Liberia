-- ============================================================================
-- MINEGUARD LIBERIA — migration 0094: "needs attention" counts for the COMPANY portal menu (forward-only)
--
-- Companion to 0092 (staff portal). mg_operator_nav_attention_counts() returns how many items are waiting on each row of the
-- company (operator) menu, in one call. A count says HOW MANY, never WHAT.
--
--   team               join requests waiting for the company administrator ('pending' members of their own company)
--   findings           findings 'open' at the company's sites (nobody has acknowledged them yet)
--   corrective_actions corrective actions 'open', 'in_progress' or 'escalated' at the company's sites (the company has to act)
--   emergency          emergency alerts 'active' that this person can see
--   voice_review       Worker Voice reports 'received' that this person is allowed to review (the table's own policy decides)
--   site_requests      the Ministry's DECISIONS (approved / declined) on this company's site requests that the company
--                      administrator has not opened yet. Cleared when they open the page (mg_nav_mark_seen). Decisions made
--                      before this migration was written are not counted.
--   ministry_requests  Ministry requests to this company that are 'open' (the company has not answered, or the Ministry
--                      followed up). Company administrators only.
--
-- WHO SEES WHAT. The main function is SECURITY INVOKER: every count goes through the caller's own row-level security. It
-- answers only for company (operator) accounts; Ministry staff get zeros, anonymous callers nothing. Team, site-request and
-- Ministry-request counts also require the caller to be an ACTIVE company administrator, checked from the caller's own
-- membership row. The one table that clients cannot read (ministry_company_requests) is counted by a tiny SECURITY DEFINER
-- helper that returns a single number for the caller's own company and nothing else.
--
-- "SEEN". nav_seen holds one row per person and menu item (when they last opened it). Each person reads and writes only their
-- own rows, and only for the keys listed below.
-- Rollback: supabase/maintenance/rollback_0094_operator_nav_attention_counts.sql
-- ============================================================================

begin;

-- 1. Per-person "last opened" marks ------------------------------------------------------------------------------------
create table if not exists public.nav_seen (
  user_id uuid not null references auth.users(id) on delete cascade,
  key     text not null check (key in ('operator_site_requests')),
  seen_at timestamptz not null default now(),
  primary key (user_id, key)
);
alter table public.nav_seen enable row level security;
revoke all on table public.nav_seen from public, anon;
grant select, insert, update on table public.nav_seen to authenticated;

drop policy if exists "nav seen own read" on public.nav_seen;
create policy "nav seen own read" on public.nav_seen for select to authenticated using (user_id = auth.uid());
drop policy if exists "nav seen own insert" on public.nav_seen;
create policy "nav seen own insert" on public.nav_seen for insert to authenticated with check (user_id = auth.uid());
drop policy if exists "nav seen own update" on public.nav_seen;
create policy "nav seen own update" on public.nav_seen for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

create or replace function public.mg_nav_mark_seen(p_key text)
returns void
language sql security invoker set search_path = public
as $mg$
  insert into public.nav_seen (user_id, key, seen_at)
  select auth.uid(), p_key, now() where auth.uid() is not null
  on conflict (user_id, key) do update set seen_at = excluded.seen_at
$mg$;
revoke all on function public.mg_nav_mark_seen(text) from public, anon;
grant execute on function public.mg_nav_mark_seen(text) to authenticated;

-- 2. Open Ministry requests for the caller's own company (single number; the table itself stays closed) -----------------
create or replace function public.mg_operator_open_ministry_requests()
returns integer
language sql stable security definer set search_path = public
as $mg$
  select case when auth.uid() is null then 0 else (
    select count(*)::integer from public.ministry_company_requests q
     where q.status = 'open'
       and exists (select 1 from public.organization_members a
                    where a.user_id = auth.uid() and a.organization_id = q.organization_id
                      and a.org_role = 'company_admin' and a.status = 'active')) end
$mg$;
revoke all on function public.mg_operator_open_ministry_requests() from public, anon;
grant execute on function public.mg_operator_open_ministry_requests() to authenticated;

-- 3. The company menu counts ---------------------------------------------------------------------------------------------
create or replace function public.mg_operator_nav_attention_counts()
returns jsonb
language sql stable security invoker set search_path = public
as $mg$
  select case
    when auth.uid() is null then '{}'::jsonb
    when coalesce((select role::text from public.mg_profile()), '') <> 'operator' then
      jsonb_build_object('team', 0, 'findings', 0, 'corrective_actions', 0, 'emergency', 0, 'voice_review', 0,
                         'site_requests', 0, 'ministry_requests', 0)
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
        (select count(*) from public.worker_voice_reports where status = 'received'),
      'site_requests',
        (select count(*) from public.site_registration_requests r
          where r.status in ('approved','rejected')
            and r.decided_at > coalesce((select s.seen_at from public.nav_seen s
                                          where s.user_id = auth.uid() and s.key = 'operator_site_requests'),
                                        timestamptz '2026-12-12 00:00:00+00')
            and exists (select 1 from public.organization_members a
                         where a.user_id = auth.uid() and a.organization_id = r.organization_id
                           and a.org_role = 'company_admin' and a.status = 'active')),
      'ministry_requests',
        public.mg_operator_open_ministry_requests()
    ) end
$mg$;

revoke all on function public.mg_operator_nav_attention_counts() from public, anon;
grant execute on function public.mg_operator_nav_attention_counts() to authenticated;

commit;

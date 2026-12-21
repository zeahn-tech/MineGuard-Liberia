-- ===========================================================================
-- ROLLBACK of migration 0118 (role-targeted notification categories). Not in supabase/migrations.
--   * drops mg_push_category_eligible, mg_ca_notice_eligible and mg_push_categories_mine
--   * puts the browser-side insert back (grant + policy "notifications insert own") and the invoker version of mg_notifications_sync
-- Then RE-APPLY, in this order (all are idempotent; they restore mg_push_prefs_get, mg_push_prefs_set, mg_push_enqueue and
-- mg_push_audience_ok as they were before 0118):
--     0063_general_push_notifications.sql, 0072_general_push_gap_fixes.sql, 0074_general_push_audience.sql,
--     0082_assignment_notifications.sql, 0097_inspection_decision_notifications.sql, 0098_ministry_notices.sql,
--     0108_help_ticket_notifications.sql, 0113_export_in_app_delivery.sql
-- (run the settings, queue and delivery functions only after the drops below, so nothing refers to a dropped function)
-- After that remove the history row:
--     delete from supabase_migrations.schema_migrations where version = '0118';
-- Nothing in public.notifications, push_preferences or general_push_outbox is touched by 0118 or by this script.
-- ===========================================================================
begin;

-- the settings, queue and delivery functions must stop calling the eligibility function before it can be dropped:
-- re-apply the migrations listed above FIRST in the same session if the drops below report a dependency.
drop function if exists public.mg_push_categories_mine();

create or replace function public.mg_notifications_sync(p_items jsonb)
returns jsonb
language plpgsql
volatile
security invoker
set search_path = public
as $mg$
declare
  uid       uuid := auth.uid();
  n_in      integer;
  n_new     integer := 0;
  n_resolve integer := 0;
begin
  if uid is null then
    raise exception 'UNAUTHENTICATED: sign in to sync notifications';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'INVALID_INPUT: p_items must be a JSON array';
  end if;
  n_in := jsonb_array_length(p_items);
  if n_in > 500 then
    raise exception 'INVALID_INPUT: at most 500 notifications per sync';
  end if;

  with ins as (
    insert into public.notifications
      (user_id, source_key, kind, severity, title, body, link_to, event_at)
    select uid, i.source_key, i.kind, i.severity, i.title,
           coalesce(i.body, ''), i.link_to, i.event_at
      from jsonb_to_recordset(p_items) as i(
             source_key text, kind text, severity text, title text,
             body text, link_to text, event_at timestamptz)
    on conflict (user_id, source_key) do nothing
    returning 1
  )
  select count(*) into n_new from ins;

  with upd as (
    update public.notifications n
       set resolved_at = now()
     where n.user_id = uid
       and n.kind = 'ca_deadline'
       and n.resolved_at is null
       and not exists (
             select 1
               from jsonb_to_recordset(p_items) as i(source_key text)
              where i.source_key = n.source_key)
    returning 1
  )
  select count(*) into n_resolve from upd;

  return jsonb_build_object('received', n_in, 'inserted', n_new, 'resolved', n_resolve);
end
$mg$;
revoke execute on function public.mg_notifications_sync(jsonb) from public, anon;
grant execute on function public.mg_notifications_sync(jsonb) to authenticated;

drop policy if exists "notifications insert own" on public.notifications;
create policy "notifications insert own" on public.notifications
  for insert to authenticated
  with check (user_id = auth.uid());
grant insert on public.notifications to authenticated;

-- now re-apply 0063 ... 0113 (see the list at the top), then drop the two helpers:
--   drop function if exists public.mg_push_category_eligible(uuid, text);
--   drop function if exists public.mg_ca_notice_eligible(uuid);
commit;

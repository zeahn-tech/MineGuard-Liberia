-- ============================================================================
-- MINEGUARD LIBERIA — migration 0081: an assignee must be able to work at the site
--
-- 0079 (assignments) checked that the assignee is STAFF, but not that they can
-- open the site's inspection. Assigning a county inspector to a site in another
-- county produced an assignment they could never start (the row-level security
-- on inspections refused it when they tried). Now:
--
--  * mg_staff_can_access_site(user, site): the staff branch of the site-access
--    rule evaluated for ANOTHER user (admin everywhere; supervisor/inspector by
--    national / county / regional / district scope or an explicit site
--    assignment; deleted or restricted accounts never).
--  * Creating an assignment is refused with ASSIGNEE_NO_ACCESS otherwise.
--  * mg_assignable_staff(p_site) lists only people who can work at that site,
--    so the picker never offers someone the database would then reject.
--
-- Separate from 0079 because 0079 is already applied; idempotent.
-- ============================================================================

begin;

-- ---------------------------------------------------------------------------
-- Can THIS user (not the caller) work at THIS site? Mirrors the staff branch of
-- mg_can_access_site_row (admin = everywhere; supervisor/inspector by scope or
-- an explicit site assignment). An assignment is only valid for someone who
-- could actually open the site's inspection when they start it.
-- ---------------------------------------------------------------------------
create or replace function public.mg_staff_can_access_site(p_user uuid, p_site uuid)
returns boolean
language sql
stable
security definer set search_path = public
as $$
  select coalesce((
    select p.role = 'admin'
        or (p.role in ('supervisor', 'inspector') and (
              p.scope = 'national'
           or (p.scope = 'county' and p.county = s.county)
           or (p.scope = 'regional' and exists (
                 select 1
                   from public.admin_areas c
                   join public.admin_areas r on r.id = c.parent_id
                  where c.level = 'county' and c.name = s.county and r.id = p.scope_area_id))
           or (p.scope = 'district' and exists (
                 select 1
                   from public.admin_areas d
                  where d.level = 'district' and d.id = p.scope_area_id
                    and d.name = s.district
                    and d.parent_id = (select a.id from public.admin_areas a
                                        where a.level = 'county' and a.name = s.county)))
           or exists (select 1 from public.site_assignments sa
                       where sa.user_id = p.id and sa.site_id = s.id)
        ))
      from public.profiles p
      join public.sites s on s.id = p_site
     where p.id = p_user and p.deleted_at is null and p.restricted_at is null
  ), false)
$$;

create or replace function public.mg_guard_assignment()
returns trigger
language plpgsql
security definer set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    if not public.mg_is_reviewer() then
      raise exception 'FORBIDDEN: only an administrator or supervisor can assign inspections';
    end if;
    new.assigned_by := auth.uid();          -- attribution is the session, never the client
    new.status := 'open';
    new.completed_at := null;
    new.cancelled_at := null;
    if not exists (
      select 1 from public.profiles
       where id = new.assignee_id and role in ('admin', 'supervisor', 'inspector')
    ) then
      raise exception 'ASSIGNEE_NOT_STAFF: inspections can only be assigned to staff';
    end if;
    if not public.mg_staff_can_access_site(new.assignee_id, new.site_id) then
      raise exception 'ASSIGNEE_NO_ACCESS: that person cannot work at this site';
    end if;
    if not exists (
      select 1 from public.inspection_templates
       where id = new.template_id and active and archived_at is null
    ) then
      raise exception 'ASSIGNMENT_TEMPLATE_UNAVAILABLE: the template is not published';
    end if;
    if not public.mg_template_fits_site(new.template_id, new.site_id) then
      raise exception 'TEMPLATE_NOT_FOR_SITE: this template is not used for this site''s mineral';
    end if;
    return new;
  end if;

  -- UPDATE: who/where/what are fixed; only due date + note move, and an open
  -- assignment can be cancelled. 'completed' is set only by the submission
  -- trigger below (it raises a transaction-local flag).
  if new.site_id is distinct from old.site_id
     or new.template_id is distinct from old.template_id
     or new.assignee_id is distinct from old.assignee_id
     or new.assigned_by is distinct from old.assigned_by
     or new.created_at is distinct from old.created_at then
    raise exception 'IMMUTABLE: an assignment''s site, template and assignee cannot change';
  end if;
  if new.status is distinct from old.status then
    if old.status <> 'open' then
      raise exception 'ASSIGNMENT_CLOSED: this assignment is already % ', old.status;
    end if;
    if new.status = 'cancelled' then
      new.cancelled_at := now();
    elsif new.status = 'completed' then
      if coalesce(current_setting('mg.assignment_system', true), '') <> '1' then
        raise exception 'FORBIDDEN: an assignment completes when its inspection is submitted';
      end if;
      new.completed_at := now();
    end if;
  elsif old.status <> 'open'
        and (new.due_at is distinct from old.due_at or new.note is distinct from old.note) then
    raise exception 'ASSIGNMENT_CLOSED: this assignment is already %', old.status;
  end if;
  return new;
end;
$$;

drop trigger if exists inspection_assignments_guard on public.inspection_assignments;
create trigger inspection_assignments_guard
  before insert or update on public.inspection_assignments
  for each row execute function public.mg_guard_assignment();

-- Reviewers pick an assignee from this list (profiles are otherwise readable
-- by self/admin only). Reviewers only; with p_site it lists only staff who can
-- actually work at that site. No more than a reviewer needs to tell two people apart.
drop function if exists public.mg_assignable_staff();
create or replace function public.mg_assignable_staff(p_site uuid default null)
returns table (id uuid, name text, email text, role text, scope text, county text)
language sql
stable
security definer set search_path = public
as $$
  select p.id, p.name, p.email, p.role::text, p.scope::text, p.county
    from public.profiles p
   where public.mg_is_reviewer()
     and p.role in ('admin', 'supervisor', 'inspector')
     and p.deleted_at is null and p.restricted_at is null
     and (p_site is null or public.mg_staff_can_access_site(p.id, p_site))
   order by coalesce(p.name, p.email)
$$;
revoke all on function public.mg_assignable_staff(uuid) from public, anon;
grant execute on function public.mg_assignable_staff(uuid) to authenticated;

revoke all on function public.mg_staff_can_access_site(uuid, uuid) from public, anon, authenticated;

commit;

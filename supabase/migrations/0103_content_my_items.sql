-- 0103 — tell a Ministry reviewer which public-content items they wrote or last edited.
-- Four-eyes already blocks approval of content you wrote or last edited (mg_content_transition, 0052). The staff
-- list only carries names, so the screen had to guess by name. This adds ONE read-only function that returns
-- the ids of the caller's OWN items — no other person's id is exposed — so the screen can show "Waiting for
-- approval" instead of an Approve button that the database would refuse.
-- Adds one function; changes no table, policy or existing function, and the existing mg_content_list is untouched.
begin;

create or replace function public.mg_content_mine()
returns setof uuid
language plpgsql stable security definer set search_path = public
as $mg$
begin
  if auth.uid() is null or not public.mg_content_can_view() then
    raise exception 'FORBIDDEN: content permission required';
  end if;
  return query
    select c.id
      from public.public_content c
     where c.author_id = auth.uid() or c.edited_by = auth.uid();
end;
$mg$;

revoke all on function public.mg_content_mine() from public, anon;
grant execute on function public.mg_content_mine() to authenticated;

commit;

-- 0100 — let a site's own workers READ their site's company anonymous-report code.
-- Until now only company administrators and the site's assigned reviewers could see the code, so a worker who
-- wanted to send an anonymous report had to find the poster. This adds ONE read-only function. It never creates,
-- rotates or extends a code, and it returns the code only: no usage counts, no expiry maths, no other site's data.
-- A caller must be an active member of an approved company AND currently assigned to that site, and the code must be
-- live (not expired, anonymous reporting not paused). Ministry codes are unaffected (company codes only).
-- Adds one function; changes no table, policy or existing function.
begin;

create or replace function public.mg_wv_member_site_code(p_site uuid)
returns text language plpgsql stable security definer set search_path = public as $mg$
declare v_org uuid; v_code text;
begin
  if auth.uid() is null then raise exception 'UNAUTHENTICATED: sign in required'; end if;
  select organization_id into v_org from public.sites where id = p_site;
  if v_org is null then return null; end if;
  if not exists (
    select 1 from public.organization_members m
      join public.organizations o on o.id = m.organization_id
     where m.user_id = auth.uid() and m.organization_id = v_org and m.status = 'active' and o.status = 'approved'
       and (m.org_role = 'company_admin'
            or exists (select 1 from public.site_assignments sa
                        where sa.user_id = m.user_id and sa.site_id = p_site and sa.revoked_at is null))
  ) then raise exception 'FORBIDDEN: you are not assigned to this site'; end if;
  select c.code into v_code from public.worker_voice_site_codes c
   where c.site_id = p_site and c.expires_at > now() and c.anonymous_enabled;
  return v_code;   -- null when there is no live code yet or anonymous reporting is paused
end;
$mg$;
revoke all on function public.mg_wv_member_site_code(uuid) from public, anon;
grant execute on function public.mg_wv_member_site_code(uuid) to authenticated;

commit;

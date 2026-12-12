-- ===========================================================================
-- MINEGUARD LIBERIA — migration 0096 — withdraw a wrong file, never delete it.
--
-- A mistaken photo on an inspection could not be corrected once uploaded. Deleting
-- evidence would erase the record, so a file is WITHDRAWN instead: it stays in the
-- inspection with who withdrew it, when and why, and is hidden by default in the
-- app. It is still readable by staff (audit).
--
--   Who may withdraw (inspection evidence only; every other parent unchanged):
--     administrators            : any stage (after approval/rejection: an addendum)
--     supervisors               : while the inspection is draft or under review
--     the owning inspector      : only their OWN file, only while the inspection is a draft
--   A reason is required. Only through mg_withdraw_evidence(); direct updates stay
--   impossible (no client UPDATE policy on evidence).
--
-- Additive and idempotent. ROLLBACK: drop function public.mg_withdraw_evidence(uuid, text);
-- (the three nullable columns can stay.)
-- ===========================================================================

begin;

alter table public.evidence
  add column if not exists withdrawn_at     timestamptz,
  add column if not exists withdrawn_by_id  uuid references public.profiles(id),
  add column if not exists withdrawn_reason text;

create or replace function public.mg_withdraw_evidence(p_evidence uuid, p_reason text)
returns void
language plpgsql
security definer set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_reason text := btrim(coalesce(p_reason, ''));
  e record;
  i record;
begin
  if v_uid is null then
    raise exception 'UNAUTHENTICATED: sign in required';
  end if;
  if char_length(v_reason) < 3 then
    raise exception 'REASON_REQUIRED: say why this file is being withdrawn';
  end if;

  select ev.id, ev.parent_type::text as parent_type, ev.parent_id, ev.uploaded_by_id, ev.withdrawn_at
    into e from public.evidence ev where ev.id = p_evidence;
  if not found then
    raise exception 'NOT_FOUND';
  end if;
  if e.parent_type <> 'inspection' then
    raise exception 'FORBIDDEN: only inspection evidence can be withdrawn';
  end if;
  if e.withdrawn_at is not null then
    raise exception 'ALREADY_WITHDRAWN: this file was already withdrawn';
  end if;

  select n.status::text as status, n.inspector_id, n.site_id
    into i from public.inspections n where n.id = e.parent_id;
  if not found or not public.mg_can_access_site(i.site_id) then
    raise exception 'FORBIDDEN';
  end if;

  if public.mg_is_admin() then
    null;
  elsif public.mg_is_reviewer() then
    if i.status in ('approved', 'rejected') then
      raise exception 'EVIDENCE_LOCKED: this inspection is closed; only an administrator can withdraw a file';
    end if;
  elsif i.inspector_id = v_uid and e.uploaded_by_id = v_uid and i.status = 'draft' then
    null;
  else
    raise exception 'EVIDENCE_LOCKED: this inspection is submitted for review; ask a supervisor or administrator to withdraw the file';
  end if;

  update public.evidence
     set withdrawn_at = now(), withdrawn_by_id = v_uid, withdrawn_reason = v_reason
   where id = p_evidence;
end;
$$;

revoke all on function public.mg_withdraw_evidence(uuid, text) from public, anon;
grant execute on function public.mg_withdraw_evidence(uuid, text) to authenticated;

commit;

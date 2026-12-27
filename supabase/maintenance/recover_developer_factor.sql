-- ===========================================================================
-- MINEGUARD LIBERIA — a developer lost their authenticator (0125 blocks removing the last one).
-- Owner-run in the SQL editor, only with the owner's explicit authorization. Removes that developer's factors so
-- they can sign in with their password and enrol again AT ONCE. Audited.
-- ===========================================================================
with who as (
  select lower(e) as email from unnest(array['replace-with-email@example.org']) as e   -- <-- EDIT
), authorized as materialized (
  select set_config('mg.developer_change_authorized', '1', true)
), gone as (
  delete from auth.mfa_factors f using public.profiles p, who, authorized
   where f.user_id = p.id and lower(p.email) = who.email
  returning f.user_id
)
insert into public.audit_log (actor_label, action, entity_type, entity_id, summary)
select 'owner', 'developer.factor_recovery', 'profiles', user_id::text, 'Developer second factor removed for recovery' from gone
returning entity_id;

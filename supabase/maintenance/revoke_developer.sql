-- ===========================================================================
-- MINEGUARD LIBERIA — revoke PLATFORM DEVELOPER status (migration 0085). Owner-run, idempotent.
-- The account stays a normal administrator; it only loses the developer powers. Audited.
-- Sign out and back in afterwards.
-- ===========================================================================
-- Since 0125 a revocation needs the owner's explicit authorization: the `authorized` line below is that switch (this statement only).
with who as (
  select lower(e) as email from unnest(array['replace-with-email@example.org']) as e   -- <-- EDIT
), authorized as materialized (
  select set_config('mg.developer_change_authorized', '1', true)
)
update public.platform_developers d
   set revoked_at = now()
  from public.profiles p, who, authorized
 where p.id = d.user_id and lower(p.email) = who.email and d.revoked_at is null
returning d.user_id, d.revoked_at;

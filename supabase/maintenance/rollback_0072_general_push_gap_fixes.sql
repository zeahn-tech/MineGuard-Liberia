-- Rollback for 0072. Restores 0063's mg_push_claim (without the owner join) and drops the owner-change trigger.
-- Re-apply by copying mg_push_claim from supabase/migrations/0063_general_push_notifications.sql, then:
begin;
drop trigger if exists mg_push_subscription_owner_changed on public.push_subscriptions;
drop function if exists public.mg_push_subscription_owner_changed();
commit;
-- NOTE: rolling back reopens the shared-device mis-delivery gap described in 0072's header.

-- Rollback for 0117: removes the by-account-type push reach function. Nothing else changed in 0117, so there is no data to restore.
-- The Command Center then shows the single all-accounts push chart from 0099, exactly as before.
begin;
drop function if exists public.mg_push_adoption_by_type();
commit;

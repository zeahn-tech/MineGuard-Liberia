-- Rollback for migration 0105. Drops the ticket fields (summary, category, contact name/email) from every report.
-- The reports themselves, their descriptions and screenshots are kept; the 0104 functions are untouched.
begin;
drop function if exists public.mg_submit_help_ticket(text, text, text, text, text, text, text, text);
drop function if exists public.mg_developer_help_tickets(text);
alter table public.help_requests drop constraint if exists help_requests_summary_len;
alter table public.help_requests drop constraint if exists help_requests_category_ok;
alter table public.help_requests drop constraint if exists help_requests_contact_name_len;
alter table public.help_requests drop constraint if exists help_requests_contact_email_len;
alter table public.help_requests drop column if exists summary;
alter table public.help_requests drop column if exists category;
alter table public.help_requests drop column if exists contact_name;
alter table public.help_requests drop column if exists contact_email;
commit;

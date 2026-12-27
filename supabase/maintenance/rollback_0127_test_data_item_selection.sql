-- Undoes 0127. Removes the selection functions; run 0126_test_data_registry_and_preview.sql afterwards to restore
-- "enrol everything". Application data is untouched. Owner-run.
begin;
drop function if exists public.mg_test_data_prepare(), public.mg_test_data_list(uuid,text,boolean,int,int),
  public.mg_test_data_plan(uuid,int[],boolean), public.mg_test_data_enrol_selected(uuid,int[],text),
  public.mg_test_data_unenrol(uuid,int[],text), public.mg_test_data_enrolled_seqs(uuid),
  public.mg_test_data_describe(uuid,int[]), public.mg_test_data_closure(uuid,int[],boolean),
  public.mg_test_data_key_sql(text,text);
drop trigger if exists test_data_enrolments_append_only on public.test_data_enrolments;
create trigger test_data_enrolments_append_only before update or delete on public.test_data_enrolments
  for each row execute function public.mg_guard_test_data_append_only();
drop function if exists public.mg_guard_test_data_registry();
commit;

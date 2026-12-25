-- Removes the test-data registry added by 0126 (classification records only; no application data). Owner-run.
begin;
drop function if exists public.mg_test_data_status(), public.mg_test_data_create_manifest(timestamptz),
  public.mg_test_data_manifest_items(uuid,int,int), public.mg_test_data_enrol(uuid,text), public.mg_test_data_close_enrolment(text),
  public.mg_test_data_assert_open(timestamptz), public.mg_test_data_gate(text), public.mg_test_data_blockers(timestamptz),
  public.mg_test_data_inventory_sql(timestamptz), public.mg_test_data_rules(),
  public.mg_test_data_file_refs();
drop table if exists public.test_data_refusals, public.test_data_state, public.test_data_enrolments, public.test_data_manifest_items, public.test_data_manifests;
drop function if exists public.mg_guard_test_data_append_only(), public.mg_guard_test_data_eligible();
commit;

\pset format unaligned
\pset tuples_only on
select set_config('request.jwt.claims', '{"sub":"aaaaaaaa-0000-4000-8000-000000000005","role":"authenticated"}', false) \g /dev/null
set role authenticated;
\timing on
select (public.mg_jsa_risk_report('{}')->>'total');
select (public.mg_jsa_risk_report('{}')->>'total');
select (public.mg_jsa_register_counts('{}')->>'total');

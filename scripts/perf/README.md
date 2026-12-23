# JSA load test

Run only against a throwaway local database built from all migrations and the test seed (never staging or production).
1. `psql -f jsa-load-sites.sql` once.
2. `psql -v from_i=1 -v to_i=50000 -f jsa-load-jsas.sql`
3. `psql -f jsa-timing.sql`
4. For audit timings, first add rows: `insert into public.audit_log (actor_label, action, entity_type, entity_id, summary, details) select 'load','job_safety_analyses.update','job_safety_analyses',j.id::text,'x',jsonb_build_object('after',to_jsonb(j)) from public.job_safety_analyses j, generate_series(1,3);`

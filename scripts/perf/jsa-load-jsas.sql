set session_replication_role = replica;
create temp table st as select row_number() over () - 1 n, id from public.sites where name like 'Load Site %';
insert into public.job_safety_analyses (site_id, prepared_by, task_description, location_area, job_date, hazards, idempotency_key, status, submitted_at, reviewed_by, reviewed_at)
select st.id, 'aaaaaaaa-0000-4000-8000-000000000001', 'Load task '||i, 'Bench '||(i%40), date '2026-01-01' + (i%350),
  (select jsonb_agg(jsonb_build_object('hazard','Hazard '||((i*k)%200),'control','Barricade and brief the crew before work','risk_level',(array['low','medium','high','critical'])[1+(i+k)%4],'source','manual')) from generate_series(1,4) k),
  'load-test-key-'||i, (array['submitted','approved','rejected'])[1+i%3], timestamptz '2026-01-01' + (i%350) * interval '1 day', 'aaaaaaaa-0000-4000-8000-000000000005', now()
from generate_series(:from_i, :to_i) i join st on st.n = i % 300;
analyze;

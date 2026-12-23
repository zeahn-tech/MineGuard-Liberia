# JSA load test

Run only against a throwaway local database built from all migrations and the test seed (never staging or production).
1. `psql -f jsa-load-sites.sql` once.
2. `psql -v from_i=1 -v to_i=50000 -f jsa-load-jsas.sql`
3. `psql -f jsa-timing.sql`

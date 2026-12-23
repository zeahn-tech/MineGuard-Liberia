set session_replication_role = replica;
do $$
declare cols text;
begin
  select string_agg(quote_ident(column_name), ',') into cols from information_schema.columns where table_schema='public' and table_name='organizations' and is_generated='NEVER';
  execute format('insert into public.organizations (%1$s) select %1$s from (select * from public.organizations limit 1) o, generate_series(1,50) i, lateral jsonb_populate_record(null::public.organizations, to_jsonb(o) || jsonb_build_object(''id'', gen_random_uuid(), ''name'', ''Load Co ''||i, ''licence_number'', null)) r', cols) ;
exception when ambiguous_column then
  execute format('insert into public.organizations (%s) select %s from (select * from public.organizations limit 1) o, generate_series(1,50) i, lateral jsonb_populate_record(null::public.organizations, to_jsonb(o) || jsonb_build_object(''id'', gen_random_uuid(), ''name'', ''Load Co ''||i, ''licence_number'', null)) r', cols, regexp_replace(cols, '([^,]+)', 'r.\1', 'g'));
end $$;
do $$
declare cols text;
begin
  select string_agg(quote_ident(column_name), ',') into cols from information_schema.columns where table_schema='public' and table_name='sites' and is_generated='NEVER';
  execute format($q$insert into public.sites (%s) select %s from (select * from public.sites limit 1) s,
    lateral (select id, row_number() over () n from public.organizations where name like 'Load Co %%') o, generate_series(1,6) k,
    lateral jsonb_populate_record(null::public.sites, to_jsonb(s) || jsonb_build_object('id', gen_random_uuid(), 'organization_id', o.id,
      'name', 'Load Site '||o.n||'-'||k, 'code', 'LOAD-'||o.n||'-'||k,
      'county', (array['Bomi','Bong','Gbarpolu','Grand Bassa','Grand Cape Mount','Grand Gedeh','Grand Kru','Lofa','Margibi','Maryland','Montserrado','Nimba','River Cess','River Gee','Sinoe'])[1+((o.n*6+k)%%15)])) r$q$,
    cols, regexp_replace(cols, '([^,]+)', 'r.\1', 'g'));
end $$;

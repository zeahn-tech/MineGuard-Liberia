-- Read-only on the source. Prints SQL recreating its storage buckets and storage.objects policies (no files, no rows).
set search_path = '';
select format('insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values (%L, %L, %L, %L, %L) on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;',
              id, name, public, file_size_limit, allowed_mime_types)
  from storage.buckets order by id;
select format('drop policy if exists %I on storage.objects;', policyname) from pg_catalog.pg_policies where schemaname = 'storage' and tablename = 'objects' order by policyname;
select format('create policy %I on storage.objects as %s for %s to %s%s%s;', policyname, permissive, cmd,
              (select string_agg(case when r = 'public' then 'public' else pg_catalog.quote_ident(r) end, ', ') from unnest(roles) r),
              coalesce(' using (' || qual || ')', ''), coalesce(' with check (' || with_check || ')', ''))
  from pg_catalog.pg_policies where schemaname = 'storage' and tablename = 'objects' order by policyname;

-- ============================================================================
-- MINEGUARD LIBERIA — migration 0083: photo and signature question types
--
-- Two more answer types for inspection templates (0079 added date/multiselect):
--
--  'photo'      the answer is a list of photo markers (1..10 strings). The
--               bytes themselves never sit in the inspection row: each photo
--               is queued on the device and uploaded to the evidence store
--               (parent = this inspection, caption 'q:<section>:<question>')
--               right after the inspection syncs — the existing offline
--               evidence pipeline, unchanged. A REQUIRED photo question means
--               "at least one photo was taken"; the database checks the
--               marker list, not the upload (which necessarily follows the
--               submission when the device was offline).
--
--  'signature'  the answer is {"w":int,"h":int,"strokes":[[[x,y],...],...]} —
--               the drawn strokes, a few KB, rendered as vector lines. A
--               REQUIRED signature must contain at least one stroke of two or
--               more points, and the whole answer must stay under 20 KB.
--
-- Only mg_count_missing_required changes (it is what submission enforces).
-- Idempotent. No existing row is modified.
-- ============================================================================

begin;

create or replace function public.mg_count_missing_required(p_sections jsonb, p_answers jsonb)
returns integer
language sql
stable
as $$
  select count(*)::integer
    from jsonb_array_elements(coalesce(p_sections, '[]'::jsonb)) with ordinality as s(sec, si)
    cross join lateral jsonb_array_elements(coalesce(s.sec->'questions', '[]'::jsonb))
                       with ordinality as q(qd, qi)
    cross join lateral (
      select coalesce(p_answers, '{}'::jsonb) -> ((s.si - 1)::text || ':' || (q.qi - 1)::text) as a
    ) ans
   where coalesce((q.qd->>'required')::boolean, false)
     -- coalesce: an absent answer makes every comparison NULL, which must
     -- count as UNANSWERED, not silently pass.
     and not coalesce(
       case q.qd->>'answerType'
         when 'boolean' then jsonb_typeof(ans.a) = 'boolean'
         when 'number'  then jsonb_typeof(ans.a) = 'number'
         when 'select'  then jsonb_typeof(ans.a) = 'string'
                             and coalesce(q.qd->'options', '[]'::jsonb) @> jsonb_build_array(ans.a)
         when 'text'    then jsonb_typeof(ans.a) = 'string' and btrim(ans.a #>> '{}') <> ''
         when 'date'    then jsonb_typeof(ans.a) = 'string'
                             and (ans.a #>> '{}') ~ '^\d{4}-\d{2}-\d{2}$'
         when 'multiselect' then jsonb_typeof(ans.a) = 'array'
                             and jsonb_array_length(ans.a) > 0
                             and coalesce(q.qd->'options', '[]'::jsonb) @> ans.a
         when 'photo'   then jsonb_typeof(ans.a) = 'array'
                             and jsonb_array_length(ans.a) between 1 and 10
                             and not exists (select 1 from jsonb_array_elements(ans.a) e
                                              where jsonb_typeof(e) <> 'string')
         when 'signature' then jsonb_typeof(ans.a) = 'object'
                             and octet_length(ans.a::text) <= 20000
                             and jsonb_typeof(ans.a->'strokes') = 'array'
                             and exists (
                                   select 1 from jsonb_array_elements(ans.a->'strokes') st
                                    where jsonb_typeof(st) = 'array' and jsonb_array_length(st) >= 2)
         else                jsonb_typeof(ans.a) not in ('null')   -- unknown type: any answer
       end,
       false);
$$;

-- Posture (see 0078): an internal helper, not part of the API.
revoke all on function public.mg_count_missing_required(jsonb, jsonb) from public, anon, authenticated;

commit;

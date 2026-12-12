-- Read-only pre-flight checks for 20261213_academic_terms.sql. Changes nothing.
-- One SELECT, one result table (the Supabase SQL editor only shows the last statement's result).
--
-- What to look for (send the whole result back before running the migration):
--   Q01 waitlist status    only waiting / scheduled / removed (anything else breaks the new check)
--   Q02 constraint         existing constraints; schedule_waitlist_status_check as reported
--   Q03 column             no term_id yet; schedule_waitlist.resolved_at exists;
--                          NOT NULL columns without a default (the test script must fill them)
--   Q04 users              user_id is integer and has a PRIMARY KEY or UNIQUE constraint
--   Q05 trigger            existing triggers on both tables (names, order, webhooks / pg_net)
--   Q06 conflict function  the live body; keep a copy (the down migration restores it)
--   Q07 existing object    academic_terms absent; none of the 3 new functions exist yet
--   Q08 table size         row counts and sizes
--   Q09 open transaction   run again right before migrating: nothing long-running ("idle in
--   Q09 lock               transaction" or minutes old), no locks on schedules / schedule_waitlist
--   Q10 role               anon, authenticated, service_role exist
--   Q11 version            PostgreSQL 11 or later (fast "add column with default")

select check_name, item, detail
from (
  select 'Q01 waitlist status' as check_name, coalesce(status, '(null)') as item, count(*)::text || ' rows' as detail
  from public.schedule_waitlist
  group by status

  union all
  select 'Q02 constraint', conrelid::regclass::text || '.' || conname, pg_get_constraintdef(oid)
  from pg_constraint
  where conrelid in ('public.schedules'::regclass, 'public.schedule_waitlist'::regclass)

  union all
  select 'Q03 column',
         table_name || '.' || column_name,
         data_type
           || case when is_nullable = 'NO' then ' NOT NULL' else '' end
           || coalesce(' DEFAULT ' || column_default, '')
  from information_schema.columns
  where table_schema = 'public' and table_name in ('schedules', 'schedule_waitlist', 'academic_terms')

  union all
  select 'Q04 users key', conname, pg_get_constraintdef(oid)
  from pg_constraint
  where conrelid = 'public.users'::regclass and contype in ('p', 'u')

  union all
  select 'Q04 users column', 'users.user_id', data_type
  from information_schema.columns
  where table_schema = 'public' and table_name = 'users' and column_name = 'user_id'

  union all
  select 'Q05 trigger', tgrelid::regclass::text || '.' || tgname, pg_get_triggerdef(oid)
  from pg_trigger
  where tgrelid in ('public.schedules'::regclass, 'public.schedule_waitlist'::regclass)
    and not tgisinternal

  union all
  select 'Q06 conflict function', 'prevent_schedule_conflict()',
         coalesce(pg_get_functiondef(to_regprocedure('public.prevent_schedule_conflict()')), 'MISSING')

  union all
  select 'Q07 existing object', 'table academic_terms',
         coalesce('EXISTS: ' || to_regclass('public.academic_terms')::text, 'absent (good)')

  union all
  select 'Q07 existing object', 'function ' || proname, 'EXISTS (would be replaced)'
  from pg_proc
  where pronamespace = 'public'::regnamespace
    and proname in ('activate_academic_term', 'set_row_term_to_active', 'prevent_archived_term_write')

  union all
  select 'Q08 table size', relname,
         n_live_tup::text || ' rows, ' || pg_size_pretty(pg_total_relation_size(relid))
  from pg_stat_user_tables
  where schemaname = 'public' and relname in ('schedules', 'schedule_waitlist')

  union all
  select 'Q09 open transaction', 'pid ' || pid::text,
         coalesce(state, '?') || ', open for ' || date_trunc('second', now() - xact_start)::text
           || ', ' || coalesce(usename::text, '?') || ': ' || left(coalesce(query, ''), 120)
  from pg_stat_activity
  where xact_start is not null
    and pid <> pg_backend_pid()
    and datname = current_database()

  union all
  select 'Q09 lock', 'pid ' || l.pid::text || ' on ' || c.relname,
         l.mode || case when l.granted then ' (granted)' else ' (WAITING)' end
  from pg_locks l
  join pg_class c on c.oid = l.relation
  where c.relnamespace = 'public'::regnamespace
    and c.relname in ('schedules', 'schedule_waitlist')
    and l.pid <> pg_backend_pid()

  union all
  select 'Q10 role', r.rolname,
         case when exists (select 1 from pg_roles pr where pr.rolname = r.rolname) then 'exists' else 'MISSING' end
  from unnest(array['anon', 'authenticated', 'service_role']) as r(rolname)

  union all
  select 'Q11 version', 'server', version()
) checks
order by check_name, item;

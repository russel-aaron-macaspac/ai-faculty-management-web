-- Reverses 20261213_academic_terms.sql and 20261213b_waitlist_term_unique.sql.
--
-- What this does
--   * Restores the original schedule_waitlist_one_waiting index (one waiting entry per class,
--     regardless of term). If the same class is waiting in several terms, the active term's
--     entry (otherwise the newest) is kept and the others become 'removed'.
--   * Drops the triggers a_set_schedule_term and b_prevent_archived_term_write on
--     public.schedules and public.schedule_waitlist.
--   * Restores public.prevent_schedule_conflict() to its pre-migration body (from
--     20261130_schedule_conflict_ignore_rejected.sql).
--   * Turns 'expired' waiting-list entries into 'removed' and restores the original status check
--     (waiting / scheduled / removed).
--   * Drops term_id from both tables (with its foreign keys and indexes).
--   * Drops public.activate_academic_term, the two trigger functions and public.academic_terms.
--
-- Before running it
--   * Check the original conflict function. Before running the UP migration, save the output of
--         select pg_get_functiondef('public.prevent_schedule_conflict()'::regprocedure);
--     The body below is the one in 20261130_schedule_conflict_ignore_rejected.sql. If what you
--     saved differs, paste the saved body below instead.
--   * Check whether more than one term has data:
--         select t.academic_year, t.semester, t.status, count(s.id) as classes
--         from public.academic_terms t left join public.schedules s on s.term_id = t.id
--         group by t.id order by t.id;
--     If only AY 2025-2026 1st Semester has classes, this is a clean reversal. If other terms
--     have classes, they all merge into one pool: which semester a class belongs to is lost.
--     Classes from different terms that use the same room or faculty at the same time will
--     then fail the restored conflict trigger the next time they are updated.
--     Export or delete those rows first if that matters.
--   * Expired waiting-list entries become 'removed', not 'waiting'. They belong to closed
--     semesters; reviving them would put old classes back on the current waiting list.
--
-- Running it
--   One transaction: any error leaves the database unchanged. lock_timeout makes it give up
--   after 5 s instead of queueing app queries behind its locks; just run it again later.
--   Safe to run again.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '2min';

-- 1. Triggers first, so the updates below are not blocked by the archived-term check.
drop trigger if exists a_set_schedule_term on public.schedules;
drop trigger if exists b_prevent_archived_term_write on public.schedules;
drop trigger if exists a_set_schedule_term on public.schedule_waitlist;
drop trigger if exists b_prevent_archived_term_write on public.schedule_waitlist;

-- 2. Original conflict function (20261130_schedule_conflict_ignore_rejected.sql), verbatim.
--    Restored before term_id is dropped: the term-aware body would fail once the column is gone.
create or replace function public.prevent_schedule_conflict()
returns trigger
language plpgsql
as $function$
begin
  -- A rejected class never blocks anything, and never gets blocked itself.
  if new.status is not distinct from 'rejected' then
    return new;
  end if;

  if exists (
    select 1
    from schedules s
    where
      s.day = new.day
      and s.id != coalesce(new.id, gen_random_uuid())
      and s.status is distinct from 'rejected'
      and (
        s.room_id = new.room_id
        or s.faculty_id = new.faculty_id
      )
      and (
        new.start_time < s.end_time
        and new.end_time > s.start_time
      )
  ) then
    raise exception 'Schedule conflict detected (room or faculty already booked)';
  end if;

  return new;
end;
$function$;

-- 3. Waiting-list statuses: back to waiting / scheduled / removed.
update public.schedule_waitlist
set status = 'removed'
where status = 'expired';

alter table public.schedule_waitlist drop constraint if exists schedule_waitlist_status_check;
alter table public.schedule_waitlist
  add constraint schedule_waitlist_status_check
  check (status = any (array['waiting'::text, 'scheduled'::text, 'removed'::text]));

-- 3b. Original waiting-list unique index (one waiting entry per class across all terms), replacing
--     the term-aware one from 20261213b_waitlist_term_unique.sql. Must run before term_id is
--     dropped. Where the same class is waiting in more than one term, the entry in the active term
--     (otherwise the newest) stays waiting and the others become 'removed'.
drop index if exists public.schedule_waitlist_one_waiting;

do $$
begin
  if to_regclass('public.academic_terms') is not null and exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'schedule_waitlist' and column_name = 'term_id'
  ) then
    execute $sql$
      update public.schedule_waitlist w
      set status = 'removed', resolved_at = now()
      where w.status = 'waiting'
        and w.subject_id is not null and w.section is not null and w.faculty_id is not null
        and w.id not in (
          select distinct on (x.subject_id, lower(x.section), x.faculty_id) x.id
          from public.schedule_waitlist x
          left join public.academic_terms t on t.id = x.term_id
          where x.status = 'waiting'
            and x.subject_id is not null and x.section is not null and x.faculty_id is not null
          order by x.subject_id, lower(x.section), x.faculty_id,
            (t.status = 'active') desc nulls last, x.created_at desc nulls last, x.id desc
        )
    $sql$;
  end if;
end
$$;

create unique index schedule_waitlist_one_waiting
  on public.schedule_waitlist using btree (subject_id, lower(section), faculty_id)
  where (status = 'waiting'::text);

-- 4. term_id (its foreign key and index go with it).
alter table public.schedules drop column if exists term_id;
alter table public.schedule_waitlist drop column if exists term_id;

-- 5. Functions and the terms table.
drop function if exists public.activate_academic_term(bigint, bigint, text, integer);
drop function if exists public.set_row_term_to_active();
drop function if exists public.prevent_archived_term_write();
drop table if exists public.academic_terms;

commit;

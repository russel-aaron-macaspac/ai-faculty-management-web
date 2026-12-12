-- Tests for database/migrations/20261213_academic_terms.sql and 20261213b_waitlist_term_unique.sql
--
-- Run after all three migrations (20261213, 20261213b, 20261213c), as the postgres role (paste the whole file into the Supabase SQL
-- editor and run it). Preferably on a local or branch database. On production, run it at a
-- quiet time, never during heavy scheduling use: while it runs (well under a second) it
-- switches the real active term inside its own rolled-back block, so schedule writes wait on
-- the term row lock. Sequence values it consumes are not returned; that is cosmetic.
--
-- Output: the final SELECT returns one row per test: seq, test, status (PASS / FAIL / SKIP),
-- message. Every row should say PASS.
--
-- Nothing is left behind. All test changes are made inside one block that ends by raising a
-- sentinel exception, which rolls them back to a savepoint; the results survive because they
-- are kept in a PL/pgSQL variable and only written to the temp table test_results afterwards.
-- (The rollback is done inside the script because the SQL editor only shows the last
-- statement's result, so the SELECT must come last.) The temp table disappears when the
-- session ends.
--
-- Fixtures: reuses one existing active faculty user, one physical room and one subject
-- (nothing is changed on them), and creates its own terms in AY 2098-2099 / 2099-2100.

drop table if exists pg_temp.test_results;
drop table if exists pg_temp.fx;

create temp table test_results (
  seq int,
  test text,
  status text,
  message text
);

create temp table fx (
  user_id integer,
  department_id text,
  room_id text,
  subject_id text,
  real_term_id bigint,
  term_a bigint,
  term_b bigint,
  term_c bigint
);

-- Insert a class; returns its id as text. p_term null = let the trigger choose.
create or replace function pg_temp.add_class(p_term bigint, p_day text, p_start text, p_end text)
returns text
language plpgsql
as $$
declare
  f fx;
  v_faculty public.schedules.faculty_id%type;
  v_subject public.schedules.subject_id%type;
  v_room public.schedules.room_id%type;
  v_day public.schedules.day%type;
  v_start public.schedules.start_time%type;
  v_end public.schedules.end_time%type;
  v_status public.schedules.status%type;
  v_created_by public.schedules.created_by%type;
  v_id text;
begin
  select * into f from fx;
  v_faculty := f.user_id;
  v_subject := f.subject_id;
  v_room := f.room_id;
  v_day := p_day;
  v_start := p_start;
  v_end := p_end;
  v_status := 'pending_program_chair';
  v_created_by := f.user_id;

  insert into public.schedules (term_id, faculty_id, subject_id, room_id, day, start_time, end_time, status, load_type, created_by)
  values (p_term, v_faculty, v_subject, v_room, v_day, v_start, v_end, v_status, 'regular', v_created_by)
  returning id::text into v_id;
  return v_id;
end;
$$;

-- Insert a waiting-list entry; returns its id as text. p_term null = let the trigger choose.
-- Entries with the same p_section are the same class (subject + section + faculty).
drop function if exists pg_temp.add_waitlist(bigint, text);
create or replace function pg_temp.add_waitlist(p_term bigint, p_status text, p_section text default 'TEST-TERM 1A')
returns text
language plpgsql
as $$
declare
  f fx;
  v_subject public.schedule_waitlist.subject_id%type;
  v_faculty public.schedule_waitlist.faculty_id%type;
  v_department public.schedule_waitlist.department_id%type;
  v_created_by public.schedule_waitlist.created_by%type;
  v_id text;
begin
  select * into f from fx;
  v_subject := f.subject_id;
  v_faculty := f.user_id;
  v_department := f.department_id;
  v_created_by := f.user_id;

  insert into public.schedule_waitlist (term_id, subject_id, faculty_id, section, code, name, reason, duration_minutes,
    department_id, status, created_by, created_at, last_attempt_at)
  values (p_term, v_subject, v_faculty, p_section, 'TEST-TERM', 'Academic term test', 'test', 60,
    v_department, p_status, v_created_by, now(), now())
  returning id::text into v_id;
  return v_id;
end;
$$;

create or replace function pg_temp.term_status(p_term bigint)
returns text
language sql
as $$ select status from public.academic_terms where id = p_term $$;

create or replace function pg_temp.waitlist_status(p_id text)
returns text
language sql
as $$ select status from public.schedule_waitlist where id::text = p_id $$;

-- Run p_sql and require it to fail with a message starting with p_prefix (or with p_sqlstate).
create or replace function pg_temp.expect_error(p_label text, p_sql text, p_prefix text, p_sqlstate text default null)
returns void
language plpgsql
as $$
begin
  begin
    execute p_sql;
  exception when others then
    if (p_prefix is not null and sqlerrm like p_prefix || '%')
       or (p_sqlstate is not null and sqlstate = p_sqlstate) then
      return;
    end if;
    raise exception '%: expected % / %, got [%] %', p_label, p_prefix, p_sqlstate, sqlstate, sqlerrm;
  end;
  raise exception '%: statement succeeded but should have failed', p_label;
end;
$$;

do $$
declare
  v_res test_results[] := '{}';
  v_setup_ok boolean := false;
  f fx;
  v_signature constant text := 'public.activate_academic_term(bigint, bigint, text, integer)';
  v_result public.academic_terms;
  v_archived_at timestamptz;
  w_waiting text;
  w_removed text;
  w_scheduled text;
  w_null text;
  s_a text;
  s_b text;
  s_c text;
  s_null text;
  v_term bigint;
  v_count int;
  v_missing text;
begin
  -- Everything inside this block is undone by the sentinel exception at its end.
  begin

    -- ------------------------------------------------------------ 0. setup
    begin
      insert into fx (user_id, department_id, room_id, subject_id, real_term_id)
      select
        (select user_id from public.users
          where role in ('faculty', 'program_chair', 'dean') and status = 'active'
          order by user_id limit 1),
        (select department_id::text from public.users
          where role in ('faculty', 'program_chair', 'dean') and status = 'active'
          order by user_id limit 1),
        (select id::text from public.rooms
          where name !~* '(online|virtual|remote|tba|tbd)'
          order by name limit 1),
        (select id::text from public.subjects order by code limit 1),
        (select id from public.academic_terms where status = 'active');

      -- The insert helpers must fill every required column. List any NOT NULL column without a
      -- default (and not identity/generated) that they leave out.
      select string_agg(table_name || '.' || column_name, ', ' order by table_name, column_name)
      into v_missing
      from information_schema.columns
      where table_schema = 'public'
        and is_nullable = 'NO'
        and column_default is null
        and is_identity = 'NO'
        and is_generated = 'NEVER'
        and (
          (table_name = 'schedules' and column_name not in (
            'term_id', 'faculty_id', 'subject_id', 'room_id', 'day', 'start_time', 'end_time',
            'status', 'load_type', 'created_by'))
          or (table_name = 'schedule_waitlist' and column_name not in (
            'term_id', 'subject_id', 'faculty_id', 'section', 'code', 'name', 'reason',
            'duration_minutes', 'department_id', 'status', 'created_by', 'created_at', 'last_attempt_at'))
        );
      if v_missing is not null then
        raise exception 'the test helpers do not fill these required columns: % (send this message so the helpers can be updated)', v_missing;
      end if;

      select * into f from fx;
      if f.user_id is null or f.room_id is null or f.subject_id is null then
        raise exception 'need at least one active faculty user, one physical room and one subject';
      end if;
      if f.real_term_id is null then
        raise exception 'no active term; run the migration first';
      end if;

      insert into public.academic_terms (academic_year, semester) values ('2098-2099', '1st') returning id into v_term;
      update fx set term_a = v_term;
      insert into public.academic_terms (academic_year, semester) values ('2098-2099', '2nd') returning id into v_term;
      update fx set term_b = v_term;
      insert into public.academic_terms (academic_year, semester) values ('2099-2100', '1st') returning id into v_term;
      update fx set term_c = v_term;
      select * into f from fx;

      if pg_temp.term_status(f.term_a) <> 'upcoming' then
        raise exception 'new terms should default to upcoming';
      end if;
      perform pg_temp.expect_error('bad academic year',
        $sql$insert into public.academic_terms (academic_year, semester) values ('2098-2100', '1st')$sql$, null, '23514');
      perform pg_temp.expect_error('bad dates',
        $sql$insert into public.academic_terms (academic_year, semester, starts_on, ends_on) values ('2097-2098', '1st', '2097-08-01', '2097-06-01')$sql$, null, '23514');

      v_setup_ok := true;
      v_res := v_res || row(0, 'setup + term constraints', 'PASS',
        'fixtures created; invalid year and date range rejected')::test_results;
    exception when others then
      v_res := v_res || row(0, 'setup + term constraints', 'FAIL', sqlerrm)::test_results;
    end;

    if not v_setup_ok then
      for v_count in 1..12 loop
        v_res := v_res || row(v_count, 'test ' || v_count, 'SKIP', 'setup failed')::test_results;
      end loop;
    else

      -- ---------------------------------------------------------- 8. privileges
      begin
        if has_function_privilege('anon', v_signature, 'execute') then
          raise exception 'anon can execute activate_academic_term';
        end if;
        if has_function_privilege('authenticated', v_signature, 'execute') then
          raise exception 'authenticated can execute activate_academic_term';
        end if;
        if not has_function_privilege('service_role', v_signature, 'execute') then
          raise exception 'service_role cannot execute activate_academic_term';
        end if;
        if has_table_privilege('anon', 'public.academic_terms', 'select')
           or has_table_privilege('authenticated', 'public.academic_terms', 'update') then
          raise exception 'anon/authenticated still have privileges on academic_terms';
        end if;
        -- The API routes read and write academic_terms as service_role (migration 20261213c).
        if not (has_table_privilege('service_role', 'public.academic_terms', 'select')
                and has_table_privilege('service_role', 'public.academic_terms', 'insert')
                and has_table_privilege('service_role', 'public.academic_terms', 'update')
                and has_table_privilege('service_role', 'public.academic_terms', 'delete')
                and has_sequence_privilege('service_role', 'public.academic_terms_id_seq', 'usage')) then
          raise exception 'service_role lacks privileges on academic_terms or its sequence (run 20261213c)';
        end if;
        v_res := v_res || row(8, 'privileges', 'PASS',
          'only service_role can execute activate_academic_term and use academic_terms; closed to anon/authenticated')::test_results;
      exception when others then
        v_res := v_res || row(8, 'privileges', 'FAIL', sqlerrm)::test_results;
      end;

      -- ---------------------------------------------------------- 9. waitlist statuses
      begin
        perform pg_temp.add_waitlist(f.term_a, 'expired');
        perform pg_temp.add_waitlist(f.term_a, 'removed');
        perform pg_temp.expect_error('unknown waitlist status',
          format('select pg_temp.add_waitlist(%s, %L)', f.term_a, 'bogus'), null, '23514');
        v_res := v_res || row(9, 'waitlist status constraint', 'PASS',
          'expired and removed accepted, unknown status rejected')::test_results;
      exception when others then
        v_res := v_res || row(9, 'waitlist status constraint', 'FAIL', sqlerrm)::test_results;
      end;

      -- ---------------------------------------------------------- 1. single active term
      begin
        perform pg_temp.expect_error('second active term',
          format('update public.academic_terms set status = %L where id = %s', 'active', f.term_a), null, '23505');
        v_res := v_res || row(1, 'single active term', 'PASS', 'a second active term is rejected')::test_results;
      exception when others then
        v_res := v_res || row(1, 'single active term', 'FAIL', sqlerrm)::test_results;
      end;

      -- ---------------------------------------------------------- 2. activate (rollover)
      begin
        w_waiting := pg_temp.add_waitlist(f.real_term_id, 'waiting');
        w_removed := pg_temp.add_waitlist(f.real_term_id, 'removed');
        w_scheduled := pg_temp.add_waitlist(f.real_term_id, 'scheduled');

        v_result := public.activate_academic_term(f.term_a, f.real_term_id, 'archived', f.user_id);
        if v_result.id <> f.term_a or v_result.status <> 'active' then
          raise exception 'RPC did not return the activated term';
        end if;
        if pg_temp.term_status(f.real_term_id) <> 'archived' then
          raise exception 'outgoing term not archived';
        end if;
        select archived_at into v_archived_at from public.academic_terms
          where id = f.real_term_id and archived_by = f.user_id;
        if v_archived_at is null then
          raise exception 'archived_at / archived_by not recorded';
        end if;
        if pg_temp.waitlist_status(w_waiting) <> 'expired'
           or pg_temp.waitlist_status(w_removed) <> 'removed'
           or pg_temp.waitlist_status(w_scheduled) <> 'scheduled' then
          raise exception 'waitlist after rollover: waiting->%, removed->%, scheduled->%',
            pg_temp.waitlist_status(w_waiting), pg_temp.waitlist_status(w_removed), pg_temp.waitlist_status(w_scheduled);
        end if;
        v_res := v_res || row(2, 'activate (rollover)', 'PASS',
          'outgoing term archived with archived_at/by; only waiting entries expired')::test_results;
      exception when others then
        v_res := v_res || row(2, 'activate (rollover)', 'FAIL', sqlerrm)::test_results;
      end;

      -- ---------------------------------------------------------- 4. idempotent / stale
      begin
        v_result := public.activate_academic_term(f.term_a, f.real_term_id, 'archived', f.user_id);
        if v_result.id <> f.term_a or pg_temp.term_status(f.term_a) <> 'active' then
          raise exception 'repeated activation did not return the active target';
        end if;
        if (select archived_at from public.academic_terms where id = f.real_term_id) is distinct from v_archived_at then
          raise exception 'repeated activation changed the archived term';
        end if;
        perform pg_temp.expect_error('stale expected term',
          format('select public.activate_academic_term(%s, %s, %L, %s)', f.term_b, f.real_term_id, 'archived', f.user_id),
          'STALE_TERM');
        perform pg_temp.expect_error('stale expected none',
          format('select public.activate_academic_term(%s, null, %L, %s)', f.term_b, 'archived', f.user_id),
          'STALE_TERM');
        perform pg_temp.expect_error('invalid outgoing status',
          format('select public.activate_academic_term(%s, %s, %L, %s)', f.term_b, f.term_a, 'deleted', f.user_id),
          'INVALID_ARGUMENT');
        perform pg_temp.expect_error('unknown term',
          format('select public.activate_academic_term(-1, %s, %L, %s)', f.term_a, 'archived', f.user_id),
          'TERM_NOT_FOUND');
        v_res := v_res || row(4, 'double activate / stale / invalid', 'PASS',
          'repeat is a no-op; stale, invalid and unknown calls rejected')::test_results;
      exception when others then
        v_res := v_res || row(4, 'double activate / stale / invalid', 'FAIL', sqlerrm)::test_results;
      end;

      -- ---------------------------------------------------------- 3. undo
      begin
        v_result := public.activate_academic_term(f.real_term_id, f.term_a, 'upcoming', f.user_id);
        if pg_temp.term_status(f.real_term_id) <> 'active' or pg_temp.term_status(f.term_a) <> 'upcoming' then
          raise exception 'undo statuses: real=% a=%', pg_temp.term_status(f.real_term_id), pg_temp.term_status(f.term_a);
        end if;
        if exists (select 1 from public.academic_terms
                   where id = f.real_term_id and (archived_at is not null or archived_by is not null)) then
          raise exception 'reactivated term still has archived_at / archived_by';
        end if;
        if pg_temp.waitlist_status(w_waiting) <> 'waiting' or pg_temp.waitlist_status(w_removed) <> 'removed' then
          raise exception 'waitlist after undo: %, %', pg_temp.waitlist_status(w_waiting), pg_temp.waitlist_status(w_removed);
        end if;
        v_res := v_res || row(3, 'undo (outgoing -> upcoming)', 'PASS',
          'term restored, archived_at cleared, expired entries back to waiting, removed untouched')::test_results;
      exception when others then
        v_res := v_res || row(3, 'undo (outgoing -> upcoming)', 'FAIL', sqlerrm)::test_results;
      end;

      -- ---------------------------------------------------------- 5. archived rows are read-only
      begin
        -- A becomes active, gets a class, then is archived when B becomes active.
        perform public.activate_academic_term(f.term_a, f.real_term_id, 'archived', f.user_id);
        s_a := pg_temp.add_class(f.term_a, 'Saturday', '05:00', '05:30');
        perform public.activate_academic_term(f.term_b, f.term_a, 'archived', f.user_id);
        s_b := pg_temp.add_class(f.term_b, 'Saturday', '06:00', '06:30');

        perform pg_temp.expect_error('insert into archived term',
          format('select pg_temp.add_class(%s, %L, %L, %L)', f.term_a, 'Saturday', '10:00', '10:30'), 'ARCHIVED_TERM');
        perform pg_temp.expect_error('update archived row',
          format('update public.schedules set remarks = %L where id::text = %L', 'changed', s_a), 'ARCHIVED_TERM');
        perform pg_temp.expect_error('delete archived row',
          format('delete from public.schedules where id::text = %L', s_a), 'ARCHIVED_TERM');
        perform pg_temp.expect_error('move row into archived term',
          format('update public.schedules set term_id = %s where id::text = %L', f.term_a, s_b), 'ARCHIVED_TERM');
        perform pg_temp.expect_error('move row out of archived term',
          format('update public.schedules set term_id = %s where id::text = %L', f.term_b, s_a), 'ARCHIVED_TERM');
        perform pg_temp.expect_error('waitlist insert into archived term',
          format('select pg_temp.add_waitlist(%s, %L)', f.term_a, 'waiting'), 'ARCHIVED_TERM');

        -- Upcoming term C is fully writable.
        s_c := pg_temp.add_class(f.term_c, 'Saturday', '11:00', '11:30');
        update public.schedules set remarks = 'planned ahead' where id::text = s_c;
        delete from public.schedules where id::text = s_c;

        -- Escape hatch, for this transaction only.
        perform set_config('app.allow_archived_write', 'on', true);
        update public.schedules set remarks = 'admin fix' where id::text = s_a;
        perform set_config('app.allow_archived_write', '', true);
        if (select remarks from public.schedules where id::text = s_a) is distinct from 'admin fix' then
          raise exception 'escape hatch update did not apply';
        end if;
        perform pg_temp.expect_error('escape hatch switched off again',
          format('update public.schedules set remarks = %L where id::text = %L', 'again', s_a), 'ARCHIVED_TERM');
        v_res := v_res || row(5, 'archived rows read-only', 'PASS',
          'insert/update/delete/move in/move out blocked; upcoming writable; escape hatch works')::test_results;
      exception when others then
        v_res := v_res || row(5, 'archived rows read-only', 'FAIL', sqlerrm)::test_results;
      end;

      -- ---------------------------------------------------------- 6. null term_id default
      begin
        v_term := (select id from public.academic_terms where status = 'active');
        s_null := pg_temp.add_class(null, 'Saturday', '09:00', '09:30');
        if (select term_id from public.schedules where id::text = s_null) is distinct from v_term then
          raise exception 'class without term_id did not go to the active term';
        end if;
        w_null := pg_temp.add_waitlist(null, 'waiting');
        if (select term_id from public.schedule_waitlist where id::text = w_null) is distinct from v_term then
          raise exception 'waitlist entry without term_id did not go to the active term';
        end if;

        update public.academic_terms set status = 'upcoming' where id = v_term;  -- no active term now
        perform pg_temp.expect_error('no active term',
          format('select pg_temp.add_class(null, %L, %L, %L)', 'Saturday', '12:00', '12:30'), 'NO_ACTIVE_TERM');
        update public.academic_terms set status = 'active' where id = v_term;
        v_res := v_res || row(6, 'null term_id default', 'PASS',
          'rows without term_id go to the active term; NO_ACTIVE_TERM when none is active')::test_results;
      exception when others then
        v_res := v_res || row(6, 'null term_id default', 'FAIL', sqlerrm)::test_results;
      end;

      -- ---------------------------------------------------------- 7. conflicts are per term
      begin
        perform pg_temp.add_class(f.term_b, 'Saturday', '07:00', '08:00');
        perform pg_temp.add_class(f.term_c, 'Saturday', '07:00', '08:00');  -- same room + faculty, other term
        perform pg_temp.expect_error('conflict in the same term',
          format('select pg_temp.add_class(%s, %L, %L, %L)', f.term_b, 'Saturday', '07:30', '08:30'),
          'Schedule conflict detected');
        v_res := v_res || row(7, 'conflicts are per term', 'PASS',
          'same slot allowed across terms, rejected within a term')::test_results;
      exception when others then
        v_res := v_res || row(7, 'conflicts are per term', 'FAIL', sqlerrm)::test_results;
      end;

      -- ---------------------------------------------------------- 11. one waiting entry per class per term
      begin
        -- Term B is active, C is upcoming (planned ahead): the same class may wait in both.
        perform pg_temp.add_waitlist(f.term_b, 'waiting', 'TEST-TERM 11A');
        perform pg_temp.add_waitlist(f.term_c, 'waiting', 'TEST-TERM 11A');
        perform pg_temp.expect_error('duplicate waiting entry in one term',
          format('select pg_temp.add_waitlist(%s, %L, %L)', f.term_b, 'waiting', 'test-term 11a'), null, '23505');
        v_res := v_res || row(11, 'waitlist unique per term', 'PASS',
          'same class waiting in two terms allowed; duplicate within a term rejected (case-insensitive section)')::test_results;
      exception when others then
        v_res := v_res || row(11, 'waitlist unique per term', 'FAIL', sqlerrm)::test_results;
      end;

      -- ---------------------------------------------------------- 12. re-open never creates duplicates
      begin
        -- In upcoming term C: class 12A has an expired entry AND a waiting one; class 12B has two
        -- expired entries. Activating C must not fail: 12A's expired entry stays expired, and
        -- exactly one of 12B's entries is re-opened.
        w_null := pg_temp.add_waitlist(f.term_c, 'expired', 'TEST-TERM 12A');
        perform pg_temp.add_waitlist(f.term_c, 'waiting', 'TEST-TERM 12A');
        perform pg_temp.add_waitlist(f.term_c, 'expired', 'TEST-TERM 12B');
        perform pg_temp.add_waitlist(f.term_c, 'expired', 'TEST-TERM 12B');

        perform public.activate_academic_term(f.term_c, f.term_b, 'archived', f.user_id);

        if pg_temp.term_status(f.term_c) <> 'active' then
          raise exception 'term C was not activated';
        end if;
        if pg_temp.waitlist_status(w_null) <> 'expired' then
          raise exception 'expired 12A entry was re-opened next to an existing waiting one';
        end if;
        select count(*) into v_count from public.schedule_waitlist
          where term_id = f.term_c and section = 'TEST-TERM 12B' and status = 'waiting';
        if v_count <> 1 then
          raise exception 'expected exactly one re-opened 12B entry, found %', v_count;
        end if;
        v_res := v_res || row(12, 're-open skips duplicates', 'PASS',
          'activation succeeds; duplicates stay expired; one entry per class re-opened')::test_results;
      exception when others then
        v_res := v_res || row(12, 're-open skips duplicates', 'FAIL', sqlerrm)::test_results;
      end;

      -- ---------------------------------------------------------- 10. invariant at the end
      begin
        select count(*) into v_count from public.academic_terms where status = 'active';
        if v_count <> 1 then
          raise exception 'expected exactly one active term, found %', v_count;
        end if;
        v_res := v_res || row(10, 'exactly one active term at the end', 'PASS', 'invariant holds')::test_results;
      exception when others then
        v_res := v_res || row(10, 'exactly one active term at the end', 'FAIL', sqlerrm)::test_results;
      end;
    end if;

    -- Undo every change made above; v_res survives because variables are not rolled back.
    raise exception using errcode = 'P0001', message = 'ROLLBACK_TEST_DATA';
  exception when others then
    if sqlerrm <> 'ROLLBACK_TEST_DATA' then
      v_res := v_res || row(99, 'unexpected error', 'FAIL', sqlerrm)::test_results;
    end if;
  end;

  insert into test_results select * from unnest(v_res);

  -- Confirm the rollback worked: no fixture terms remain.
  if exists (select 1 from public.academic_terms where academic_year in ('2098-2099', '2099-2100')) then
    insert into test_results values (100, 'test data rolled back', 'FAIL', 'fixture terms still present');
  else
    insert into test_results values (100, 'test data rolled back', 'PASS', 'no fixture terms or rows remain');
  end if;
end;
$$;

drop function pg_temp.add_class(bigint, text, text, text);
drop function pg_temp.add_waitlist(bigint, text, text);
drop function pg_temp.term_status(bigint);
drop function pg_temp.waitlist_status(text);
drop function pg_temp.expect_error(text, text, text, text);
drop table pg_temp.fx;

select seq, test, status, message
from test_results
order by seq;

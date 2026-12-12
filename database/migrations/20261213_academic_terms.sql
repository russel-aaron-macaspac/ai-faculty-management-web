-- Academic terms: semester archiving and rollover.
--
-- What this does
--   * Creates public.academic_terms (one row per academic year + semester). A term is
--     'upcoming' (planned ahead, fully editable), 'active' (the current semester, used by
--     attendance and insights) or 'archived' (read-only history). At most one term is active.
--   * Adds term_id to public.schedules and public.schedule_waitlist and assigns every
--     existing row to AY 2025-2026, 1st Semester, which becomes the active term.
--   * Allows a new waiting-list status, 'expired': a rollover expires the outgoing term's
--     'waiting' entries, and reactivating that term puts them back to 'waiting'.
--   * Triggers on both tables (same-timing triggers fire in name order):
--       a_set_schedule_term           BEFORE INSERT: a row without term_id goes to the active
--                                     term. This makes it safe to run this migration before
--                                     deploying the new app code: old code and scripts that
--                                     don't know about terms keep working.
--       b_prevent_archived_term_write BEFORE INSERT/UPDATE/DELETE: rows in an archived term
--                                     cannot be inserted, changed, deleted, or moved into or
--                                     out of an archived term.
--     The existing schedule conflict trigger now compares only rows in the same term.
--   * Creates public.activate_academic_term(...), used by the app for rollover and undo.
--     Only service_role may execute it.
--
-- Running it (production)
--   * Everything runs in one transaction: any error leaves the database unchanged.
--   * lock_timeout makes it give up after 5 s if another transaction holds schedules or
--     schedule_waitlist, instead of making every app query queue behind it. If that happens,
--     nothing was changed: wait for a quiet moment and run it again.
--   * Functions are created first (no table locks). The table changes come last, as one short
--     block: from the first ALTER TABLE until COMMIT, schedules and schedule_waitlist are
--     locked against reads and writes. On tables of this size that is well under a second.
--   * Reverse with 20261213_academic_terms_down.sql.
--
-- Escape hatch for genuine admin fixes to archived rows
--   Run the fix in a transaction and enable the bypass for that transaction only:
--       begin;
--       set local app.allow_archived_write = 'on';
--       update public.schedules set ... where id = ...;
--       commit;
--   Always use SET LOCAL, never plain SET: a session-level setting would keep bypassing the
--   protection for every later statement on that pooled connection.
--
-- Requirements
--   Run after 20261130_schedule_conflict_ignore_rejected.sql and the schedule_waitlist
--   migration. Safe to run again.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '2min';

-- ===========================================================================
-- Part 1: new objects. No locks on existing tables except a brief reference
-- lock on users for the foreign keys.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- academic_terms
-- ---------------------------------------------------------------------------
create table if not exists public.academic_terms (
  id bigserial primary key,
  academic_year text not null,
  semester text not null,
  status text not null default 'upcoming',
  starts_on date,
  ends_on date,
  archived_at timestamptz,
  archived_by integer references public.users(user_id) on delete set null,
  created_by integer references public.users(user_id) on delete set null,
  created_at timestamptz not null default now(),
  constraint academic_terms_academic_year_check check (
    case
      when academic_year ~ '^\d{4}-\d{4}$'
        then split_part(academic_year, '-', 2)::int = split_part(academic_year, '-', 1)::int + 1
      else false
    end
  ),
  constraint academic_terms_semester_check check (semester in ('1st', '2nd', 'summer')),
  constraint academic_terms_status_check check (status in ('upcoming', 'active', 'archived')),
  constraint academic_terms_dates_check check (starts_on is null or ends_on is null or starts_on < ends_on),
  constraint academic_terms_year_semester_key unique (academic_year, semester)
);

-- At most one active term. Note: a partial unique index cannot be deferred, so anything that
-- switches the active term must deactivate the old one before activating the new one.
create unique index if not exists academic_terms_one_active
  on public.academic_terms ((true))
  where status = 'active';

-- The app reaches this table only through the service role. Keep the public API keys out.
alter table public.academic_terms enable row level security;
revoke all on public.academic_terms from anon, authenticated;
revoke all on sequence public.academic_terms_id_seq from anon, authenticated;

-- Initial active term: the one the app has been showing all along.
insert into public.academic_terms (academic_year, semester, status)
select '2025-2026', '1st', 'active'
where not exists (select 1 from public.academic_terms);

-- ---------------------------------------------------------------------------
-- Trigger function: a row without a term goes to the active term.
-- ---------------------------------------------------------------------------
create or replace function public.set_row_term_to_active()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
begin
  if new.term_id is null then
    -- FOR SHARE waits for a rollover in progress. In that rare case this snapshot may see no
    -- active row and the insert fails with NO_ACTIVE_TERM; retrying succeeds.
    select id into new.term_id
    from academic_terms
    where status = 'active'
    for share;

    if new.term_id is null then
      raise exception using
        errcode = 'P0001',
        message = format('NO_ACTIVE_TERM: no active academic term for this %s row', tg_table_name),
        hint = 'An admin must activate a semester before classes can be added.';
    end if;
  end if;
  return new;
end;
$function$;

-- ---------------------------------------------------------------------------
-- Trigger function: rows in archived terms are read-only.
-- ---------------------------------------------------------------------------
create or replace function public.prevent_archived_term_write()
returns trigger
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_old_status text;
  v_new_status text;
begin
  -- Escape hatch for admin fixes. Use SET LOCAL only (see the migration header).
  if coalesce(current_setting('app.allow_archived_write', true), '') = 'on' then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  -- FOR SHARE (not just the foreign key's FOR KEY SHARE) conflicts with the status UPDATE
  -- made by activate_academic_term, so a write racing a rollover either commits first
  -- (and the rollover waits for it) or waits and then sees the term as archived.
  if tg_op in ('UPDATE', 'DELETE') then
    select status into v_old_status from academic_terms where id = old.term_id for share;
  end if;

  if tg_op = 'INSERT' or (tg_op = 'UPDATE' and new.term_id is distinct from old.term_id) then
    select status into v_new_status from academic_terms where id = new.term_id for share;
  end if;

  if v_old_status = 'archived' or v_new_status = 'archived' then
    raise exception using
      errcode = 'P0001',
      message = format('ARCHIVED_TERM: %s rows in an archived semester are read-only', tg_table_name),
      hint = 'Select an active or upcoming semester to make changes.';
  end if;

  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$function$;

revoke execute on function public.set_row_term_to_active() from public, anon, authenticated;
revoke execute on function public.prevent_archived_term_write() from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Conflict trigger function: only classes in the same term compete for a room or faculty
-- slot. (trigger_prevent_schedule_conflict sorts after a_/b_, so term_id is already set.)
-- Replacing it before term_id exists is safe: no other session sees this body before COMMIT,
-- and by then the column exists.
-- ---------------------------------------------------------------------------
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
      s.term_id = new.term_id
      and s.day = new.day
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

-- ---------------------------------------------------------------------------
-- activate_academic_term: rollover (outgoing -> 'archived') and undo (outgoing -> 'upcoming').
--
--   p_term_id                  the term to make active
--   p_expected_current_term_id the term the caller believes is active (null = none active);
--                              guards against two admins rolling over at once
--   p_outgoing_status          what the currently active term becomes: 'archived' or 'upcoming'
--   p_actor                    users.user_id of the admin (recorded as archived_by)
--
-- Errors: STALE_TERM (active term changed), TERM_NOT_FOUND, INVALID_ARGUMENT.
-- Retrying a call that already succeeded returns the target without changing anything.
-- ---------------------------------------------------------------------------
create or replace function public.activate_academic_term(
  p_term_id bigint,
  p_expected_current_term_id bigint,
  p_outgoing_status text,
  p_actor integer
)
returns public.academic_terms
language plpgsql
security definer
set search_path = public
as $function$
declare
  v_target academic_terms;
  v_expected_status text;
  v_current_id bigint;
begin
  -- Serialize every activation.
  perform pg_advisory_xact_lock(hashtext('academic_terms.activate'));

  if p_outgoing_status is null or p_outgoing_status not in ('archived', 'upcoming') then
    raise exception using errcode = '22023',
      message = 'INVALID_ARGUMENT: outgoing status must be archived or upcoming';
  end if;

  select * into v_target from academic_terms where id = p_term_id for update;
  if not found then
    raise exception using errcode = 'P0002',
      message = format('TERM_NOT_FOUND: academic term %s does not exist', p_term_id);
  end if;

  -- Idempotent retry: the target is already active and the expected outgoing term already
  -- has the requested status (or there was no outgoing term).
  if v_target.status = 'active' then
    if p_expected_current_term_id is null or p_expected_current_term_id = p_term_id then
      return v_target;
    end if;
    select status into v_expected_status from academic_terms where id = p_expected_current_term_id;
    if v_expected_status = p_outgoing_status then
      return v_target;
    end if;
    raise exception using errcode = 'P0001',
      message = 'STALE_TERM: the target term is already active but the expected current term is not in the requested state';
  end if;

  select id into v_current_id from academic_terms where status = 'active' for update;

  if v_current_id is distinct from p_expected_current_term_id then
    raise exception using errcode = 'P0001',
      message = format('STALE_TERM: the active term is %s, not %s',
        coalesce(v_current_id::text, 'none'), coalesce(p_expected_current_term_id::text, 'none'));
  end if;

  if v_current_id is not null then
    if p_outgoing_status = 'archived' then
      -- Must run while the outgoing term is still active: once it is archived, the
      -- archived-term trigger blocks changes to its waiting-list rows.
      -- Only 'waiting' entries expire; 'removed' and 'scheduled' are history and stay as they are.
      update schedule_waitlist
      set status = 'expired', resolved_at = now()
      where term_id = v_current_id and status = 'waiting';
    end if;

    -- Deactivate the outgoing term BEFORE activating the target: academic_terms_one_active
    -- is a partial unique index, which cannot be deferred to the end of the transaction.
    update academic_terms
    set status = p_outgoing_status,
        archived_at = case when p_outgoing_status = 'archived' then now() end,
        archived_by = case when p_outgoing_status = 'archived' then p_actor end
    where id = v_current_id;
  end if;

  update academic_terms
  set status = 'active', archived_at = null, archived_by = null
  where id = p_term_id
  returning * into v_target;

  -- Only a rollover expires entries, so reactivating a term reopens them.
  update schedule_waitlist
  set status = 'waiting', resolved_at = null
  where term_id = p_term_id and status = 'expired';

  return v_target;
end;
$function$;

revoke execute on function public.activate_academic_term(bigint, bigint, text, integer) from public, anon, authenticated;
grant execute on function public.activate_academic_term(bigint, bigint, text, integer) to service_role;

-- ===========================================================================
-- Part 2: changes to existing tables. From the first ALTER below until COMMIT,
-- schedules and schedule_waitlist are locked (ACCESS EXCLUSIVE). Keep this block short.
-- ===========================================================================

-- term_id: added with the seed term as a constant default, so existing rows are filled
-- without an UPDATE (no row triggers fire, no table rewrite); then the default is dropped.
-- The foreign key check scans each table once.
do $$
declare
  v_seed_term_id bigint;
  v_table text;
begin
  select id into v_seed_term_id
  from public.academic_terms
  where academic_year = '2025-2026' and semester = '1st';

  if v_seed_term_id is null then
    raise exception 'Seed term AY 2025-2026 1st Semester is missing';
  end if;

  foreach v_table in array array['schedules', 'schedule_waitlist'] loop
    if not exists (
      select 1 from information_schema.columns
      where table_schema = 'public' and table_name = v_table and column_name = 'term_id'
    ) then
      execute format(
        'alter table public.%I add column term_id bigint not null default %s references public.academic_terms(id)',
        v_table, v_seed_term_id
      );
      execute format('alter table public.%I alter column term_id drop default', v_table);
    end if;
  end loop;
end
$$;

create index if not exists schedules_term_id_day_idx on public.schedules (term_id, day);
create index if not exists schedule_waitlist_term_id_status_idx on public.schedule_waitlist (term_id, status);

-- Waiting-list statuses: keep 'removed' (set by DELETE /api/scheduling/waitlist), add 'expired'.
alter table public.schedule_waitlist drop constraint if exists schedule_waitlist_status_check;
alter table public.schedule_waitlist
  add constraint schedule_waitlist_status_check
  check (status in ('waiting', 'scheduled', 'removed', 'expired'));

drop trigger if exists a_set_schedule_term on public.schedules;
create trigger a_set_schedule_term
  before insert on public.schedules
  for each row execute function public.set_row_term_to_active();

drop trigger if exists b_prevent_archived_term_write on public.schedules;
create trigger b_prevent_archived_term_write
  before insert or update or delete on public.schedules
  for each row execute function public.prevent_archived_term_write();

drop trigger if exists a_set_schedule_term on public.schedule_waitlist;
create trigger a_set_schedule_term
  before insert on public.schedule_waitlist
  for each row execute function public.set_row_term_to_active();

drop trigger if exists b_prevent_archived_term_write on public.schedule_waitlist;
create trigger b_prevent_archived_term_write
  before insert or update or delete on public.schedule_waitlist
  for each row execute function public.prevent_archived_term_write();

commit;

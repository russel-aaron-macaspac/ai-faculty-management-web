-- Waiting list: one waiting entry per class PER ACADEMIC TERM.
--
-- Why
--   schedule_waitlist_one_waiting allowed one 'waiting' row per (subject, section, faculty) across
--   all terms. With academic terms (20261213_academic_terms.sql) the same class can legitimately
--   wait in two terms (e.g. the active one and an upcoming one planned ahead), and reactivating a
--   term (undo a rollover) failed when it re-opened an entry that was waiting in another term.
--
-- What this does
--   * Recreates schedule_waitlist_one_waiting with term_id as the first column; same columns and
--     WHERE clause otherwise.
--   * Replaces activate_academic_term(): when a term is (re)activated, its 'expired' entries are
--     re-opened only where that does not create a duplicate waiting entry in the term. Skipped
--     rows stay 'expired'. Signature, behaviour and privileges are otherwise unchanged.
--
-- Running it (production)
--   One transaction: any error leaves the database unchanged. Rebuilding the index briefly blocks
--   writes to schedule_waitlist (a small table: well under a second). lock_timeout makes it give up
--   after 5 s instead of queueing app queries; just run it again later.
--   Reversed by 20261213_academic_terms_down.sql. Safe to run again.

begin;

set local lock_timeout = '5s';
set local statement_timeout = '2min';

-- ---------------------------------------------------------------------------
-- activate_academic_term (no table locks)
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

  -- Only a rollover expires entries, so reactivating a term re-opens them, but never into a
  -- duplicate (schedule_waitlist_one_waiting: one waiting entry per class per term):
  --   * skip a class that already has a waiting entry in this term;
  --   * of several expired entries for the same class, re-open only the most recent.
  -- Skipped entries stay 'expired'.
  update schedule_waitlist w
  set status = 'waiting', resolved_at = null
  where w.id in (
    select distinct on (e.subject_id, lower(e.section), e.faculty_id) e.id
    from schedule_waitlist e
    where e.term_id = p_term_id
      and e.status = 'expired'
      and not exists (
        select 1
        from schedule_waitlist d
        where d.term_id = e.term_id
          and d.status = 'waiting'
          and d.subject_id = e.subject_id
          and lower(d.section) = lower(e.section)
          and d.faculty_id = e.faculty_id
      )
    order by e.subject_id, lower(e.section), e.faculty_id, e.created_at desc nulls last, e.id desc
  );

  return v_target;
end;
$function$;

revoke execute on function public.activate_academic_term(bigint, bigint, text, integer) from public, anon, authenticated;
grant execute on function public.activate_academic_term(bigint, bigint, text, integer) to service_role;

-- ---------------------------------------------------------------------------
-- Term-aware unique index (blocks writes to schedule_waitlist until COMMIT)
-- ---------------------------------------------------------------------------
drop index if exists public.schedule_waitlist_one_waiting;
create unique index schedule_waitlist_one_waiting
  on public.schedule_waitlist using btree (term_id, subject_id, lower(section), faculty_id)
  where (status = 'waiting'::text);

commit;

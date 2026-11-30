-- Rejected schedules no longer block a room or faculty slot.
--
-- The app (generator and /api/scheduling conflict checks) already ignores rejected
-- schedules, but this trigger counted them, so saving into a slot held only by a
-- rejected class failed with "Schedule conflict detected (room or faculty already booked)".
-- Rejecting a class is also always allowed, even if its slot is now used by another class.
--
-- The trigger trigger_prevent_schedule_conflict on public.schedules keeps calling this function.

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

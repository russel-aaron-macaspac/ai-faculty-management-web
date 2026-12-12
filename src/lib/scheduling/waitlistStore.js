// Supabase access for the room waiting list (table: schedule_waitlist).
// Every write here is best-effort: a waiting-list failure (e.g. the migration
// has not been run yet) must never block schedule generation or saving.
import {
  findResolvedEntryIds,
  planWaitlistUpsert,
  scheduleSectionNames,
  selectWaitlistCandidates,
  waitlistKey,
} from "@/lib/scheduling/waitlist";

export const WAITLIST_TABLE = "schedule_waitlist";

const WAITLIST_COLUMNS = "id, term_id, subject_id, faculty_id, section, code, name, reason, duration_minutes, required_equipment_type, department_id, status, attempts, created_at, last_attempt_at";

/** True when the waiting list table is missing or not granted to the server role: the migration has not (fully) run. */
export function isMissingWaitlistTable(error) {
  const text = `${error?.code || ""} ${error?.message || ""}`;
  return error?.code === "42P01" || error?.code === "PGRST205" || error?.code === "42501"
    || (/schedule_waitlist/i.test(text) && /does not exist|could not find|permission denied/i.test(text));
}

/**
 * Put the room-full classes from a failed generation on the waiting list.
 * New classes are added; classes already waiting get their reason and attempt count refreshed.
 * Entries belong to the academic term the generation ran for (termId; the database falls back to
 * the active term when it is missing).
 * Returns how many classes are on the list from this run (0 on any failure).
 */
export async function addRoomFullClassesToWaitlist(supabase, { items, requestedClasses = [], facultyById, actor, termId = null }) {
  try {
    const requestedByKey = new Map(requestedClasses.map((requested) => [waitlistKey(requested), requested]));
    const candidates = selectWaitlistCandidates(items).map((candidate) => {
      const requested = requestedByKey.get(waitlistKey(candidate));
      return {
        ...candidate,
        name: candidate.name || requested?.name || "",
        durationMinutes: candidate.durationMinutes ?? (Number(requested?.durationMinutes) || null),
        requiredEquipmentType: candidate.requiredEquipmentType ?? requested?.requiredEquipmentType ?? null,
      };
    });
    if (candidates.length === 0) return 0;

    let existingQuery = supabase
      .from(WAITLIST_TABLE)
      .select("id, subject_id, section, faculty_id, attempts")
      .eq("status", "waiting")
      .in("subject_id", [...new Set(candidates.map((candidate) => candidate.subjectId))]);
    if (termId != null) existingQuery = existingQuery.eq("term_id", termId);
    const { data: existing, error: existingError } = await existingQuery;
    if (existingError) throw existingError;

    const now = new Date().toISOString();
    const { inserts, updates } = planWaitlistUpsert(candidates, existing || []);
    const createdBy = actor?.user?.user_id != null ? String(actor.user.user_id) : null;

    if (inserts.length > 0) {
      const rows = inserts.map((candidate) => ({
        subject_id: candidate.subjectId,
        faculty_id: candidate.facultyId,
        section: candidate.section,
        code: candidate.code,
        name: candidate.name,
        reason: candidate.reason,
        duration_minutes: candidate.durationMinutes,
        required_equipment_type: candidate.requiredEquipmentType,
        department_id: facultyById?.get(candidate.facultyId)?.department_id != null ? String(facultyById.get(candidate.facultyId).department_id) : null,
        created_by: createdBy,
        created_at: now,
        last_attempt_at: now,
        ...(termId != null ? { term_id: Number(termId) } : {}),
      }));
      const { error } = await supabase.from(WAITLIST_TABLE).insert(rows);
      if (error) throw error;
    }
    await Promise.all(updates.map(async ({ id, attempts, candidate }) => {
      const { error } = await supabase
        .from(WAITLIST_TABLE)
        .update({ reason: candidate.reason, attempts, last_attempt_at: now })
        .eq("id", id)
        .eq("status", "waiting");
      if (error) throw error;
    }));
    return candidates.length;
  } catch (error) {
    if (isMissingWaitlistTable(error)) console.warn("[WAITLIST] schedule_waitlist table is missing or not granted; run database/migrations/20261130_schedule_waitlist.sql.");
    else console.error("[WAITLIST] Could not update the waiting list", error);
    return 0;
  }
}

/** Mark waiting entries for this subject + section(s) in the class's term as scheduled. Best-effort. */
export async function markWaitlistScheduled(supabase, { subjectId, section, termId = null }) {
  const sections = scheduleSectionNames(section);
  if (subjectId == null || sections.length === 0) return;
  try {
    let query = supabase
      .from(WAITLIST_TABLE)
      .select("id, subject_id, section")
      .eq("status", "waiting")
      .eq("subject_id", String(subjectId));
    if (termId != null) query = query.eq("term_id", termId);
    const { data, error } = await query;
    if (error) throw error;
    const ids = findResolvedEntryIds(data || [], [{ subject_id: subjectId, section }]);
    if (ids.length === 0) return;
    const { error: updateError } = await supabase
      .from(WAITLIST_TABLE)
      .update({ status: "scheduled", resolved_at: new Date().toISOString() })
      .in("id", ids);
    if (updateError) throw updateError;
  } catch (error) {
    if (!isMissingWaitlistTable(error)) console.error("[WAITLIST] Could not resolve waiting entries", error);
  }
}

/**
 * Waiting entries of one academic term visible to the actor, oldest first. Entries whose class
 * has since been scheduled in that term (by any route) are resolved on the way out, unless the
 * term is archived (read-only: nothing is changed, the list is only shown).
 */
export async function listWaitlist(supabase, actor, { termId, readOnly = false } = {}) {
  let query = supabase.from(WAITLIST_TABLE).select(WAITLIST_COLUMNS).eq("status", "waiting").order("created_at", { ascending: true }).order("id", { ascending: true });
  if (termId != null) query = query.eq("term_id", termId);
  if (actor.role === "program_chair") query = query.eq("department_id", String(actor.departmentId));
  const { data, error } = await query;
  if (error) throw error;
  let entries = data || [];

  if (entries.length > 0 && !readOnly) {
    let schedulesQuery = supabase
      .from("schedules")
      .select("subject_id, section")
      .in("subject_id", [...new Set(entries.map((entry) => entry.subject_id))])
      .neq("status", "rejected");
    if (termId != null) schedulesQuery = schedulesQuery.eq("term_id", termId);
    const { data: schedules, error: schedulesError } = await schedulesQuery;
    if (schedulesError) throw schedulesError;
    const resolvedIds = new Set(findResolvedEntryIds(entries, schedules || []));
    if (resolvedIds.size > 0) {
      const { error: updateError } = await supabase
        .from(WAITLIST_TABLE)
        .update({ status: "scheduled", resolved_at: new Date().toISOString() })
        .in("id", [...resolvedIds]);
      if (updateError) console.error("[WAITLIST] Could not resolve scheduled entries", updateError);
      entries = entries.filter((entry) => !resolvedIds.has(String(entry.id)));
    }
  }

  const facultyIds = [...new Set(entries.map((entry) => entry.faculty_id))];
  let facultyNameById = new Map();
  if (facultyIds.length > 0) {
    const { data: faculty, error: facultyError } = await supabase
      .from("users")
      .select("user_id, first_name, middle_name, last_name")
      .in("user_id", facultyIds);
    if (facultyError) throw facultyError;
    facultyNameById = new Map((faculty || []).map((row) => [String(row.user_id), [row.first_name, row.middle_name, row.last_name].filter(Boolean).join(" ")]));
  }

  return entries.map((entry) => ({
    id: String(entry.id),
    termId: entry.term_id != null ? String(entry.term_id) : null,
    subjectId: String(entry.subject_id),
    facultyId: String(entry.faculty_id),
    facultyName: facultyNameById.get(String(entry.faculty_id)) || "",
    code: entry.code,
    name: entry.name,
    section: entry.section,
    reason: entry.reason,
    durationMinutes: entry.duration_minutes,
    requiredEquipmentType: entry.required_equipment_type,
    departmentId: entry.department_id,
    attempts: entry.attempts,
    createdAt: entry.created_at,
    lastAttemptAt: entry.last_attempt_at,
  }));
}

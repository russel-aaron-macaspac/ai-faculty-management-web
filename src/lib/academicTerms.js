// Server-side access to academic terms (table: academic_terms, migration 20261213_academic_terms.sql).
//
// Reads default to the active term; `?termId=` selects another one (archived terms stay viewable).
// Writes go to the selected term unless it is archived: upcoming terms are fully writable so the
// next semester can be planned ahead. The database enforces the same rule with triggers, whose
// errors (ARCHIVED_TERM, STALE_TERM, ...) are mapped to 409 responses by termDbErrorResponse().
import { formatTermLabel } from "@/lib/academicTermRules";

export const TERM_COLUMNS = "id, academic_year, semester, status, starts_on, ends_on, archived_at, archived_by, created_at";

export const ARCHIVED_TERM_MESSAGE = "This semester is archived and read-only. Select an active or upcoming semester to make changes.";
export const SEMESTER_CHANGED_MESSAGE = "The semester changed while you were working (it was archived or rolled over). Reload the page and run it again.";
export const NO_ACTIVE_TERM_MESSAGE = "No semester is active. Ask an administrator to activate one under Academic Terms.";

/**
 * One-line description of a thrown or Supabase error for server logs: "42501 permission denied for
 * table academic_terms | hint: ...". Supabase errors are plain objects whose fields don't always
 * show when logged.
 */
export function describeError(error) {
  if (!error) return "unknown error";
  if (typeof error === "string") return error;
  const parts = [[error.code, error.message].filter(Boolean).join(" ") || String(error)];
  if (error.details) parts.push(`details: ${error.details}`);
  if (error.hint) parts.push(`hint: ${error.hint}`);
  return parts.join(" | ");
}

export function toTerm(row) {
  if (!row) return null;
  const term = {
    id: String(row.id),
    academicYear: row.academic_year,
    semester: row.semester,
    status: row.status,
    startsOn: row.starts_on ?? null,
    endsOn: row.ends_on ?? null,
    archivedAt: row.archived_at ?? null,
    archivedBy: row.archived_by != null ? String(row.archived_by) : null,
    createdAt: row.created_at ?? null,
  };
  return { ...term, label: formatTermLabel(term) };
}

export function isTermIdParam(value) {
  return typeof value === "string" && /^\d+$/.test(value.trim());
}

export async function listTerms(supabase) {
  const { data, error } = await supabase
    .from("academic_terms")
    .select(TERM_COLUMNS)
    .order("academic_year", { ascending: false })
    .order("semester", { ascending: false });
  if (error) throw error;
  return (data || []).map(toTerm);
}

export async function getActiveTerm(supabase) {
  const { data, error } = await supabase.from("academic_terms").select(TERM_COLUMNS).eq("status", "active").maybeSingle();
  if (error) throw error;
  return toTerm(data);
}

/** Thrown by getActiveTermId() when the active term cannot be loaded. */
export class ActiveTermUnavailableError extends Error {
  constructor(cause) {
    super(`Could not load the active semester (${describeError(cause)})`);
    this.name = "ActiveTermUnavailableError";
    this.code = "ACTIVE_TERM_UNAVAILABLE";
    this.cause = cause;
  }
}

/**
 * Active term id, or null when no term is active (then nobody has classes: callers return nothing).
 * Fails closed: if the lookup itself fails it logs and throws ActiveTermUnavailableError. Callers
 * must never fall back to reading every semester.
 */
export async function getActiveTermId(supabase) {
  try {
    return (await getActiveTerm(supabase))?.id ?? null;
  } catch (error) {
    console.error(`[ACADEMIC TERMS] Could not load the active term: ${describeError(error)}`);
    throw new ActiveTermUnavailableError(error);
  }
}

export async function getTermById(supabase, termId) {
  const { data, error } = await supabase.from("academic_terms").select(TERM_COLUMNS).eq("id", termId).maybeSingle();
  if (error) throw error;
  return toTerm(data);
}

/**
 * The term a read should show: `termId` if given, else the active term.
 * Returns { term } (term may be null when nothing is active) or { error, status }.
 */
export async function resolveReadTerm(supabase, termId) {
  if (termId == null || termId === "") return { term: await getActiveTerm(supabase) };
  if (!isTermIdParam(String(termId))) return { error: "termId must be a numeric id", status: 400 };
  const term = await getTermById(supabase, String(termId).trim());
  if (!term) return { error: "Academic term not found", status: 404 };
  return { term };
}

/**
 * The term a write goes to: `termId` if given, else the active term. Archived terms are refused.
 * `staleMessage` is used when the given term has been archived since the client loaded it.
 * Returns { term } or { error, status }.
 */
export async function resolveWritableTerm(supabase, termId, { staleMessage = ARCHIVED_TERM_MESSAGE } = {}) {
  const resolved = await resolveReadTerm(supabase, termId);
  if (resolved.error) return resolved;
  if (!resolved.term) return { error: NO_ACTIVE_TERM_MESSAGE, status: 409 };
  if (resolved.term.status === "archived") return { error: staleMessage, status: 409, term: resolved.term };
  return { term: resolved.term };
}

/** Status of the term a schedule belongs to. Returns { termId, termStatus } or { error, status }. */
export async function getScheduleTerm(supabase, scheduleId) {
  const { data: schedule, error } = await supabase.from("schedules").select("id, term_id").eq("id", scheduleId).maybeSingle();
  if (error) throw error;
  if (!schedule) return { error: "Schedule not found", status: 404 };
  const term = await getTermById(supabase, schedule.term_id);
  return { termId: String(schedule.term_id), termStatus: term?.status ?? null, term };
}

/** Refuses changes to a schedule in an archived term. Returns { termId, term } or { error, status }. */
export async function assertScheduleWritable(supabase, scheduleId) {
  const result = await getScheduleTerm(supabase, scheduleId);
  if (result.error) return result;
  if (result.termStatus === "archived") return { error: "This class belongs to an archived semester and is read-only.", status: 409 };
  return result;
}

/**
 * Maps errors raised by the academic-term triggers and activate_academic_term() to
 * { error, status }, or returns null for any other error.
 */
export function termDbErrorResponse(error, { archivedMessage = ARCHIVED_TERM_MESSAGE } = {}) {
  const message = String(error?.message ?? "");
  if (message.startsWith("ARCHIVED_TERM:")) return { error: archivedMessage, status: 409, code: "ARCHIVED_TERM" };
  if (message.startsWith("STALE_TERM:")) {
    return { error: "The active semester changed while you were working. Reload and try again.", status: 409, code: "STALE_TERM" };
  }
  if (message.startsWith("NO_ACTIVE_TERM:")) return { error: NO_ACTIVE_TERM_MESSAGE, status: 409, code: "NO_ACTIVE_TERM" };
  if (message.startsWith("TERM_NOT_FOUND:")) return { error: "Academic term not found", status: 404, code: "TERM_NOT_FOUND" };
  if (message.startsWith("INVALID_ARGUMENT:")) return { error: message.replace("INVALID_ARGUMENT: ", ""), status: 400, code: "INVALID_ARGUMENT" };
  return null;
}

/** Counts used by the rollover preview: classes by status and waiting waitlist entries. */
export async function getTermSummary(supabase, termId) {
  const [{ data: schedules, error: scheduleError }, { count: waitlistWaiting, error: waitlistError }] = await Promise.all([
    supabase.from("schedules").select("status").eq("term_id", termId),
    supabase.from("schedule_waitlist").select("id", { count: "exact", head: true }).eq("term_id", termId).eq("status", "waiting"),
  ]);
  if (scheduleError) throw scheduleError;
  if (waitlistError) throw waitlistError;

  const byStatus = {};
  for (const row of schedules || []) byStatus[row.status] = (byStatus[row.status] || 0) + 1;
  const total = (schedules || []).length;
  const approved = byStatus.approved || 0;
  const rejected = byStatus.rejected || 0;
  return {
    classes: { total, approved, rejected, pending: total - approved - rejected, byStatus },
    waitlistWaiting: waitlistWaiting || 0,
  };
}

/**
 * Whether rows referencing something sit in an archived term (delete guards).
 * `column`/`value` select the schedules, e.g. ("faculty_id", 17).
 */
export async function countArchivedTermSchedules(supabase, column, value) {
  const { data: archivedTerms, error: termsError } = await supabase.from("academic_terms").select("id").eq("status", "archived");
  if (termsError) throw termsError;
  const ids = (archivedTerms || []).map((term) => term.id);
  if (ids.length === 0) return 0;
  const { count, error } = await supabase
    .from("schedules")
    .select("id", { count: "exact", head: true })
    .eq(column, value)
    .in("term_id", ids);
  if (error) throw error;
  return count || 0;
}

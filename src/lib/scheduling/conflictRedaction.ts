/**
 * Redacts schedule-conflict details before they are returned to a program chair.
 * A room conflict caused by another program's booking is reduced to the room
 * name, day, time window, and the owning program's name; the other program's
 * subject, section, faculty, and ids never leave the server. Conflicts within the chair's own program keep
 * their full details. Unknown ownership (missing faculty or department) is
 * treated as another program's booking (fail closed).
 */

export interface RedactionActor {
  role: string;
  departmentId: number | string | null;
}

type Detail = Record<string, unknown>;

export interface ScheduleConflict {
  conflict_type: string;
  details?: Detail[];
}

export type ForeignRoomConflictDetail = {
  foreign: true;
  day: string;
  start_time: string;
  end_time: string;
  room: { name: string };
  /** Owning program's name; omitted when the department is unknown. */
  program?: { name: string };
};

type DepartmentQuery = PromiseLike<{ data: { department_id?: unknown; name?: unknown }[] | null; error: unknown }>;
type DepartmentClient = { from(table: "departments"): { select(columns: string): DepartmentQuery } };

/**
 * Loads department id -> program name for labelling foreign room conflicts.
 * Only needed when a program chair hits a room conflict; failures fall back to
 * the generic "another program" wording.
 */
export async function loadProgramNamesForConflicts(
  supabase: DepartmentClient,
  actor: RedactionActor,
  conflicts: ScheduleConflict[] | null | undefined,
): Promise<Map<string, string>> {
  const names = new Map<string, string>();
  if (actor.role !== "program_chair" || !(conflicts || []).some((conflict) => conflict.conflict_type === "room")) return names;
  try {
    const { data, error } = await supabase.from("departments").select("department_id, name");
    if (error) throw error;
    for (const department of data || []) {
      const name = String(department?.name ?? "").trim();
      if (department?.department_id != null && name) names.set(String(department.department_id), name);
    }
  } catch (loadError) {
    console.error("[CONFLICT PROGRAM NAMES ERROR]", loadError);
  }
  return names;
}

function sameDepartment(left: unknown, right: unknown): boolean {
  return left != null && right != null && String(left) === String(right);
}

function facultyDepartmentId(detail: Detail): unknown {
  const faculty = detail.faculty as { department_id?: unknown } | null | undefined;
  return faculty?.department_id ?? null;
}

function withoutFacultyDepartment(detail: Detail): Detail {
  const faculty = detail.faculty as Record<string, unknown> | null | undefined;
  if (!faculty || typeof faculty !== "object" || !("department_id" in faculty)) return detail;
  const rest = { ...faculty };
  delete rest.department_id;
  return { ...detail, faculty: rest };
}

export function toForeignRoomConflictDetail(detail: Detail, programNames: Map<string, string> = new Map()): ForeignRoomConflictDetail {
  const room = detail.room as { name?: unknown } | null | undefined;
  const departmentId = facultyDepartmentId(detail);
  const programName = departmentId != null ? programNames.get(String(departmentId)) : undefined;
  return {
    foreign: true,
    day: String(detail.day ?? ""),
    start_time: String(detail.start_time ?? "").slice(0, 5),
    end_time: String(detail.end_time ?? "").slice(0, 5),
    room: { name: String(room?.name ?? "").trim() },
    ...(programName ? { program: { name: programName } } : {}),
  };
}

export function redactConflictsForActor(
  actor: RedactionActor,
  conflicts: ScheduleConflict[] | null | undefined,
  programNames: Map<string, string> = new Map(),
): ScheduleConflict[] {
  const list = conflicts || [];
  if (actor.role !== "program_chair") return list;
  return list.map((conflict) => {
    if (conflict.conflict_type !== "room") return conflict;
    return {
      conflict_type: conflict.conflict_type,
      details: (conflict.details || []).map((detail) =>
        sameDepartment(actor.departmentId, facultyDepartmentId(detail))
          ? withoutFacultyDepartment(detail)
          : toForeignRoomConflictDetail(detail, programNames)),
    };
  });
}

/* ---------- Client-side message formatting (shared by Facultyloadgrid) ---------- */

export function getExistingScheduleLabel(detail: Detail): string {
  const subject = detail.subject as { code?: string; name?: string } | null | undefined;
  const code = subject?.code || "Another class";
  const name = subject?.name ? ` - ${subject.name}` : "";
  const section = detail.section ? ` (${String(detail.section)})` : "";
  const faculty = detail.faculty as { first_name?: string; middle_name?: string; last_name?: string } | null | undefined;
  const facultyName = [faculty?.first_name, faculty?.middle_name, faculty?.last_name].filter(Boolean).join(" ");
  return `${code}${name}${section}${facultyName ? `, assigned to ${facultyName}` : ""}`;
}

export function describeRoomConflict(
  detail: Detail,
  fallback: { roomName: string; day: string },
  formatTime: (startTime: unknown, endTime: unknown) => string,
): string {
  const roomName = String((detail.room as { name?: string } | null | undefined)?.name || fallback.roomName);
  const day = String(detail.day || fallback.day);
  if (detail.foreign === true) {
    const start = String(detail.start_time ?? "").slice(0, 5);
    const end = String(detail.end_time ?? "").slice(0, 5);
    const programName = String((detail.program as { name?: unknown } | null | undefined)?.name ?? "").trim();
    return `Room ${roomName} is booked by ${programName || "another program"} on ${day} ${start}-${end}`;
  }
  return `Room conflict: ${roomName} is occupied by ${getExistingScheduleLabel(detail)} on ${day} at ${formatTime(detail.start_time, detail.end_time)}. Choose another room or time.`;
}

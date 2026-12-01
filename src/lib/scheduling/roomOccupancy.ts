/**
 * Room occupancy: a narrow, read-only view of which physical rooms are booked
 * and when. Every output object is built field by field from an explicit
 * allow-list so faculty, remarks, or any other schedule column can never leak
 * to the caller. Besides room and time, only the owning
 * program's name, the assigned faculty's display name, the subject code/name,
 * and the section are shown; faculty email/ids, remarks, and status never
 * leave the server.
 */

export const OCCUPANCY_ROLES = ["program_chair", "dean", "admin"] as const;

export const OCCUPANCY_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

const NON_PHYSICAL_ROOM = /\b(online|virtual|remote|tbd|tba)\b/i;

export interface OccupancyActor {
  role: string;
  departmentId: number | string | null;
}

export interface OccupancyRoom {
  roomId: string;
  roomName: string;
  equipmentType: string | null;
  capacity: number | null;
}

export interface OccupancyBooking extends OccupancyRoom {
  day: string;
  startTime: string;
  endTime: string;
  mine: boolean;
  /** Name of the program (department) that owns the booking, when known. */
  programName: string | null;
  subjectCode: string | null;
  subjectName: string | null;
  section: string | null;
  /** Display name of the assigned faculty ("First M. Last"), when known. */
  facultyName: string | null;
}

export interface RawRoom {
  id?: number | string | null;
  name?: string | null;
  capacity?: number | string | null;
  equipment_type?: string | null;
}

export interface RawOccupancyRow {
  room_id?: number | string | null;
  day?: string | null;
  start_time?: string | null;
  end_time?: string | null;
  status?: string | null;
  section?: string | null;
  subject?: { code?: string | null; name?: string | null } | null;
  room?: RawRoom | null;
  faculty?: {
    department_id?: number | string | null;
    first_name?: string | null;
    middle_name?: string | null;
    last_name?: string | null;
  } | null;
}

type ActorResult =
  | { error: string; status?: number }
  | { error?: undefined; status?: undefined; role?: string | null; departmentId?: number | string | null };

/** Fail closed: anything that is not an authenticated, allow-listed role is rejected. */
export function authorizeOccupancyActor(actorResult: ActorResult | null | undefined):
  | { ok: true; actor: OccupancyActor }
  | { ok: false; error: string; status: number } {
  if (!actorResult) return { ok: false, error: "Authentication required", status: 401 };
  if (actorResult.error) {
    const status = Number.isInteger(actorResult.status) ? Number(actorResult.status) : 401;
    return { ok: false, error: actorResult.error, status };
  }
  const role = "role" in actorResult && typeof actorResult.role === "string" ? actorResult.role : "";
  if (!(OCCUPANCY_ROLES as readonly string[]).includes(role)) {
    return { ok: false, error: "Program chair, dean, or admin access required", status: 403 };
  }
  const departmentId = "departmentId" in actorResult ? actorResult.departmentId ?? null : null;
  return { ok: true, actor: { role, departmentId } };
}

export function isPhysicalRoomName(name: unknown): boolean {
  const value = String(name ?? "").trim();
  return value.length > 0 && !NON_PHYSICAL_ROOM.test(value);
}

function toHHMM(value: unknown): string {
  return String(value ?? "").slice(0, 5);
}

function toCapacity(value: unknown): number | null {
  if (value == null || value === "") return null;
  const capacity = Number(value);
  return Number.isFinite(capacity) ? capacity : null;
}

function toText(value: unknown): string | null {
  const text = String(value ?? "").trim();
  return text ? text : null;
}

/** "First M. Last" built only from name parts; null when no name is set. */
export function toFacultyName(faculty: RawOccupancyRow["faculty"]): string | null {
  if (!faculty) return null;
  const first = toText(faculty.first_name);
  const middle = toText(faculty.middle_name);
  const last = toText(faculty.last_name);
  const name = [first, middle ? `${middle[0].toUpperCase()}.` : null, last].filter(Boolean).join(" ");
  return name || null;
}

function isOwnDepartment(actor: OccupancyActor, departmentId: unknown): boolean {
  return actor.departmentId != null
    && departmentId != null
    && String(actor.departmentId) === String(departmentId);
}

export function toOccupancyRoom(room: RawRoom | null | undefined): OccupancyRoom | null {
  if (!room || room.id == null || !isPhysicalRoomName(room.name)) return null;
  return {
    roomId: String(room.id),
    roomName: String(room.name).trim(),
    equipmentType: room.equipment_type ? String(room.equipment_type) : null,
    capacity: toCapacity(room.capacity),
  };
}

export function toOccupancyRooms(rooms: RawRoom[] | null | undefined): OccupancyRoom[] {
  return (rooms || [])
    .map(toOccupancyRoom)
    .filter((room): room is OccupancyRoom => room !== null)
    .sort((left, right) => left.roomName.localeCompare(right.roomName));
}

export interface RawDepartment {
  department_id?: number | string | null;
  name?: string | null;
}

/** Maps department id -> trimmed name, skipping rows without an id or name. */
export function toProgramNames(departments: RawDepartment[] | null | undefined): Map<string, string> {
  const names = new Map<string, string>();
  for (const department of departments || []) {
    const name = String(department?.name ?? "").trim();
    if (department?.department_id != null && name) names.set(String(department.department_id), name);
  }
  return names;
}

export function toRoomOccupancy(
  rows: RawOccupancyRow[] | null | undefined,
  actor: OccupancyActor,
  programNames: Map<string, string> = new Map(),
): OccupancyBooking[] {
  const bookings: OccupancyBooking[] = [];
  for (const row of rows || []) {
    if (!row || row.status === "rejected") continue;
    const room = toOccupancyRoom(row.room ? { ...row.room, id: row.room.id ?? row.room_id } : null);
    if (!room) continue;
    const day = String(row.day ?? "");
    const startTime = toHHMM(row.start_time);
    const endTime = toHHMM(row.end_time);
    if (!OCCUPANCY_DAYS.includes(day) || !startTime || !endTime) continue;
    bookings.push({
      roomId: room.roomId,
      roomName: room.roomName,
      equipmentType: room.equipmentType,
      capacity: room.capacity,
      day,
      startTime,
      endTime,
      mine: isOwnDepartment(actor, row.faculty?.department_id),
      programName: row.faculty?.department_id != null
        ? programNames.get(String(row.faculty.department_id)) ?? null
        : null,
      subjectCode: toText(row.subject?.code),
      subjectName: toText(row.subject?.name),
      section: toText(row.section),
      facultyName: toFacultyName(row.faculty),
    });
  }
  return bookings.sort((left, right) =>
    left.roomName.localeCompare(right.roomName)
    || OCCUPANCY_DAYS.indexOf(left.day) - OCCUPANCY_DAYS.indexOf(right.day)
    || left.startTime.localeCompare(right.startTime));
}

export interface OccupancyFilters {
  roomId: string | null;
  day: string | null;
}

/** Validates raw query params. Empty values mean "no filter"; malformed values are rejected. */
export function parseOccupancyFilters(params: { get(name: string): string | null }):
  | { ok: true; filters: OccupancyFilters }
  | { ok: false; error: string } {
  const roomId = params.get("roomId")?.trim() || null;
  const day = params.get("day")?.trim() || null;
  if (roomId && !/^[A-Za-z0-9_-]{1,64}$/.test(roomId)) return { ok: false, error: "Invalid roomId" };
  if (day && !OCCUPANCY_DAYS.includes(day)) return { ok: false, error: "Invalid day" };
  return { ok: true, filters: { roomId, day } };
}

export function filterOccupancyRooms(rooms: OccupancyRoom[], filters: OccupancyFilters): OccupancyRoom[] {
  return rooms.filter((room) => !filters.roomId || room.roomId === filters.roomId);
}

export function filterOccupancyBookings(bookings: OccupancyBooking[], filters: OccupancyFilters): OccupancyBooking[] {
  return bookings.filter((booking) =>
    (!filters.roomId || booking.roomId === filters.roomId)
    && (!filters.day || booking.day === filters.day));
}

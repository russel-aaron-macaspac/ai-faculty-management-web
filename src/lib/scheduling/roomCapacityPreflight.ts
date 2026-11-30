// Pre-flight check run before schedule generation: is there enough free room time
// for the requested classes at all? Catches "all rooms are full" before the
// placement loop and AI call run, and reports it as one clear shortage.
//
// The check is necessary, not sufficient: passing it does not guarantee every
// class fits (faculty and section conflicts still apply), so the normal
// per-class diagnostics remain the source of truth after generation.
//
// Keep this file free of imports so it runs under `node --experimental-strip-types`.

export interface PreflightInterval { day: string; start: number; end: number }

export interface PreflightClass {
  facultyId: string;
  facultyName?: string | null;
  subjectId?: string | number | null;
  code: string;
  name?: string | null;
  section?: string | null;
  durationMinutes: number;
  /** Ids of physical rooms this class may use (equipment + capacity already applied). */
  eligibleRoomIds: string[];
  /** Short label for the kind of room needed, e.g. "computer rooms". */
  requirementLabel?: string | null;
}

export interface PreflightRoom { id: string; name: string }

export interface PreflightBooking { roomId: string; day: string; start: number; end: number }

export interface PreflightInput {
  classes: readonly PreflightClass[];
  rooms: readonly PreflightRoom[];
  windowsByFaculty: ReadonlyMap<string, readonly PreflightInterval[]>;
  roomBookings: readonly PreflightBooking[];
}

export interface RoomShortage {
  label: string;
  roomIds: string[];
  roomNames: string[];
  classCount: number;
  neededMinutes: number;
  freeMinutes: number;
  /** The classes counted in this shortage, in request order. */
  classes: PreflightClass[];
}

export interface PreflightResult {
  ok: boolean;
  shortages: RoomShortage[];
  message: string;
}

function mergeIntervals(intervals: ReadonlyArray<{ start: number; end: number }>): Array<{ start: number; end: number }> {
  const sorted = intervals
    .filter((interval) => Number.isFinite(interval.start) && Number.isFinite(interval.end) && interval.start < interval.end)
    .map((interval) => ({ start: interval.start, end: interval.end }))
    .sort((left, right) => left.start - right.start);
  const merged: Array<{ start: number; end: number }> = [];
  for (const interval of sorted) {
    const last = merged[merged.length - 1];
    if (last && interval.start <= last.end) last.end = Math.max(last.end, interval.end);
    else merged.push(interval);
  }
  return merged;
}

/** Subtract busy intervals from free intervals; both must be merged and sorted. */
function subtractIntervals(free: ReadonlyArray<{ start: number; end: number }>, busy: ReadonlyArray<{ start: number; end: number }>) {
  const result: Array<{ start: number; end: number }> = [];
  for (const window of free) {
    let cursor = window.start;
    for (const block of busy) {
      if (block.end <= cursor || block.start >= window.end) continue;
      if (block.start > cursor) result.push({ start: cursor, end: block.start });
      cursor = Math.max(cursor, block.end);
      if (cursor >= window.end) break;
    }
    if (cursor < window.end) result.push({ start: cursor, end: window.end });
  }
  return result;
}

function formatHours(minutes: number): string {
  const hours = minutes / 60;
  return `${Number.isInteger(hours) ? hours : hours.toFixed(1)}h`;
}

function poolLabel(classes: readonly PreflightClass[], isUnion: boolean): string {
  const labels = [...new Set(classes.map((item) => String(item.requirementLabel || "").trim()).filter(Boolean))];
  if (!isUnion && labels.length === 1) return labels[0];
  return "all eligible rooms";
}

/**
 * Free room minutes inside the faculty windows, counting only free stretches
 * long enough for the shortest class in the pool.
 */
function freeMinutesFor(roomIds: readonly string[], classes: readonly PreflightClass[], input: PreflightInput): number {
  const minDuration = Math.min(...classes.map((item) => item.durationMinutes));
  const windowsByDay = new Map<string, Array<{ start: number; end: number }>>();
  for (const facultyId of new Set(classes.map((item) => item.facultyId))) {
    for (const window of input.windowsByFaculty.get(facultyId) || []) {
      const list = windowsByDay.get(window.day) || [];
      list.push(window);
      windowsByDay.set(window.day, list);
    }
  }
  let total = 0;
  for (const [day, dayWindows] of windowsByDay) {
    const windows = mergeIntervals(dayWindows);
    for (const roomId of roomIds) {
      const busy = mergeIntervals(input.roomBookings.filter((booking) => booking.roomId === roomId && booking.day === day));
      for (const segment of subtractIntervals(windows, busy)) {
        const length = segment.end - segment.start;
        if (length >= minDuration) total += length;
      }
    }
  }
  return total;
}

export function checkRoomCapacity(input: PreflightInput): PreflightResult {
  // Classes with no eligible room or no faculty availability have other causes;
  // the per-class diagnostics explain those better than a capacity total.
  const classes = input.classes.filter((item) => (
    item.eligibleRoomIds.length > 0
    && item.durationMinutes > 0
    && (input.windowsByFaculty.get(item.facultyId) || []).length > 0
  ));
  if (classes.length === 0) return { ok: true, shortages: [], message: "" };

  // Candidate pools: every distinct eligible-room set, plus the union of all of them.
  // Demand for a pool is every class that can only use rooms inside that pool.
  const pools = new Map<string, string[]>();
  for (const item of classes) {
    const ids = [...new Set(item.eligibleRoomIds)].sort();
    pools.set(ids.join("|"), ids);
  }
  const unionIds = [...new Set(classes.flatMap((item) => item.eligibleRoomIds))].sort();
  const unionKey = unionIds.join("|");
  pools.set(unionKey, unionIds);

  const roomNameById = new Map(input.rooms.map((room) => [String(room.id), room.name]));
  const shortages: RoomShortage[] = [];
  for (const [key, roomIds] of pools) {
    const roomSet = new Set(roomIds);
    const poolClasses = classes.filter((item) => item.eligibleRoomIds.every((id) => roomSet.has(id)));
    if (poolClasses.length === 0) continue;
    const neededMinutes = poolClasses.reduce((sum, item) => sum + item.durationMinutes, 0);
    const freeMinutes = freeMinutesFor(roomIds, poolClasses, input);
    if (neededMinutes > freeMinutes) {
      shortages.push({
        label: poolLabel(poolClasses, key === unionKey && pools.size > 1),
        roomIds,
        roomNames: roomIds.map((id) => roomNameById.get(id) || `Room ${id}`),
        classCount: poolClasses.length,
        neededMinutes,
        freeMinutes,
        classes: poolClasses,
      });
    }
  }
  // Most specific pool first: it is the most actionable.
  shortages.sort((left, right) => left.roomIds.length - right.roomIds.length);

  if (shortages.length === 0) return { ok: true, shortages: [], message: "" };
  const main = shortages[0];
  const message = `Not enough free room time: ${main.classCount} class${main.classCount === 1 ? "" : "es"} need ${formatHours(main.neededMinutes)} in ${main.label}, but only ${formatHours(main.freeMinutes)} is free during the faculty's available hours. Nothing was generated.`;
  return { ok: false, shortages, message };
}

/** Per-class "needs attention" entries for a failed pre-flight, shaped like summarizeUnplaced() output. */
export function preflightUnplacedItems(result: PreflightResult) {
  const seen = new Set<string>();
  const items: Array<{
    subjectId: string | number | null;
    facultyId: string;
    facultyName: string;
    code: string;
    name: string;
    section: string;
    cause: "rooms_busy";
    message: string;
    howToFix: string[];
    explanationSource: "preflight";
  }> = [];
  for (const shortage of result.shortages) {
    const missing = shortage.neededMinutes - shortage.freeMinutes;
    const roomList = shortage.roomNames.length <= 5 ? shortage.roomNames.join(", ") : `${shortage.roomNames.length} rooms`;
    const howToFix = [
      `Free up about ${formatHours(missing)} in ${roomList} by moving or removing existing bookings.`,
      `Add another room that fits these classes, or widen the faculty's on-campus availability.`,
      `Move some of these classes online so they do not need a physical room.`,
    ];
    for (const item of shortage.classes) {
      const key = `${item.subjectId ?? item.code}::${String(item.section || "").toLowerCase()}::${item.facultyId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const section = String(item.section || "").trim();
      items.push({
        subjectId: item.subjectId ?? null,
        facultyId: item.facultyId,
        facultyName: String(item.facultyName || ""),
        code: item.code,
        name: String(item.name || ""),
        section,
        cause: "rooms_busy",
        message: `${item.code}${section ? ` (${section})` : ""} was not scheduled: ${shortage.label} are full. ${shortage.classCount} classes need ${formatHours(shortage.neededMinutes)}, but only ${formatHours(shortage.freeMinutes)} is free.`,
        howToFix,
        explanationSource: "preflight",
      });
    }
  }
  return items;
}

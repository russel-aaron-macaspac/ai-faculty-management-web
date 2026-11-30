// Rule-based placement engine for the schedule generator (/api/scheduling/ai-generate).
// Pure functions only; keep it free of I/O.

export const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const ONLINE_ROOM_PATTERN = /online|virtual|remote|tbd|tba/i;


export function toMinutes(value) {
  const [hours, minutes] = String(value || "").split(":").map(Number);
  return Number.isFinite(hours) && Number.isFinite(minutes) ? hours * 60 + minutes : Number.NaN;
}

export function toTime(value) {
  return `${Math.floor(value / 60).toString().padStart(2, "0")}:${(value % 60).toString().padStart(2, "0")}`;
}

export function overlaps(start, end, otherStart, otherEnd) {
  return start < otherEnd && end > otherStart;
}

export function hasFacultyTimeConflict(facultyBookings, day, start, end) {
  return facultyBookings.some((booking) => booking.day === day && overlaps(start, end, booking.start, booking.end));
}

export function isOnlineRoom(name) {
  return ONLINE_ROOM_PATTERN.test(String(name || ""));
}

export function normalizeRoomName(value) {
  const name = String(value || "").trim();
  return /^(tba|tbd)(\s*[-: ].*)?$/i.test(name) ? "TBA" : name;
}

export function normalizeEquipmentType(value) {
  return String(value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
}

export function roomSupportsRequirement(room, requirement) {
  const requiredEquipment = normalizeEquipmentType(requirement);
  if (!requiredEquipment) return true;
  return normalizeEquipmentType(room?.equipment_type || room?.equipmentType) === requiredEquipment;
}

export function isPartTimeStatus(value) {
  return /part[\s-]*time/i.test(String(value || ""));
}

export function normalizeSections(subject) {
  const sections = Array.isArray(subject.sections) ? subject.sections : [subject.section];
  return [...new Set(sections.map((value) => String(value || "").trim()).filter(Boolean))];
}

export function scheduleSections(schedule) {
  return String(schedule.section || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
}

// Bookings flagged `foreign` belong to another program; their sections are
// already nulled and they are only described by that program's name (or
// "another program" when the name is unknown).
export function describeBusyRoom(entry) {
  const ownSections = [...new Set(entry.bookings.filter((booking) => !booking.foreign).flatMap((booking) => booking.sections))];
  const foreignPrograms = [...new Set(entry.bookings.filter((booking) => booking.foreign).map((booking) => booking.programName || "another program"))];
  const occupants = [...ownSections, ...foreignPrograms];
  return `${entry.room.name} by ${occupants.join(", ") || "another class"}`;
}

export function orderRequestedClasses(requestedClasses, windowsByFaculty) {
  return [...requestedClasses].sort((left, right) => (
    Number(right.isPartTime) - Number(left.isPartTime)
    || (windowsByFaculty.get(left.facultyId) || []).length - (windowsByFaculty.get(right.facultyId) || []).length
    || Number(Boolean(right.requiredEquipmentType)) - Number(Boolean(left.requiredEquipmentType))
    || right.durationMinutes - left.durationMinutes
  ));
}

export function getEligibleRooms(requested, rooms, requestedClassSize) {
  return rooms
    .filter((room) => !isOnlineRoom(room.name))
    .filter((room) => roomSupportsRequirement(room, requested.requiredEquipmentType))
    .filter((room) => requestedClassSize == null || Number(room.capacity) >= requestedClassSize)
    .sort((left, right) => requested.requiredEquipmentType
      ? Number(right.capacity) - Number(left.capacity)
      : Number(normalizeEquipmentType(left.equipment_type) === "computer") - Number(normalizeEquipmentType(right.equipment_type) === "computer") || Number(left.capacity) - Number(right.capacity));
}

export function findPlacement({ requested, rooms, facultyWindows, facultyBookings, roomBookings, sectionBookings, requestedClassSize, strategy = "earliest", dayLoad }) {
  const roomCandidates = getEligibleRooms(requested, rooms, requestedClassSize);
  const orderedWindows = facultyWindows.map((window, index) => ({ window, index }));
  if (strategy === "balanced") {
    orderedWindows.sort((left, right) => (
      (dayLoad.get(`${requested.facultyId}::${left.window.day}`) || 0)
      - (dayLoad.get(`${requested.facultyId}::${right.window.day}`) || 0)
      || DAYS.indexOf(left.window.day) - DAYS.indexOf(right.window.day)
      || left.window.start - right.window.start
      || left.index - right.index
    ));
  } else if (strategy === "latest") {
    orderedWindows.reverse();
  }
  // Room bookings grouped once per call: "roomId|day" -> bookings.
  const bookingsByRoomDay = new Map();
  for (const booking of roomBookings) {
    const key = `${booking.roomId}|${booking.day}`;
    if (!bookingsByRoomDay.has(key)) bookingsByRoomDay.set(key, []);
    bookingsByRoomDay.get(key).push(booking);
  }
  const duration = requested.durationMinutes;
  const needsComputer = normalizeEquipmentType(requested.requiredEquipmentType) === "computer";
  for (const { window } of orderedWindows) {
    // The strategy still picks the day (window); inside it, the class goes where it fits most
    // tightly so rooms fill up without leaving unusable gaps.
    const starts = new Set();
    for (let start = window.start; start + duration <= window.end; start += 30) starts.add(start);
    // Also try sitting flush against classes already in a candidate room, even off the half-hour grid.
    for (const candidate of roomCandidates) {
      for (const booking of bookingsByRoomDay.get(`${String(candidate.id)}|${window.day}`) || []) {
        for (const start of [booking.end, booking.start - duration]) {
          if (start >= window.start && start + duration <= window.end) starts.add(start);
        }
      }
    }
    const orderedStarts = [...starts].sort((left, right) => (strategy === "latest" ? right - left : left - right));
    let best = null;
    orderedStarts.forEach((start, order) => {
      const end = start + duration;
      if (hasFacultyTimeConflict(facultyBookings.get(requested.facultyId) || [], window.day, start, end)) return;
      if (sectionBookings.some((booking) => booking.day === window.day && booking.sections.includes(requested.section) && overlaps(start, end, booking.start, booking.end))) return;
      roomCandidates.forEach((candidate, roomRank) => {
        const dayBookings = bookingsByRoomDay.get(`${String(candidate.id)}|${window.day}`) || [];
        if (dayBookings.some((booking) => overlaps(start, end, booking.start, booking.end))) return;
        const fit = roomFit(dayBookings, start, end);
        // Keep computer labs for computer classes unless no other room fits here.
        const labTier = !needsComputer && normalizeEquipmentType(candidate.equipment_type) === "computer" ? 1 : 0;
        const score = [labTier, fit.freeLength, -fit.flush, order, roomRank];
        if (!best || compareScores(score, best.score) < 0) best = { score, placement: { room: candidate, day: window.day, start, end } };
      });
    });
    if (best) return best.placement;
  }
  return null;
}

// Rooms are treated as open 7:00 AM - 9:00 PM when judging how tightly a class fits.
export const ROOM_DAY_START = 7 * 60;
export const ROOM_DAY_END = 21 * 60;

// The free stretch of a room that [start, end) would sit in: its length, and how many of its
// two edges the class would touch. A short stretch filled flush leaves no unusable gap behind.
function roomFit(dayBookings, start, end) {
  let freeStart = Math.min(ROOM_DAY_START, start);
  let freeEnd = Math.max(ROOM_DAY_END, end);
  for (const booking of dayBookings) {
    if (booking.end <= start && booking.end > freeStart) freeStart = booking.end;
    if (booking.start >= end && booking.start < freeEnd) freeEnd = booking.start;
  }
  return { freeLength: freeEnd - freeStart, flush: Number(start === freeStart) + Number(end === freeEnd) };
}

function compareScores(left, right) {
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

export function findCandidatePlacements({ requested, rooms, facultyWindows, facultyBookings, roomBookings, sectionBookings, requestedClassSize, maxOptions = 8 }) {
  const roomCandidates = getEligibleRooms(requested, rooms, requestedClassSize);
  const allCandidates = [];
  for (const window of facultyWindows) {
    for (let start = window.start; start + requested.durationMinutes <= window.end; start += 30) {
      const end = start + requested.durationMinutes;
      if (hasFacultyTimeConflict(facultyBookings.get(requested.facultyId) || [], window.day, start, end)) continue;
      if (sectionBookings.some((booking) => booking.day === window.day && booking.sections.includes(requested.section) && overlaps(start, end, booking.start, booking.end))) continue;
      const room = roomCandidates.find((candidate) => !roomBookings.some((booking) => booking.roomId === String(candidate.id) && booking.day === window.day && overlaps(start, end, booking.start, booking.end)));
      if (room) allCandidates.push({ day: window.day, start, end, room });
    }
  }
  if (allCandidates.length <= maxOptions) {
    return allCandidates.map((candidate, index) => ({ id: `o${index + 1}`, ...candidate }));
  }
  const selected = [];
  const selectedKeys = new Set();
  const addCandidate = (candidate) => {
    const key = `${candidate.day}:${candidate.start}:${candidate.room.id}`;
    if (selected.length < maxOptions && !selectedKeys.has(key)) {
      selected.push(candidate);
      selectedKeys.add(key);
    }
  };
  addCandidate(allCandidates[0]);
  addCandidate(allCandidates[allCandidates.length - 1]);
  const candidatesByDay = new Map();
  for (const candidate of allCandidates) {
    if (!candidatesByDay.has(candidate.day)) candidatesByDay.set(candidate.day, []);
    candidatesByDay.get(candidate.day).push(candidate);
  }
  const dayQueues = [...candidatesByDay.values()];
  const dayIndexes = new Map(dayQueues.map((candidates, index) => [index, 0]));
  while (selected.length < maxOptions && dayQueues.some((candidates, index) => dayIndexes.get(index) < candidates.length)) {
    for (let index = 0; index < dayQueues.length && selected.length < maxOptions; index += 1) {
      const candidates = dayQueues[index];
      let candidateIndex = dayIndexes.get(index);
      while (candidateIndex < candidates.length && selectedKeys.has(`${candidates[candidateIndex].day}:${candidates[candidateIndex].start}:${candidates[candidateIndex].room.id}`)) candidateIndex += 1;
      if (candidateIndex < candidates.length) {
        addCandidate(candidates[candidateIndex]);
        dayIndexes.set(index, candidateIndex + 1);
      }
    }
  }
  return selected.map((candidate, index) => ({ id: `o${index + 1}`, ...candidate }));
}

export function buildRequestedClasses({ assignments, facultyById, durationMinutes }) {
  return assignments.flatMap((assignment) => assignment.subjects.flatMap((subject) => normalizeSections(subject).map((section) => {
    const faculty = facultyById.get(String(assignment.facultyId));
    const requiredEquipmentType = subject.requiredEquipmentType || subject.required_equipment_type || null;
    return {
      facultyId: String(assignment.facultyId),
      facultyName: [faculty?.first_name, faculty?.middle_name, faculty?.last_name].filter(Boolean).join(" ") || String(assignment.facultyId),
      isPartTime: isPartTimeStatus(faculty?.status_of_appointment),
      subjectId: subject.subjectId ?? null,
      code: String(subject.code).trim(),
      name: String(subject.name).trim(),
      section,
      classType: subject.classType,
      requiredEquipmentType,
      needsComputerLab: normalizeEquipmentType(requiredEquipmentType) === "computer",
      durationMinutes: Number(subject.durationMinutes) > 0 ? Number(subject.durationMinutes) : durationMinutes,
    };
  })));
}

export function generateDeterministic({ requestedClasses, rooms, windowsByFaculty, existingSchedules, facultyBookingsInit, requestedClassSize, loadType, strategy }) {
  const facultyBookings = new Map([...facultyBookingsInit.entries()].map(([facultyId, bookings]) => [
    facultyId,
    bookings.map((booking) => ({ ...booking })),
  ]));
  const roomBookings = existingSchedules.map((schedule) => ({ roomId: String(schedule.room_id), day: schedule.day, start: toMinutes(schedule.start_time), end: toMinutes(schedule.end_time), sections: scheduleSections(schedule), foreign: Boolean(schedule.foreign), programName: schedule.programName || null }));
  const sectionBookings = existingSchedules.map((schedule) => ({ day: schedule.day, start: toMinutes(schedule.start_time), end: toMinutes(schedule.end_time), sections: scheduleSections(schedule) }));
  const dayLoad = new Map();
  for (const schedule of existingSchedules) {
    const facultyId = String(schedule.faculty_id);
    const key = `${facultyId}::${schedule.day}`;
    dayLoad.set(key, (dayLoad.get(key) || 0) + 1);
  }
  const orderedClasses = orderRequestedClasses(requestedClasses, windowsByFaculty);
  const generated = [];
  const unplaced = [];
  for (const requested of orderedClasses) {
    const facultyWindows = windowsByFaculty.get(requested.facultyId) || [];
    const placement = findPlacement({ requested, rooms, facultyWindows, facultyBookings, roomBookings, sectionBookings, requestedClassSize, strategy, dayLoad });
    if (!placement) {
      unplaced.push(makeUnplacedClass({
        requested,
        facultyWindows,
        rooms,
        facultyBookings,
        roomBookings,
        sectionBookings,
        requestedClassSize,
      }));
      continue;
    }
    const { room, day, start, end } = placement;
    const bookings = facultyBookings.get(requested.facultyId) || [];
    bookings.push({ day, start, end });
    facultyBookings.set(requested.facultyId, bookings);
    roomBookings.push({ roomId: String(room.id), day, start, end, sections: [requested.section] });
    sectionBookings.push({ day, start, end, sections: [requested.section] });
    const dayKey = `${requested.facultyId}::${day}`;
    dayLoad.set(dayKey, (dayLoad.get(dayKey) || 0) + 1);
    const units = Number((requested.durationMinutes / 60).toFixed(2));
    generated.push({
      subjectId: requested.subjectId,
      facultyId: requested.facultyId,
      facultyName: requested.facultyName,
      code: requested.code,
      name: requested.name,
      day,
      startTime: toTime(start),
      endTime: toTime(end),
      section: requested.section,
      roomId: room.id,
      roomName: room.name,
      units,
      lectureContactHours: requested.classType === "lab" ? 0 : units,
      labContactHours: requested.classType === "lab" ? units : 0,
      classSize: requestedClassSize,
      loadType,
    });
  }
  return { generated, unplaced };
}

export function cloneFacultyBookings(facultyBookingsInit) {
  return new Map([...facultyBookingsInit.entries()].map(([facultyId, bookings]) => [
    facultyId,
    bookings.map((booking) => ({ ...booking })),
  ]));
}

export function createBookingState(existingSchedules, facultyBookingsInit) {
  const facultyBookings = cloneFacultyBookings(facultyBookingsInit);
  const roomBookings = existingSchedules.map((schedule) => ({ roomId: String(schedule.room_id), day: schedule.day, start: toMinutes(schedule.start_time), end: toMinutes(schedule.end_time), sections: scheduleSections(schedule), foreign: Boolean(schedule.foreign), programName: schedule.programName || null }));
  const sectionBookings = existingSchedules.map((schedule) => ({ day: schedule.day, start: toMinutes(schedule.start_time), end: toMinutes(schedule.end_time), sections: scheduleSections(schedule) }));
  const dayLoad = new Map();
  for (const schedule of existingSchedules) {
    const key = `${String(schedule.faculty_id)}::${schedule.day}`;
    dayLoad.set(key, (dayLoad.get(key) || 0) + 1);
  }
  return { facultyBookings, roomBookings, sectionBookings, dayLoad };
}

export function bookPlacement({ requested, placement, facultyBookings, roomBookings, sectionBookings, dayLoad }) {
  const { room, day, start, end } = placement;
  const bookings = facultyBookings.get(requested.facultyId) || [];
  bookings.push({ day, start, end });
  facultyBookings.set(requested.facultyId, bookings);
  roomBookings.push({ roomId: String(room.id), day, start, end, sections: [requested.section] });
  sectionBookings.push({ day, start, end, sections: [requested.section] });
  const dayKey = `${requested.facultyId}::${day}`;
  dayLoad.set(dayKey, (dayLoad.get(dayKey) || 0) + 1);
}

export function makeGeneratedRow(requested, placement, requestedClassSize, loadType, placementSource) {
  const { room, day, start, end } = placement;
  const units = Number((requested.durationMinutes / 60).toFixed(2));
  return {
    subjectId: requested.subjectId,
    facultyId: requested.facultyId,
    facultyName: requested.facultyName,
    code: requested.code,
    name: requested.name,
    day,
    startTime: toTime(start),
    endTime: toTime(end),
    section: requested.section,
    roomId: room.id,
    roomName: room.name,
    units,
    lectureContactHours: requested.classType === "lab" ? 0 : units,
    labContactHours: requested.classType === "lab" ? units : 0,
    classSize: requestedClassSize,
    loadType,
    ...(placementSource ? { placementSource } : {}),
  };
}

export function formatSlot(day, start, end) {
  return `${String(day).slice(0, 3)} ${toTime(start)}-${toTime(end)}`;
}

export function diagnoseUnplaced({ requested, rooms, facultyWindows, facultyBookings, roomBookings, sectionBookings, requestedClassSize }) {
  const physicalRooms = rooms.filter((room) => !isOnlineRoom(room.name));
  const eligibleRooms = getEligibleRooms(requested, rooms, requestedClassSize);
  const roomCapacities = physicalRooms.map((room) => Number(room.capacity)).filter(Number.isFinite);
  const availabilityByDay = {};
  let totalAvailableMinutes = 0;
  const windowsTooShort = [];
  for (const window of facultyWindows) {
    const duration = window.end - window.start;
    const display = `${toTime(window.start)}-${toTime(window.end)}`;
    if (!availabilityByDay[window.day]) availabilityByDay[window.day] = [];
    availabilityByDay[window.day].push(display);
    totalAvailableMinutes += duration;
    if (duration < requested.durationMinutes) windowsTooShort.push(`${String(window.day).slice(0, 3)} ${display}`);
  }
  const blockedCounts = { facultyConflict: 0, sectionConflict: 0, allEligibleRoomsBusy: 0 };
  const blockedExamples = [];
  const nearMisses = [];
  const seenSlots = new Set();
  const inspectSlot = (day, start, end, insideAvailability) => {
    const key = `${day}:${start}`;
    if (seenSlots.has(key)) return;
    seenSlots.add(key);
    const facultyConflictBookings = (facultyBookings.get(requested.facultyId) || []).filter((booking) => booking.day === day && overlaps(start, end, booking.start, booking.end));
    const sectionConflictBookings = sectionBookings.filter((booking) => booking.day === day && booking.sections.includes(requested.section) && overlaps(start, end, booking.start, booking.end));
    const busyRooms = eligibleRooms.map((room) => ({
      room,
      bookings: roomBookings.filter((booking) => booking.roomId === String(room.id) && booking.day === day && overlaps(start, end, booking.start, booking.end)),
    })).filter((entry) => entry.bookings.length > 0);
    const allRoomsBusy = eligibleRooms.length > 0 && busyRooms.length === eligibleRooms.length;
    const reasons = [
      facultyConflictBookings.length > 0 ? "facultyConflict" : null,
      sectionConflictBookings.length > 0 ? "sectionConflict" : null,
      allRoomsBusy ? "allEligibleRoomsBusy" : null,
    ].filter(Boolean);
    if (insideAvailability && reasons.length > 0) {
      const primaryReason = reasons[0];
      blockedCounts[primaryReason] += 1;
      if (blockedExamples.length < 3) {
        blockedExamples.push({
          slot: formatSlot(day, start, end),
          blocker: primaryReason,
          details: primaryReason === "allEligibleRoomsBusy"
            ? busyRooms.map((entry) => describeBusyRoom(entry))
            : primaryReason === "sectionConflict"
              ? sectionConflictBookings.flatMap((booking) => booking.sections)
              : facultyConflictBookings.map((booking) => `${toTime(booking.start)}-${toTime(booking.end)}`),
        });
      }
      if (reasons.length === 1 && nearMisses.length < 3) {
        const detail = primaryReason === "allEligibleRoomsBusy"
          ? `all ${eligibleRooms.length} eligible rooms are occupied: ${busyRooms.map((entry) => describeBusyRoom(entry)).join(", ")}`
          : primaryReason === "sectionConflict"
            ? `section ${requested.section} is occupied by ${sectionConflictBookings.flatMap((booking) => booking.sections).join(", ")}`
            : `the faculty has a conflicting booking at ${facultyConflictBookings.map((booking) => `${toTime(booking.start)}-${toTime(booking.end)}`).join(", ")}`;
        nearMisses.push({
          slot: formatSlot(day, start, end),
          reason: primaryReason,
          detail,
          fix: primaryReason === "allEligibleRoomsBusy"
            ? `Free an eligible room during ${formatSlot(day, start, end)}: ${busyRooms.map((entry) => entry.room.name).join(", ")}.`
            : primaryReason === "sectionConflict"
              ? `Move the section conflict for ${requested.section} during ${formatSlot(day, start, end)}.`
              : `Move the faculty conflict during ${formatSlot(day, start, end)}.`,
        });
      }
    }
    return { facultyConflictBookings, sectionConflictBookings, busyRooms, allRoomsBusy, reasons };
  };
  for (const window of facultyWindows) {
    for (let start = window.start; start + requested.durationMinutes <= window.end; start += 30) {
      inspectSlot(window.day, start, start + requested.durationMinutes, true);
    }
  }
  const dayStart = toMinutes(process.env.AI_DAY_START || "07:00");
  const dayEnd = toMinutes(process.env.AI_DAY_END || "20:00");
  const availabilityGaps = [];
  for (const day of DAYS) {
    for (let start = dayStart; start + requested.durationMinutes <= dayEnd; start += 30) {
      if (availabilityGaps.length >= 3) break;
      const end = start + requested.durationMinutes;
      const inAvailability = facultyWindows.some((window) => window.day === day && start >= window.start && end <= window.end);
      if (inAvailability) continue;
      const result = inspectSlot(day, start, end, false);
      if (result.reasons.length === 0 && result.busyRooms.length === 0 && eligibleRooms.length > 0) {
        const room = eligibleRooms.find((candidate) => !roomBookings.some((booking) => booking.roomId === String(candidate.id) && booking.day === day && overlaps(start, end, booking.start, booking.end)));
        if (room) {
          availabilityGaps.push({
            slot: formatSlot(day, start, end),
            room: room.name,
            suggestion: `Add ${day} ${toTime(start)}-${toTime(end)} to the faculty's availability.`,
          });
        }
      }
    }
  }
  const eligibleRoomNames = eligibleRooms.map((room) => room.name);
  return {
    classInfo: {
      durationMinutes: requested.durationMinutes,
      requiredEquipmentType: requested.requiredEquipmentType || null,
      requestedClassSize: requestedClassSize ?? null,
    },
    availability: {
      byDay: availabilityByDay,
      totalAvailableMinutes,
      windowsTooShort,
    },
    rooms: {
      physicalCount: physicalRooms.length,
      eligibleCount: eligibleRooms.length,
      eligible: eligibleRoomNames,
      tooSmallCount: requestedClassSize == null ? 0 : physicalRooms.filter((room) => Number(room.capacity) < requestedClassSize).length,
      lackingEquipmentCount: physicalRooms.filter((room) => !roomSupportsRequirement(room, requested.requiredEquipmentType)).length,
      largestCapacity: roomCapacities.length > 0 ? Math.max(...roomCapacities) : 0,
      capacityRequired: requestedClassSize ?? null,
    },
    blockedSlots: {
      counts: blockedCounts,
      examples: blockedExamples,
    },
    nearMisses,
    availabilityGaps,
  };
}

export function explainUnplaced({ requested, diagnostics }) {
  const fixes = [];
  let explanation;
  if (diagnostics.rooms.eligibleCount === 0) {
    const capacityText = diagnostics.classInfo.requestedClassSize == null
      ? `${diagnostics.rooms.largestCapacity} largest available seats`
      : `${diagnostics.classInfo.requestedClassSize} seats required; largest available room has ${diagnostics.rooms.largestCapacity} seats`;
    explanation = `No eligible physical room meets the class requirements: ${capacityText}. ${diagnostics.rooms.lackingEquipmentCount} physical room(s) lack the required equipment.`;
    if (diagnostics.classInfo.requestedClassSize != null) fixes.push(`Use a room with at least ${diagnostics.classInfo.requestedClassSize} seats and the required equipment.`);
  } else if (diagnostics.availability.totalAvailableMinutes === 0) {
    explanation = `The faculty has no saved availability for this ${requested.durationMinutes}-minute class.`;
  } else {
    const counts = diagnostics.blockedSlots.counts;
    const mainCause = Object.entries(counts).sort((left, right) => right[1] - left[1])[0];
    explanation = `All available faculty windows are blocked for this ${requested.durationMinutes}-minute class: ${counts.facultyConflict} faculty conflict(s), ${counts.sectionConflict} section conflict(s), and ${counts.allEligibleRoomsBusy} slot(s) with all eligible rooms busy.`;
    if (mainCause && mainCause[1] === 0 && diagnostics.availability.windowsTooShort.length > 0) {
      explanation += ` Some windows are shorter than ${requested.durationMinutes} minutes.`;
    }
  }
  for (const nearMiss of diagnostics.nearMisses) {
    if (fixes.length >= 2) break;
    fixes.push(nearMiss.fix);
  }
  for (const gap of diagnostics.availabilityGaps) {
    if (fixes.length >= 3) break;
    fixes.push(gap.suggestion);
  }
  if (fixes.length === 0 && diagnostics.availability.windowsTooShort.length > 0) {
    fixes.push(`Add a faculty availability window at least ${requested.durationMinutes} minutes long.`);
  }
  if (fixes.length === 0) fixes.push("Adjust the faculty availability, section schedule, or eligible room assignments.");
  return { explanation, howToFix: fixes.slice(0, 3) };
}

export function makeUnplacedClass({ requested, facultyWindows, rooms, facultyBookings, roomBookings, sectionBookings, requestedClassSize }) {
  const eligibleRooms = getEligibleRooms(requested, rooms, requestedClassSize);
  const diagnostics = diagnoseUnplaced({ requested, rooms, facultyWindows, facultyBookings, roomBookings, sectionBookings, requestedClassSize });
  const { explanation, howToFix } = explainUnplaced({ requested, diagnostics });
  return {
    subjectId: requested.subjectId,
    facultyId: requested.facultyId,
    facultyName: requested.facultyName,
    code: requested.code,
    name: requested.name,
    section: requested.section,
    durationMinutes: requested.durationMinutes,
    availabilityWindowCount: facultyWindows.length,
    roomTooSmall: eligibleRooms.length === 0,
    roomConflictCount: 0,
    sectionConflictCount: 0,
    validationReason: explanation,
    reason: explanation,
    requiredEquipmentType: requested.requiredEquipmentType,
    explanation,
    howToFix,
    diagnostics,
    suggestion: howToFix.join(" "),
    explanationSource: "rule-based",
  };
}

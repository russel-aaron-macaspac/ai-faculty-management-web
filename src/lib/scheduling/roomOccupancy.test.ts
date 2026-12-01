import assert from "node:assert/strict";
import test from "node:test";
import {
  authorizeOccupancyActor,
  filterOccupancyBookings,
  parseOccupancyFilters,
  toOccupancyRooms,
  toProgramNames,
  toRoomOccupancy,
  type RawOccupancyRow,
} from "./roomOccupancy.ts";

const BOOKING_KEYS = ["capacity", "day", "endTime", "equipmentType", "facultyName", "mine", "programName", "roomId", "roomName", "section", "startTime", "subjectCode", "subjectName"];
const FORBIDDEN_KEYS = ["subject", "subjectId", "subject_id", "faculty", "faculty_id", "department", "department_id", "departmentId", "remarks", "created_by", "createdBy", "status", "id"];

const CHAIR_A = { role: "program_chair", departmentId: 1 };
const CHAIR_B = { role: "program_chair", departmentId: 2 };

const LAB = { id: 12, name: "CL-301", capacity: 40, equipment_type: "computer" };

// Rows deliberately carry every sensitive column a schedule row could have.
function row(overrides: Record<string, unknown> = {}): RawOccupancyRow {
  return {
    id: 99,
    room_id: 12,
    day: "Monday",
    start_time: "08:00:00",
    end_time: "09:30:00",
    status: "pending_dean",
    section: "BSIT 1A",
    subject_id: 41,
    subject: { code: "IT 101", name: "Intro to Computing", department_id: 1 },
    faculty_id: 17,
    faculty: { first_name: "Juan", last_name: "Cruz", email: "juan@example.edu", department_id: 1 },
    remarks: "secret remark",
    created_by: 5,
    room: LAB,
    ...overrides,
  } as RawOccupancyRow;
}

test("only allow-listed fields come out of the occupancy mapper", () => {
  const [booking] = toRoomOccupancy([row()], CHAIR_A);
  assert.deepEqual(Object.keys(booking).sort(), BOOKING_KEYS);
  assert.deepEqual(booking, {
    roomId: "12", roomName: "CL-301", equipmentType: "computer", capacity: 40,
    day: "Monday", startTime: "08:00", endTime: "09:30", mine: true, programName: null,
    subjectCode: "IT 101", subjectName: "Intro to Computing", section: "BSIT 1A", facultyName: "Juan Cruz",
  });
});

test("room list mapper emits only allow-listed fields", () => {
  const rooms = toOccupancyRooms([{ ...LAB, secret: "x" } as never]);
  assert.deepEqual(Object.keys(rooms[0]).sort(), ["capacity", "equipmentType", "roomId", "roomName"]);
});

test("a chair from another department sees the subject, section, and faculty name but no email, remarks, or ids", () => {
  const bookings = toRoomOccupancy([row(), row({ start_time: "10:00", end_time: "11:00" })], CHAIR_B);
  assert.equal(bookings.length, 2);
  const serialized = JSON.stringify(bookings);
  for (const booking of bookings) {
    assert.equal(booking.mine, false);
    for (const key of FORBIDDEN_KEYS) assert.equal(key in booking, false, `leaked ${key}`);
  }
  assert.deepEqual(bookings.map((booking) => [booking.subjectCode, booking.subjectName, booking.section]), [
    ["IT 101", "Intro to Computing", "BSIT 1A"],
    ["IT 101", "Intro to Computing", "BSIT 1A"],
  ]);
  assert.deepEqual(bookings.map((booking) => booking.facultyName), ["Juan Cruz", "Juan Cruz"]);
  for (const value of ["juan@example.edu", "secret remark"]) {
    assert.equal(serialized.includes(value), false, `leaked value ${value}`);
  }
});

test("faculty name includes a middle initial and is null when unknown", () => {
  const bookings = toRoomOccupancy([
    row({ faculty: { first_name: " Maria ", middle_name: "santos", last_name: "Reyes", department_id: 1 } }),
    row({ start_time: "10:00", faculty: { first_name: "", last_name: null, department_id: 1 } }),
    row({ start_time: "12:00", faculty: null }),
  ], CHAIR_A);
  assert.deepEqual(bookings.map((booking) => booking.facultyName), ["Maria S. Reyes", null, null]);
});

test("rejected schedules are excluded; every other status counts as booked", () => {
  const statuses = ["pending_program_chair", "pending_dean", "pending_ovpaa", "pending_registrar", "approved", "rejected"];
  const bookings = toRoomOccupancy(statuses.map((status) => row({ status })), CHAIR_A);
  assert.equal(bookings.length, 5);
});

test("online, virtual, remote, TBA/TBD, and room-less rows are excluded", () => {
  const names = ["Online - 1700000000-abc123", "Virtual Room", "Remote", "TBA", "TBD - 2", "tba"];
  const rows = [
    ...names.map((name, index) => row({ room_id: 100 + index, room: { id: 100 + index, name, capacity: 1 } })),
    row({ room: null }),
    row({ room: { id: 7, name: "", capacity: 30 } }),
  ];
  assert.deepEqual(toRoomOccupancy(rows, CHAIR_A), []);
  assert.deepEqual(toOccupancyRooms(names.map((name, index) => ({ id: index, name }))), []);
});

test("mine flag: same department true, other department false", () => {
  const bookings = toRoomOccupancy([
    row({ faculty: { department_id: 1 } }),
    row({ start_time: "10:00", faculty: { department_id: "1" } }),
    row({ start_time: "12:00", faculty: { department_id: 2 } }),
  ], CHAIR_A);
  assert.deepEqual(bookings.map((booking) => booking.mine), [true, true, false]);
});

test("a booking whose faculty has a null department is never mine", () => {
  const rows = [
    row({ faculty: { department_id: null } }),
    row({ start_time: "10:00", faculty: null }),
    row({ start_time: "12:00", faculty: {} }),
  ];
  for (const actor of [CHAIR_A, { role: "dean", departmentId: null }, { role: "admin", departmentId: null }]) {
    assert.deepEqual(toRoomOccupancy(rows, actor).map((booking) => booking.mine), [false, false, false]);
  }
});

test("an actor without a department never sees mine:true", () => {
  const bookings = toRoomOccupancy([row({ faculty: { department_id: 1 } })], { role: "admin", departmentId: null });
  assert.equal(bookings[0].mine, false);
});

test("unauthenticated callers are rejected with the session error status", () => {
  assert.deepEqual(authorizeOccupancyActor({ error: "Authentication required", status: 401 }), { ok: false, error: "Authentication required", status: 401 });
  assert.equal(authorizeOccupancyActor(null).ok, false);
  assert.equal(authorizeOccupancyActor(undefined).ok, false);
  const statusless = authorizeOccupancyActor({ error: "no session" });
  assert.equal(statusless.ok, false);
  assert.equal(!statusless.ok && statusless.status, 401);
});

test("faculty and other non-allow-listed roles are rejected with 403", () => {
  for (const role of ["faculty", "registrar", "ovpaa", "hro", "", "PROGRAM_CHAIR"]) {
    const result = authorizeOccupancyActor({ role, departmentId: 1 });
    assert.equal(result.ok, false, role);
    assert.equal(!result.ok && result.status, 403, role);
  }
  assert.equal(authorizeOccupancyActor({ departmentId: 1 }).ok, false);
});

test("program chair, dean, and admin are allowed", () => {
  for (const role of ["program_chair", "dean", "admin"]) {
    const result = authorizeOccupancyActor({ role, departmentId: 3 });
    assert.equal(result.ok, true, role);
    assert.deepEqual(result.ok && result.actor, { role, departmentId: 3 });
  }
});

test("query filters validate input and filter by room and day", () => {
  const params = (values: Record<string, string>) => new URLSearchParams(values);
  assert.equal(parseOccupancyFilters(params({ day: "Funday" })).ok, false);
  assert.equal(parseOccupancyFilters(params({ roomId: "1,2;drop" })).ok, false);
  const parsed = parseOccupancyFilters(params({ roomId: "12", day: "Tuesday" }));
  assert.ok(parsed.ok);
  const bookings = toRoomOccupancy([
    row(),
    row({ day: "Tuesday" }),
    row({ day: "Tuesday", room_id: 13, room: { id: 13, name: "Room 204", capacity: 30 } }),
  ], CHAIR_A);
  const filtered = filterOccupancyBookings(bookings, parsed.filters);
  assert.deepEqual(filtered.map((booking) => [booking.roomId, booking.day]), [["12", "Tuesday"]]);
  const empty = parseOccupancyFilters(params({}));
  assert.ok(empty.ok);
  assert.equal(filterOccupancyBookings(bookings, empty.filters).length, 3);
});

test("bookings carry the owning program's name for every department", () => {
  const names = toProgramNames([
    { department_id: 1, name: " BS Information Technology " },
    { department_id: 2, name: "BS Computer Science" },
    { department_id: 3, name: "" },
    { department_id: null, name: "Orphan" },
  ]);
  const bookings = toRoomOccupancy([
    row({ faculty: { department_id: 1 } }),
    row({ start_time: "10:00", faculty: { department_id: 2 } }),
    row({ start_time: "12:00", faculty: { department_id: 3 } }),
    row({ start_time: "14:00", faculty: null }),
  ], CHAIR_A, names);
  assert.deepEqual(bookings.map((booking) => [booking.mine, booking.programName]), [
    [true, "BS Information Technology"],
    [false, "BS Computer Science"],
    [false, null],
    [false, null],
  ]);
});

import assert from "node:assert/strict";
import test from "node:test";
import { describeRoomConflict, loadProgramNamesForConflicts, redactConflictsForActor, type ScheduleConflict } from "./conflictRedaction.ts";

const CHAIR_A = { role: "program_chair", departmentId: 1 };
const CHAIR_B = { role: "program_chair", departmentId: 2 };
const ADMIN = { role: "admin", departmentId: null };

// Shape matches the rows detectScheduleConflicts returns.
function roomDetail(overrides: Record<string, unknown> = {}) {
  return {
    id: 99,
    faculty_id: 17,
    faculty_id_uuid: "1b9d6bcd-bbfd-4b2d-9b5d-ab8dfbbd4bed",
    subject_id: 41,
    room_id: 12,
    section: "BSIT 1A",
    day: "Monday",
    start_time: "10:00:00",
    end_time: "11:30:00",
    status: "approved",
    subject: { code: "IT 101", name: "Intro to Computing" },
    room: { name: "CL-301" },
    faculty: { first_name: "Juan", middle_name: null, last_name: "Cruz", department_id: 1 },
    ...overrides,
  };
}

function conflicts(detail: Record<string, unknown>): ScheduleConflict[] {
  return [
    { conflict_type: "faculty", details: [roomDetail({ faculty: { first_name: "Own", last_name: "Faculty", department_id: 2 } })] },
    { conflict_type: "room", details: [detail] },
    { conflict_type: "availability", details: [{ day: "Monday", start_time: "07:00", end_time: "09:00" }] },
  ];
}

const plainTime = (start: unknown, end: unknown) => `${String(start).slice(0, 5)}-${String(end).slice(0, 5)}`;

test("another program's room conflict is reduced to room, day, and time only", () => {
  const redacted = redactConflictsForActor(CHAIR_B, conflicts(roomDetail()));
  const room = redacted.find((conflict) => conflict.conflict_type === "room");
  assert.deepEqual(room?.details, [{ foreign: true, day: "Monday", start_time: "10:00", end_time: "11:30", room: { name: "CL-301" } }]);
  const serialized = JSON.stringify(room);
  for (const value of ["IT 101", "Intro to Computing", "BSIT 1A", "Juan", "Cruz", "faculty", "subject", "section", "department"]) {
    assert.equal(serialized.includes(value), false, `leaked ${value}`);
  }
});

test("foreign room conflict message says only that another program booked the room", () => {
  const [detail] = redactConflictsForActor(CHAIR_B, conflicts(roomDetail()))[1].details ?? [];
  assert.equal(
    describeRoomConflict(detail, { roomName: "fallback", day: "Friday" }, plainTime),
    "Room CL-301 is booked by another program on Monday 10:00-11:30",
  );
});

test("a room conflict whose faculty has a null or missing department is redacted as foreign", () => {
  for (const faculty of [{ first_name: "Juan", department_id: null }, null, { first_name: "Juan" }]) {
    const [detail] = redactConflictsForActor(CHAIR_A, conflicts(roomDetail({ faculty })))[1].details ?? [];
    assert.equal(detail.foreign, true);
    assert.equal("faculty" in detail, false);
    assert.equal("subject" in detail, false);
    assert.equal("section" in detail, false);
  }
});

test("the chair's own-program room conflict keeps full details (minus department) and the full message", () => {
  const [detail] = redactConflictsForActor(CHAIR_A, conflicts(roomDetail()))[1].details ?? [];
  assert.equal(detail.foreign, undefined);
  assert.deepEqual(detail.subject, { code: "IT 101", name: "Intro to Computing" });
  assert.equal(detail.section, "BSIT 1A");
  assert.deepEqual(detail.faculty, { first_name: "Juan", middle_name: null, last_name: "Cruz" });
  assert.equal(
    describeRoomConflict(detail, { roomName: "fallback", day: "Friday" }, plainTime),
    "Room conflict: CL-301 is occupied by IT 101 - Intro to Computing (BSIT 1A), assigned to Juan Cruz on Monday at 10:00-11:30. Choose another room or time.",
  );
});

test("mixed room conflicts: only the foreign detail is redacted", () => {
  const input: ScheduleConflict[] = [{ conflict_type: "room", details: [roomDetail(), roomDetail({ faculty: { first_name: "Ana", last_name: "Reyes", department_id: 2 } })] }];
  const [first, second] = redactConflictsForActor(CHAIR_B, input)[0].details ?? [];
  assert.equal(first.foreign, true);
  assert.equal(second.section, "BSIT 1A");
  assert.match(describeRoomConflict(second, { roomName: "x", day: "Monday" }, plainTime), /assigned to Ana Reyes/);
});

test("faculty and availability conflicts are unchanged for a chair", () => {
  const input = conflicts(roomDetail());
  const redacted = redactConflictsForActor(CHAIR_B, input);
  assert.deepEqual(redacted[0], input[0]);
  assert.deepEqual(redacted[2], input[2]);
});

test("admins receive conflicts unchanged", () => {
  const input = conflicts(roomDetail());
  assert.deepEqual(redactConflictsForActor(ADMIN, input), input);
});

test("empty or missing conflict lists are handled", () => {
  assert.deepEqual(redactConflictsForActor(CHAIR_A, undefined), []);
  assert.deepEqual(redactConflictsForActor(CHAIR_A, [{ conflict_type: "room" }]), [{ conflict_type: "room", details: [] }]);
});

const PROGRAMS = new Map([["1", "BS Information Technology"], ["2", "BS Computer Science"]]);

test("foreign room conflict names the owning program when it is known", () => {
  const [detail] = redactConflictsForActor(CHAIR_B, conflicts(roomDetail()), PROGRAMS)[1].details ?? [];
  assert.deepEqual(detail, { foreign: true, day: "Monday", start_time: "10:00", end_time: "11:30", room: { name: "CL-301" }, program: { name: "BS Information Technology" } });
  assert.equal(
    describeRoomConflict(detail, { roomName: "fallback", day: "Friday" }, plainTime),
    "Room CL-301 is booked by BS Information Technology on Monday 10:00-11:30",
  );
  for (const value of ["IT 101", "BSIT 1A", "Juan", "Cruz"]) assert.equal(JSON.stringify(detail).includes(value), false, `leaked ${value}`);
});

test("foreign room conflict with an unknown department falls back to 'another program'", () => {
  const [detail] = redactConflictsForActor(CHAIR_A, conflicts(roomDetail({ faculty: { department_id: 9 } })), PROGRAMS)[1].details ?? [];
  assert.equal("program" in detail, false);
  assert.match(describeRoomConflict(detail, { roomName: "x", day: "Monday" }, plainTime), /booked by another program/);
});

test("program names are loaded only for a chair with a room conflict, and failures fall back to empty", async () => {
  let calls = 0;
  const client = (result: { data: unknown; error: unknown }) => ({
    from: () => ({ select: () => { calls += 1; return Promise.resolve(result) as never; } }),
  });
  const ok = client({ data: [{ department_id: 2, name: " BS Computer Science " }, { department_id: 3, name: "" }], error: null });
  assert.deepEqual([...await loadProgramNamesForConflicts(ok, CHAIR_A, conflicts(roomDetail()))], [["2", "BS Computer Science"]]);
  assert.equal((await loadProgramNamesForConflicts(ok, ADMIN, conflicts(roomDetail()))).size, 0);
  assert.equal((await loadProgramNamesForConflicts(ok, CHAIR_A, [{ conflict_type: "faculty" }])).size, 0);
  assert.equal(calls, 1);
  const original = console.error;
  console.error = () => {};
  try {
    assert.equal((await loadProgramNamesForConflicts(client({ data: null, error: new Error("boom") }), CHAIR_A, conflicts(roomDetail()))).size, 0);
  } finally {
    console.error = original;
  }
});

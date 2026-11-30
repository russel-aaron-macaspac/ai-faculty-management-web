import assert from "node:assert/strict";
import test from "node:test";
import { checkRoomCapacity, preflightUnplacedItems, type PreflightClass, type PreflightInput } from "./roomCapacityPreflight.ts";

const LAB = "lab1";
const ROOM_A = "roomA";
const MON_8_TO_12 = [{ day: "Monday", start: 8 * 60, end: 12 * 60 }];

function cls(overrides: Partial<PreflightClass> = {}): PreflightClass {
  return {
    facultyId: "17",
    facultyName: "Juan Cruz",
    subjectId: "41",
    code: "MA 101",
    name: "College Algebra",
    section: "BSMA 1A",
    durationMinutes: 90,
    eligibleRoomIds: [LAB, ROOM_A],
    requirementLabel: "available rooms",
    ...overrides,
  };
}

function input(overrides: Partial<PreflightInput> = {}): PreflightInput {
  return {
    classes: [cls()],
    rooms: [{ id: LAB, name: "Lab 1" }, { id: ROOM_A, name: "Room A" }],
    windowsByFaculty: new Map([["17", MON_8_TO_12]]),
    roomBookings: [],
    ...overrides,
  };
}

test("passes when free room time covers demand", () => {
  const result = checkRoomCapacity(input({ classes: [cls({ section: "A" }), cls({ section: "B" })] }));
  assert.equal(result.ok, true);
  assert.deepEqual(result.shortages, []);
});

test("fails when every room is fully booked during faculty availability", () => {
  const result = checkRoomCapacity(input({
    roomBookings: [
      { roomId: LAB, day: "Monday", start: 8 * 60, end: 12 * 60 },
      { roomId: ROOM_A, day: "Monday", start: 7 * 60, end: 13 * 60 },
    ],
  }));
  assert.equal(result.ok, false);
  assert.equal(result.shortages[0].freeMinutes, 0);
  assert.equal(result.shortages[0].neededMinutes, 90);
  assert.match(result.message, /Not enough free room time/);
});

test("ignores free gaps shorter than the shortest class", () => {
  // Two 60-minute gaps in one room: 120 free minutes total, but neither fits a 90-minute class.
  const result = checkRoomCapacity(input({
    classes: [cls({ eligibleRoomIds: [ROOM_A] })],
    roomBookings: [{ roomId: ROOM_A, day: "Monday", start: 9 * 60, end: 11 * 60 }],
  }));
  assert.equal(result.ok, false);
  assert.equal(result.shortages[0].freeMinutes, 0);
});

test("detects a lab-only shortage even when regular rooms are free", () => {
  const labClass = (section: string) => cls({ code: "IT 101", section, eligibleRoomIds: [LAB], requirementLabel: "computer rooms" });
  // 4h window, three 90-minute lab classes = 4.5h needed in the single lab.
  const result = checkRoomCapacity(input({ classes: [labClass("A"), labClass("B"), labClass("C"), cls()] }));
  assert.equal(result.ok, false);
  assert.equal(result.shortages[0].label, "computer rooms");
  assert.deepEqual(result.shortages[0].roomIds, [LAB]);
  assert.equal(result.shortages[0].classCount, 3);
  assert.match(result.message, /computer rooms/);
});

test("only counts free time inside the faculty's windows", () => {
  const result = checkRoomCapacity(input({
    classes: [cls({ eligibleRoomIds: [ROOM_A] })],
    windowsByFaculty: new Map([["17", [{ day: "Monday", start: 8 * 60, end: 9 * 60 }]]]),
  }));
  assert.equal(result.ok, false);
});

test("skips classes with no eligible room or no availability", () => {
  const result = checkRoomCapacity(input({
    classes: [cls({ eligibleRoomIds: [] }), cls({ facultyId: "99" })],
  }));
  assert.equal(result.ok, true);
});

test("preflightUnplacedItems yields one rooms_busy item per class", () => {
  const result = checkRoomCapacity(input({
    classes: [cls({ section: "A", eligibleRoomIds: [ROOM_A] }), cls({ section: "B", eligibleRoomIds: [ROOM_A] }), cls({ section: "C", eligibleRoomIds: [ROOM_A] })],
  }));
  assert.equal(result.ok, false);
  const items = preflightUnplacedItems(result);
  assert.equal(items.length, 3);
  assert.ok(items.every((item) => item.cause === "rooms_busy" && item.facultyId === "17" && item.howToFix.length > 0));
  assert.deepEqual(items.map((item) => item.section), ["A", "B", "C"]);
});

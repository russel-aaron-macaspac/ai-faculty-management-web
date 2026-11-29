import assert from "node:assert/strict";
import test from "node:test";
import {
  buildUnplacedErrorMessage,
  classifyUnplaced,
  dedupeUnplaced,
  parseNeedsAttentionItems,
  summarizeUnplaced,
  type UnplacedItem,
} from "./unplacedSummary.ts";

function item(overrides: Partial<UnplacedItem> & { counts?: { facultyConflict?: number; sectionConflict?: number; allEligibleRoomsBusy?: number } } = {}): UnplacedItem {
  const { counts, ...rest } = overrides;
  return {
    subjectId: "41",
    facultyId: "17",
    facultyName: "Juan Cruz",
    code: "MA 101",
    name: "College Algebra",
    section: "BSMA 1A",
    durationMinutes: 90,
    howToFix: ["Fix one"],
    explanationSource: "rule-based",
    diagnostics: {
      classInfo: { durationMinutes: 90, requiredEquipmentType: null, requestedClassSize: null },
      availability: { totalAvailableMinutes: 600, windowsTooShort: [] },
      rooms: { eligibleCount: 4, largestCapacity: 50 },
      blockedSlots: { counts: { facultyConflict: 0, sectionConflict: 0, allEligibleRoomsBusy: 0, ...counts } },
      nearMisses: [],
      availabilityGaps: [],
    },
    ...rest,
  };
}

test("classifies the dominant blocked-slot cause", () => {
  assert.equal(classifyUnplaced(item({ counts: { sectionConflict: 9, facultyConflict: 2, allEligibleRoomsBusy: 1 } })).cause, "section_full");
  assert.equal(classifyUnplaced(item({ counts: { sectionConflict: 1, facultyConflict: 7, allEligibleRoomsBusy: 3 } })).cause, "faculty_conflict");
  assert.equal(classifyUnplaced(item({ counts: { sectionConflict: 1, facultyConflict: 2, allEligibleRoomsBusy: 8 } })).cause, "rooms_busy");
});

test("ties resolve section > faculty > rooms so rooms are only named when they dominate", () => {
  assert.equal(classifyUnplaced(item({ counts: { sectionConflict: 4, facultyConflict: 4, allEligibleRoomsBusy: 4 } })).cause, "section_full");
  assert.equal(classifyUnplaced(item({ counts: { sectionConflict: 0, facultyConflict: 4, allEligibleRoomsBusy: 4 } })).cause, "faculty_conflict");
});

test("message names subject, section and faculty, and mentions rooms only for room causes", () => {
  const section = classifyUnplaced(item({ counts: { sectionConflict: 9, facultyConflict: 2, allEligibleRoomsBusy: 1 } }));
  assert.match(section.message, /MA 101/);
  assert.match(section.message, /BSMA 1A/);
  assert.match(section.message, /Juan Cruz/);
  assert.match(section.message, /9 of 12/);
  assert.doesNotMatch(section.message, /room/i);

  const faculty = classifyUnplaced(item({ counts: { facultyConflict: 5 } }));
  assert.doesNotMatch(faculty.message, /room/i);

  const rooms = classifyUnplaced(item({ counts: { allEligibleRoomsBusy: 6 } }));
  assert.match(rooms.message, /room/i);
});

test("no eligible room is a room cause and lists the requirement", () => {
  const result = classifyUnplaced(item({
    diagnostics: {
      classInfo: { durationMinutes: 90, requiredEquipmentType: "computer", requestedClassSize: 60 },
      availability: { totalAvailableMinutes: 600, windowsTooShort: [] },
      rooms: { eligibleCount: 0, largestCapacity: 50 },
      blockedSlots: { counts: { facultyConflict: 0, sectionConflict: 0, allEligibleRoomsBusy: 0 } },
    },
  }));
  assert.equal(result.cause, "rooms_busy");
  assert.match(result.message, /60 seats/);
  assert.match(result.message, /computer/);
});

test("availability gaps: none saved, windows too short, or nothing fits", () => {
  const none = classifyUnplaced(item({ diagnostics: { availability: { totalAvailableMinutes: 0 }, rooms: { eligibleCount: 3 } } }));
  assert.equal(none.cause, "availability_gap");
  assert.match(none.message, /no saved on-campus availability/);

  const short = classifyUnplaced(item({ diagnostics: { classInfo: { durationMinutes: 180 }, availability: { totalAvailableMinutes: 120, windowsTooShort: ["Mon 08:00-10:00"] }, rooms: { eligibleCount: 3 }, blockedSlots: { counts: {} } } }));
  assert.equal(short.cause, "availability_gap");
  assert.match(short.message, /180-minute/);

  const empty = classifyUnplaced(item({ diagnostics: undefined }));
  assert.equal(empty.cause, "availability_gap");
});

test("falls back to a neutral faculty label", () => {
  const result = classifyUnplaced(item({ facultyName: "", counts: { facultyConflict: 3 } }));
  assert.match(result.message, /the assigned faculty/);
});

test("dedupe keys on subject + section + faculty and keeps first-seen order", () => {
  const a = item();
  const b = item({ section: "BSMA 1B" });
  const c = item({ facultyId: "18" });
  const result = dedupeUnplaced([a, b, { ...a }, c, { ...b }]);
  assert.equal(result.length, 3);
  assert.deepEqual(result.map((entry) => [entry.section, entry.facultyId]), [["BSMA 1A", "17"], ["BSMA 1B", "17"], ["BSMA 1A", "18"]]);
});

test("dedupe matches section case-insensitively and falls back to code without subjectId", () => {
  const result = dedupeUnplaced([
    item({ subjectId: null, section: "bsma 1a" }),
    item({ subjectId: null, section: "BSMA 1A " }),
    item({ subjectId: null, code: "MA 102" }),
  ]);
  assert.equal(result.length, 2);
});

test("dedupe keeps the most informative entry: AI text, then more hints, then more fixes", () => {
  const plain = item({ howToFix: ["a"] });
  const hints = item({ howToFix: ["a"], diagnostics: { ...item().diagnostics, nearMisses: [{}, {}], availabilityGaps: [{}] } });
  const ai = item({ explanationSource: "ai", howToFix: ["a"] });
  const moreFixes = item({ howToFix: ["a", "b", "c"] });

  assert.equal(dedupeUnplaced([plain, hints])[0], hints);
  assert.equal(dedupeUnplaced([hints, ai])[0], ai);
  assert.equal(dedupeUnplaced([plain, moreFixes])[0], moreFixes);
  assert.equal(dedupeUnplaced([plain, { ...plain }])[0], plain, "equal entries keep the first one");
});

test("summarizeUnplaced de-duplicates and adds cause + message without dropping fields", () => {
  const raw = [item({ counts: { sectionConflict: 3 } }), item({ counts: { sectionConflict: 3 } }), item({ section: "BSMA 1B", counts: { allEligibleRoomsBusy: 2 } })];
  const result = summarizeUnplaced(raw);
  assert.equal(result.length, 2);
  assert.equal(result[0].cause, "section_full");
  assert.equal(result[1].cause, "rooms_busy");
  assert.equal(result[0].code, "MA 101");
  assert.deepEqual(result[0].howToFix, ["Fix one"]);
  assert.ok(result[0].diagnostics);
});

test("error message counts unique classes and sums blocked slots across them", () => {
  const a = item({ counts: { sectionConflict: 5, facultyConflict: 1 } });
  const b = item({ section: "BSMA 1B", counts: { sectionConflict: 4, allEligibleRoomsBusy: 6 } });
  // Same class repeated across three recommendations must count once.
  const message = buildUnplacedErrorMessage([a, b, { ...a }, { ...b }, { ...a }]);
  assert.equal(message, "2 classes could not be placed. Main cause: sectionConflict (9 blocked slots).");
});

test("error message handles one class and no blocked slots", () => {
  assert.equal(
    buildUnplacedErrorMessage([item()]),
    "1 class could not be placed. Main cause: no legal placement matched the faculty availability, room, and section constraints.",
  );
});

test("parseNeedsAttentionItems keeps valid summarized items and fills in the key", () => {
  const [parsed] = parseNeedsAttentionItems(summarizeUnplaced([item({ counts: { sectionConflict: 2 } })]));
  assert.equal(parsed.cause, "section_full");
  assert.equal(parsed.code, "MA 101");
  assert.equal(parsed.subjectId, "41");
  assert.equal(parsed.facultyId, "17");
  assert.equal(parsed.key, "id:41::bsma 1a::17");
  assert.deepEqual(parsed.howToFix, ["Fix one"]);
  assert.equal("diagnostics" in parsed, false, "diagnostics are not kept");
});

test("parseNeedsAttentionItems drops invalid entries", () => {
  const valid = { code: "MA 101", message: "m", cause: "rooms_busy" };
  const result = parseNeedsAttentionItems([
    valid,
    { code: "MA 101", message: "m", cause: "ai_unavailable" },
    { code: "MA 101", message: "m", cause: "toString" },
    { code: "MA 101", cause: "rooms_busy" },
    { message: "m", cause: "rooms_busy" },
    null,
    "junk",
    { ...valid, key: "custom", howToFix: ["ok", 3, null] },
  ]);
  assert.equal(result.length, 2);
  assert.equal(result[1].key, "custom");
  assert.deepEqual(result[1].howToFix, ["ok"]);
  assert.deepEqual(parseNeedsAttentionItems({ not: "an array" }), []);
});

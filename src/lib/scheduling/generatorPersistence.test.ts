import assert from "node:assert/strict";
import test from "node:test";
import {
  AI_SCHEDULE_STORAGE_PREFIXES,
  aiScheduleStorageKey,
  filterUnscheduled,
  hasMatchingYearLevel,
  isAiScheduleStorageKey,
  restorePreview,
  restoreSelections,
  toStoredPreview,
  toStoredSelections,
  unwrapVersioned,
  wrapVersioned,
} from "./generatorPersistence.ts";

const meta = {
  faculties: [{ id: "17" }, { id: "18" }],
  subjects: [
    { id: "41", code: "MA 101", name: "College Algebra", year_level: 1, hours: 1.5 },
    { id: "42", code: "MA 201", name: "Calculus", year_level: "2" },
  ],
  sections: [
    { id: "s1a", name: "BSMA 1A", year_level: 1 },
    { id: "s1b", name: "BSMA 1B", year_level: "1" },
    { id: "s2a", name: "BSMA 2A", year_level: 2 },
  ],
};

// ---------- Keys ----------

test("storage keys are scoped per kind and per user", () => {
  assert.equal(aiScheduleStorageKey("selections", 12), "ai-schedule:selections:12");
  assert.equal(aiScheduleStorageKey("lastGeneration", "12"), "ai-schedule:last-generation:12");
  assert.equal(aiScheduleStorageKey("preview", 12), "ai-schedule:last-preview:12");
  assert.notEqual(aiScheduleStorageKey("selections", 12), aiScheduleStorageKey("selections", 13));
  assert.notEqual(aiScheduleStorageKey("selections", 12), aiScheduleStorageKey("preview", 12));
});

test("isAiScheduleStorageKey recognises every generator key and nothing else", () => {
  for (const prefix of Object.values(AI_SCHEDULE_STORAGE_PREFIXES)) assert.equal(isAiScheduleStorageKey(`${prefix}7`), true);
  for (const key of ["user", "theme", "ai-schedule", "ai-schedule:other:7", "", null, undefined]) assert.equal(isAiScheduleStorageKey(key), false);
});

// ---------- Version envelope ----------

test("versioned envelope round-trips", () => {
  const data = { a: [1, 2], b: "x" };
  assert.deepEqual(unwrapVersioned(wrapVersioned(1, data), 1), data);
});

test("unwrapVersioned rejects missing, unparsable, unversioned and other-version data", () => {
  assert.equal(unwrapVersioned(null, 1), null);
  assert.equal(unwrapVersioned("", 1), null);
  assert.equal(unwrapVersioned("{not json", 1), null);
  assert.equal(unwrapVersioned("42", 1), null);
  assert.equal(unwrapVersioned("[1,2]", 1), null);
  assert.equal(unwrapVersioned(JSON.stringify({ items: [], generatedAt: "x" }), 1), null, "Stage 1 unversioned shape is ignored");
  assert.equal(unwrapVersioned(JSON.stringify({ v: 1 }), 1), null, "missing data");
  assert.equal(unwrapVersioned(wrapVersioned(2, { a: 1 }), 1), null);
  assert.equal(unwrapVersioned(JSON.stringify({ v: "1", data: {} }), 1), null, "version must match exactly");
});

// ---------- Selections ----------

const working = {
  selectedFacultyIds: ["17", "18"],
  activeFacultyId: "18",
  subjectsByFaculty: {
    "17": [{ ...meta.subjects[0], deliveryMode: "on-campus" as const, sectionIds: ["s1a", "s1b"] }],
    "18": [{ ...meta.subjects[1], deliveryMode: "online" as const, sectionIds: ["s2a"] }],
    "99": [{ ...meta.subjects[0], deliveryMode: "on-campus" as const, sectionIds: ["s1a"] }],
  },
};

test("toStoredSelections keeps only ids, delivery mode and sections for selected faculty", () => {
  const stored = toStoredSelections(working.selectedFacultyIds, working.activeFacultyId, working.subjectsByFaculty);
  assert.deepEqual(stored, {
    selectedFacultyIds: ["17", "18"],
    activeFacultyId: "18",
    subjects: {
      "17": [{ subjectId: "41", deliveryMode: "on-campus", sectionIds: ["s1a", "s1b"] }],
      "18": [{ subjectId: "42", deliveryMode: "online", sectionIds: ["s2a"] }],
    },
  });
});

test("save then restore (through the envelope) round-trips against full meta", () => {
  const raw = wrapVersioned(1, toStoredSelections(working.selectedFacultyIds, working.activeFacultyId, working.subjectsByFaculty));
  const restored = restoreSelections(unwrapVersioned(raw, 1), meta);
  assert.ok(restored);
  assert.equal(restored.dropped, 0);
  assert.deepEqual(restored.selectedFacultyIds, ["17", "18"]);
  assert.equal(restored.activeFacultyId, "18");
  assert.deepEqual(restored.subjectsByFaculty["17"], [{ ...meta.subjects[0], deliveryMode: "on-campus", sectionIds: ["s1a", "s1b"] }]);
  assert.deepEqual(restored.subjectsByFaculty["18"], [{ ...meta.subjects[1], deliveryMode: "online", sectionIds: ["s2a"] }]);
});

test("restore rebuilds subject details from current meta, not from storage", () => {
  const renamed = { ...meta, subjects: [{ ...meta.subjects[0], name: "Algebra (renamed)" }, meta.subjects[1]] };
  const restored = restoreSelections({ selectedFacultyIds: ["17"], activeFacultyId: "17", subjects: { "17": [{ subjectId: "41", deliveryMode: "on-campus", sectionIds: [] }] } }, renamed);
  assert.equal(restored?.subjectsByFaculty["17"][0].name, "Algebra (renamed)");
});

test("restore drops faculty, subjects and sections no longer in meta, and counts them", () => {
  const stored = {
    selectedFacultyIds: ["17", "gone-faculty", "17"],
    activeFacultyId: "gone-faculty",
    subjects: {
      "17": [
        { subjectId: "41", deliveryMode: "on-campus", sectionIds: ["s1a", "gone-section", "s2a", "s1a"] },
        { subjectId: "gone-subject", deliveryMode: "on-campus", sectionIds: ["s1a"] },
        { subjectId: "41", deliveryMode: "on-campus", sectionIds: [] },
      ],
      "gone-faculty": [{ subjectId: "41", deliveryMode: "on-campus", sectionIds: ["s1a"] }],
    },
  };
  const restored = restoreSelections(stored, meta);
  assert.ok(restored);
  assert.deepEqual(restored.selectedFacultyIds, ["17"]);
  assert.equal(restored.activeFacultyId, "17", "falls back to the first remaining faculty");
  assert.equal(restored.subjectsByFaculty["17"].length, 1);
  // s2a is year 2 and MA 101 is year 1, so it is dropped like the picker hides it.
  assert.deepEqual(restored.subjectsByFaculty["17"][0].sectionIds, ["s1a"]);
  assert.equal("gone-faculty" in restored.subjectsByFaculty, false);
  // gone-faculty, duplicate 17, gone-faculty's 1 subject, gone-section, s2a, duplicate s1a, gone-subject, duplicate 41.
  assert.equal(restored.dropped, 8);
});

test("restore maps an unknown delivery mode to on-campus and ignores non-string section ids", () => {
  const restored = restoreSelections({
    selectedFacultyIds: ["17"],
    activeFacultyId: "17",
    subjects: { "17": [{ subjectId: "41", deliveryMode: "hybrid", sectionIds: ["s1a", 5] }] },
  }, meta);
  assert.equal(restored?.subjectsByFaculty["17"][0].deliveryMode, "on-campus");
  assert.deepEqual(restored?.subjectsByFaculty["17"][0].sectionIds, [], "a malformed section list is dropped whole");
});

test("restore with an empty meta (other department / all removed) keeps nothing", () => {
  const restored = restoreSelections(toStoredSelections(["17"], "17", { "17": working.subjectsByFaculty["17"] }), { faculties: [], subjects: [], sections: [] });
  assert.deepEqual(restored?.selectedFacultyIds, []);
  assert.equal(restored?.activeFacultyId, "");
  assert.ok((restored?.dropped ?? 0) > 0);
});

test("restore returns null for malformed input", () => {
  for (const junk of [null, undefined, "x", 3, [], {}, { selectedFacultyIds: "17", activeFacultyId: "", subjects: {} }, { selectedFacultyIds: [1], activeFacultyId: "", subjects: {} }, { selectedFacultyIds: [], activeFacultyId: 1, subjects: {} }, { selectedFacultyIds: [], activeFacultyId: "", subjects: null }]) {
    assert.equal(restoreSelections(junk, meta), null);
  }
});

test("hasMatchingYearLevel compares trimmed, case-insensitive strings and requires both", () => {
  assert.equal(hasMatchingYearLevel({ year_level: 1 }, { year_level: " 1 " }), true);
  assert.equal(hasMatchingYearLevel({ year_level: "First" }, { year_level: "first" }), true);
  assert.equal(hasMatchingYearLevel({ year_level: 1 }, { year_level: 2 }), false);
  assert.equal(hasMatchingYearLevel({ year_level: null }, { year_level: 1 }), false);
  assert.equal(hasMatchingYearLevel({}, {}), false);
});

// ---------- Preview ----------

const generatedAt = "2026-11-30T08:00:00.000Z";
const summary = { conflicts: 1, scheduled: 3, total: 4, workload: "w", notes: "n" };
const recommendations = [
  { id: "recommendation-1", generated: [{ facultyId: "17", code: "MA 101" }, { facultyId: "18", code: "MA 201" }], onlineGenerated: [{ facultyId: "17", code: "MA 110" }], unplaced: [{ code: "MA 102", diagnostics: { big: true } }], summary },
  { id: "recommendation-2", generated: [{ facultyId: "18", code: "MA 201" }], summary: { ...summary, scheduled: 1 } },
];

test("toStoredPreview strips unplaced diagnostics and defaults onlineGenerated", () => {
  const stored = toStoredPreview(generatedAt, recommendations);
  assert.equal(stored.generatedAt, generatedAt);
  assert.equal("unplaced" in stored.recommendations[0], false);
  assert.deepEqual(stored.recommendations[1].onlineGenerated, []);
});

test("preview round-trips through the versioned envelope and keeps its own generatedAt", () => {
  const raw = wrapVersioned(1, toStoredPreview(generatedAt, recommendations));
  const restored = restorePreview(unwrapVersioned(raw, 1), new Set(["17", "18"]));
  assert.ok(restored);
  assert.equal(restored.generatedAt, generatedAt);
  assert.equal(restored.recommendations.length, 2);
  assert.equal(restored.recommendations[0].generated.length, 2);
  assert.equal(restored.recommendations[0].onlineGenerated.length, 1);
  assert.equal(restored.recommendations[0].summary.scheduled, 3);
});

test("preview restores on its own, with no last-generation entry (Needs attention dismissed)", () => {
  // restorePreview takes no last-generation input at all; only the preview's own data matters.
  const restored = restorePreview(toStoredPreview("2026-11-01T10:00:00.000Z", recommendations), new Set(["17", "18"]));
  assert.equal(restored?.generatedAt, "2026-11-01T10:00:00.000Z");
  assert.equal(restored?.recommendations.length, 2);
});

test("preview with a wrong version is not restored", () => {
  const raw = wrapVersioned(2, toStoredPreview(generatedAt, recommendations));
  assert.equal(restorePreview(unwrapVersioned(raw, 1), new Set(["17", "18"])), null);
});

test("preview with an invalid shape is not restored", () => {
  const facultyIds = new Set(["17"]);
  assert.equal(restorePreview(null, facultyIds), null);
  assert.equal(restorePreview("x", facultyIds), null);
  assert.equal(restorePreview({ generatedAt, recommendations: "x" }, facultyIds), null);
  assert.equal(restorePreview({ recommendations: toStoredPreview(generatedAt, recommendations).recommendations }, facultyIds), null, "generatedAt is required");
  assert.equal(restorePreview({ generatedAt: "", recommendations: [] }, facultyIds), null);
  assert.equal(restorePreview({ generatedAt, recommendations: [] }, facultyIds), null, "nothing to show");
});

test("preview drops rows for faculty no longer in meta and recommendations left empty", () => {
  const restored = restorePreview(toStoredPreview(generatedAt, recommendations), new Set(["17"]));
  assert.ok(restored);
  assert.equal(restored.recommendations.length, 1, "recommendation-2 only had faculty 18");
  assert.deepEqual(restored.recommendations[0].generated.map((row) => row.code), ["MA 101"]);
  assert.equal(restored.recommendations[0].summary.scheduled, 2, "scheduled count drops by the removed rows");
  assert.equal(restorePreview(toStoredPreview(generatedAt, recommendations), new Set(["other"])), null, "no faculty left");
});

test("preview skips malformed recommendations", () => {
  const restored = restorePreview({
    generatedAt,
    recommendations: [null, { id: 1, generated: [], summary }, { id: "r", generated: [{ code: "no faculty" }], summary }, { id: "ok", generated: [{ facultyId: "17" }], summary }],
  }, new Set(["17"]));
  assert.deepEqual(restored?.recommendations.map((recommendation) => recommendation.id), ["ok"]);
});

// ---------- Stale "Needs attention" entries ----------

const attention = [
  { subjectId: "41", code: "MA 101", section: "BSMA 1A", facultyId: "17" },
  { subjectId: "41", code: "MA 101", section: "BSMA 1B", facultyId: "17" },
  { subjectId: null, code: "MA 999", section: "BSMA 2A", facultyId: "18" },
  { subjectId: "42", code: "MA 201", section: "BSMA 2A", facultyId: "gone" },
];

test("filterUnscheduled keeps everything when nothing has been saved", () => {
  assert.equal(filterUnscheduled(attention, []).length, 4);
});

test("filterUnscheduled drops classes that now have a saved schedule", () => {
  const saved = [
    { subjectId: "41", code: "MA 101", section: "bsma 1a" },          // case-insensitive
    { subjectId: null, code: "MA 999", section: "BSMA 1C, BSMA 2A " }, // code match + comma-separated
  ];
  assert.deepEqual(filterUnscheduled(attention, saved).map((item) => `${item.code}/${item.section}`), ["MA 101/BSMA 1B", "MA 201/BSMA 2A"]);
});

test("filterUnscheduled matches by subject id when present, not by code", () => {
  const saved = [{ subjectId: "99", code: "MA 101", section: "BSMA 1A" }];
  assert.equal(filterUnscheduled(attention, saved).length, 4);
});

test("filterUnscheduled drops classes whose faculty left meta when faculty ids are given", () => {
  assert.deepEqual(filterUnscheduled(attention, [], new Set(["17", "18"])).map((item) => item.facultyId), ["17", "17", "18"]);
});

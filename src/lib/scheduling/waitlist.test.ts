import assert from "node:assert/strict";
import test from "node:test";
import {
  findResolvedEntryIds,
  isRoomFullItem,
  parseWaitlistEntries,
  planWaitlistUpsert,
  selectWaitlistCandidates,
  sortWaitlist,
  waitlistToSelections,
  type WaitlistSourceItem,
} from "./waitlist.ts";

function item(overrides: Partial<WaitlistSourceItem> = {}): WaitlistSourceItem {
  return {
    subjectId: 41,
    facultyId: "17",
    code: "MA 101",
    name: "College Algebra",
    section: "BSMA 1A",
    cause: "rooms_busy",
    message: "MA 101 (BSMA 1A) was not scheduled: available rooms are full.",
    durationMinutes: 90,
    diagnostics: { rooms: { eligibleCount: 3 } },
    ...overrides,
  };
}

test("only room-full classes go on the waiting list", () => {
  assert.equal(isRoomFullItem(item()), true);
  assert.equal(isRoomFullItem(item({ cause: "faculty_conflict" })), false);
  assert.equal(isRoomFullItem(item({ cause: "section_full" })), false);
  // No room can ever hold it: waiting would not help.
  assert.equal(isRoomFullItem(item({ diagnostics: { rooms: { eligibleCount: 0 } } })), false);
  // Pre-flight items have no diagnostics but are room-full by definition.
  assert.equal(isRoomFullItem(item({ diagnostics: undefined })), true);
});

test("selectWaitlistCandidates de-duplicates and skips incomplete items", () => {
  const candidates = selectWaitlistCandidates([
    item(),
    item({ section: " bsma 1a " }),
    item({ subjectId: null }),
    item({ section: "" }),
    item({ section: "BSMA 1B", message: "" }),
  ]);
  assert.deepEqual(candidates.map((candidate) => candidate.section), ["BSMA 1A", "BSMA 1B"]);
  assert.equal(candidates[0].subjectId, "41");
  assert.equal(candidates[0].durationMinutes, 90);
  assert.equal(candidates[1].reason, "Every suitable room was full.");
});

test("planWaitlistUpsert refreshes entries already waiting", () => {
  const [first, second] = selectWaitlistCandidates([item(), item({ section: "BSMA 1B" })]);
  const plan = planWaitlistUpsert([first, second], [{ id: 9, subject_id: 41, section: "bsma 1a", faculty_id: 17, attempts: 2 }]);
  assert.deepEqual(plan.inserts, [second]);
  assert.deepEqual(plan.updates, [{ id: "9", attempts: 3, candidate: first }]);
});

test("findResolvedEntryIds matches comma-joined schedule sections case-insensitively", () => {
  const ids = findResolvedEntryIds(
    [
      { id: 1, subject_id: 41, section: "BSMA 1A" },
      { id: 2, subject_id: 41, section: "BSMA 1C" },
      { id: 3, subject_id: 42, section: "BSMA 1A" },
    ],
    [{ subject_id: "41", section: "bsma 1a, BSMA 1B" }],
  );
  assert.deepEqual(ids, ["1"]);
});

test("sortWaitlist is first come, first served", () => {
  const sorted = sortWaitlist([
    { id: "2", createdAt: "2026-11-30T10:00:00Z" },
    { id: "1", createdAt: "2026-11-29T10:00:00Z" },
  ]);
  assert.deepEqual(sorted.map((entry) => entry.id), ["1", "2"]);
});

test("waitlistToSelections groups by faculty and subject and skips unavailable entries", () => {
  const { selections, skipped } = waitlistToSelections(
    [
      { facultyId: "17", subjectId: "41", section: "BSMA 1A" },
      { facultyId: "17", subjectId: "41", section: "bsma 1b" },
      { facultyId: "17", subjectId: "41", section: "BSMA 1A" },
      { facultyId: "99", subjectId: "41", section: "BSMA 1A" },
      { facultyId: "17", subjectId: "41", section: "Unknown" },
    ],
    {
      facultyIds: new Set(["17"]),
      subjectIds: new Set(["41"]),
      sections: [{ id: "s1", name: "BSMA 1A" }, { id: "s2", name: "BSMA 1B" }],
    },
  );
  assert.deepEqual(selections, { "17": [{ subjectId: "41", sectionIds: ["s1", "s2"] }] });
  assert.equal(skipped, 2);
});

test("parseWaitlistEntries drops malformed rows", () => {
  const entries = parseWaitlistEntries([
    { id: 1, subjectId: 41, facultyId: 17, code: "MA 101", section: "BSMA 1A", createdAt: "2026-11-30T00:00:00Z" },
    { id: 2, code: "MA 101" },
    null,
  ]);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, "1");
  assert.equal(entries[0].attempts, 1);
  assert.equal(entries[0].lastAttemptAt, "2026-11-30T00:00:00Z");
});

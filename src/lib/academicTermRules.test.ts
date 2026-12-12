import assert from "node:assert/strict";
import test from "node:test";
import {
  compareTerms,
  formatTermLabel,
  isOlderThanLatestArchived,
  isSemester,
  isTermWritable,
  isValidAcademicYear,
  suggestNextTerm,
  termLabelMatches,
  termNotificationsEnabled,
  type AcademicTermLike,
} from "./academicTermRules.ts";

test("academic years are two consecutive four-digit years", () => {
  assert.equal(isValidAcademicYear("2025-2026"), true);
  assert.equal(isValidAcademicYear(" 2025-2026 "), true);
  assert.equal(isValidAcademicYear("2025-2027"), false);
  assert.equal(isValidAcademicYear("2025/2026"), false);
  assert.equal(isValidAcademicYear("25-26"), false);
  assert.equal(isValidAcademicYear(2025), false);
});

test("semesters are 1st, 2nd and summer", () => {
  assert.equal(isSemester("1st"), true);
  assert.equal(isSemester("summer"), true);
  assert.equal(isSemester("3rd"), false);
  assert.equal(isSemester("1st Semester"), false);
});

test("term labels", () => {
  assert.equal(formatTermLabel({ academicYear: "2025-2026", semester: "1st" }), "AY 2025-2026 · 1st Semester");
  assert.equal(formatTermLabel({ academicYear: "2025-2026", semester: "summer" }), "AY 2025-2026 · Summer");
});

test("typed confirmation tolerates case, spacing and separator", () => {
  const term = { academicYear: "2025-2026", semester: "2nd" };
  assert.equal(termLabelMatches("AY 2025-2026 · 2nd Semester", term), true);
  assert.equal(termLabelMatches("  ay 2025-2026 - 2nd semester ", term), true);
  assert.equal(termLabelMatches("AY 2025-2026 | 2nd Semester", term), true);
  assert.equal(termLabelMatches("AY 2025-2026 · 1st Semester", term), false);
  assert.equal(termLabelMatches("", term), false);
});

test("next term: 1st -> 2nd -> (summer) -> next year's 1st", () => {
  assert.deepEqual(suggestNextTerm({ academicYear: "2025-2026", semester: "1st" }), { academicYear: "2025-2026", semester: "2nd" });
  assert.deepEqual(suggestNextTerm({ academicYear: "2025-2026", semester: "2nd" }), { academicYear: "2026-2027", semester: "1st" });
  assert.deepEqual(suggestNextTerm({ academicYear: "2025-2026", semester: "2nd" }, { includeSummer: true }), { academicYear: "2025-2026", semester: "summer" });
  assert.deepEqual(suggestNextTerm({ academicYear: "2025-2026", semester: "summer" }), { academicYear: "2026-2027", semester: "1st" });
});

test("terms sort by academic year, then 1st < 2nd < summer", () => {
  const terms = [
    { academicYear: "2026-2027", semester: "1st" },
    { academicYear: "2025-2026", semester: "summer" },
    { academicYear: "2025-2026", semester: "1st" },
    { academicYear: "2025-2026", semester: "2nd" },
  ];
  assert.deepEqual(
    [...terms].sort(compareTerms).map(formatTermLabel),
    ["AY 2025-2026 · 1st Semester", "AY 2025-2026 · 2nd Semester", "AY 2025-2026 · Summer", "AY 2026-2027 · 1st Semester"],
  );
});

test("only archived terms are read-only", () => {
  assert.equal(isTermWritable({ status: "active" }), true);
  assert.equal(isTermWritable({ status: "upcoming" }), true);
  assert.equal(isTermWritable({ status: "archived" }), false);
  assert.equal(isTermWritable(null), false);
});

test("reactivating a term older than the latest archived one needs extra confirmation", () => {
  const terms: AcademicTermLike[] = [
    { id: 1, academicYear: "2025-2026", semester: "1st", status: "archived", archivedAt: "2026-01-10T00:00:00Z" },
    { id: 2, academicYear: "2025-2026", semester: "2nd", status: "archived", archivedAt: "2026-06-01T00:00:00Z" },
    { id: 3, academicYear: "2026-2027", semester: "1st", status: "active", archivedAt: null },
  ];
  // Undoing the latest rollover: the latest archived term itself is not "older than" itself.
  assert.equal(isOlderThanLatestArchived(terms[1], terms), false);
  // Going further back than the latest archived term.
  assert.equal(isOlderThanLatestArchived(terms[0], terms), true);
  // An upcoming future term is never older.
  assert.equal(isOlderThanLatestArchived({ id: 4, academicYear: "2026-2027", semester: "2nd", status: "upcoming" }, terms), false);
  // Nothing archived yet.
  assert.equal(isOlderThanLatestArchived(terms[0], [{ ...terms[2] }]), false);
});

test("ACADEMIC_TERM_NOTIFICATIONS=off disables the announcement; anything else keeps it on", () => {
  assert.equal(termNotificationsEnabled("off"), false);
  assert.equal(termNotificationsEnabled(" OFF "), false);
  assert.equal(termNotificationsEnabled(undefined), true);
  assert.equal(termNotificationsEnabled(null), true);
  assert.equal(termNotificationsEnabled(""), true);
  assert.equal(termNotificationsEnabled("on"), true);
  assert.equal(termNotificationsEnabled("false"), true);
});

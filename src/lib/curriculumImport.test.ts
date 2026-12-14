import assert from "node:assert/strict";
import test from "node:test";
import { parseCurriculumOcrText } from "./curriculumImport.ts";

test("parses course rows with unit breakdowns and ignores non-course text", () => {
  assert.deepEqual(parseCurriculumOcrText([
    "BS Information Technology Curriculum",
    "IT 201 - Data Structures 3 2 1 3",
    "IT 301 Database Systems 3 3 0 3",
  ].join("\n")), [
    { code: "IT 201", name: "Data Structures", units: 3, lectureUnits: 2, labUnits: 1, hours: 3, yearLevel: 2, semester: "1st" },
    { code: "IT 301", name: "Database Systems", units: 3, lectureUnits: 3, labUnits: 0, hours: 3, yearLevel: 3, semester: "1st" },
  ]);
});

test("does not return duplicate course codes from repeated OCR lines", () => {
  const subjects = parseCurriculumOcrText("IT 101 Introduction to Computing 3\nIT 101 Intro to Computing 3");
  assert.equal(subjects.length, 1);
});

test("keeps trailing title numbers instead of treating them as units", () => {
  const [subject] = parseCurriculumOcrText("IT 202 English 101");
  assert.equal(subject.name, "English 101");
  assert.equal(subject.units, 3);
});

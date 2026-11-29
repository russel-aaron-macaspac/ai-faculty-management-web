import assert from "node:assert/strict";
import test from "node:test";
import {
  canManageDepartmentRow,
  canUseSectionForSchedule,
  canUseSchedulingRole,
  canUseSubjectForSchedule,
  canViewSubject,
  getCreateDepartmentId,
  presentScheduleSubject,
  type DepartmentActor,
} from "./departmentPolicy.ts";
import { getSessionSecret } from "../auth/sessionSecret.ts";

const chair: DepartmentActor = { role: "program_chair", departmentId: 5 };
const admin: DepartmentActor = { role: "admin", departmentId: null };

test("chairs list own-department and shared subjects, but not another department", () => {
  assert.equal(canViewSubject(chair, 5), true);
  assert.equal(canViewSubject(chair, null), true);
  assert.equal(canViewSubject(chair, 8), false);
});

test("admin sees shared subjects and a chair without a department is rejected", () => {
  assert.equal(canViewSubject(admin, null), true);
  assert.equal(canUseSchedulingRole(admin), true);
  assert.equal(canUseSchedulingRole({ role: "program_chair", departmentId: null }), false);
});

test("chair subject creation is assigned to their department; admin must choose one", () => {
  assert.equal(getCreateDepartmentId(chair, 8), 5);
  assert.equal(getCreateDepartmentId({ ...chair, departmentId: null }, 8), null);
  assert.equal(getCreateDepartmentId(admin, null), null);
  assert.equal(getCreateDepartmentId(admin, 8), 8);
});

test("only admins can edit or delete shared subjects", () => {
  assert.equal(canManageDepartmentRow(chair, 5), true);
  assert.equal(canManageDepartmentRow(chair, 8), false);
  assert.equal(canManageDepartmentRow(chair, null), false);
  assert.equal(canManageDepartmentRow(admin, null), true);
});

test("generation accepts own and shared subjects but rejects other-department subjects", () => {
  assert.equal(canUseSubjectForSchedule(chair, 5, "own-subject"), true);
  assert.equal(canUseSubjectForSchedule(chair, null, "shared-subject"), true);
  assert.equal(canUseSubjectForSchedule(chair, 8, "foreign-subject"), false);
  assert.equal(canUseSubjectForSchedule(admin, null, "shared-subject"), true);
  assert.equal(canUseSubjectForSchedule(admin, 8, "foreign-subject"), true);
});

test("legacy schedules may retain their existing foreign subject; replacements must be allowed", () => {
  assert.equal(canUseSubjectForSchedule(chair, 8, "foreign-subject", "foreign-subject"), true);
  assert.equal(canUseSubjectForSchedule(chair, 8, "foreign-subject", "own-subject"), false);
  assert.equal(canUseSubjectForSchedule(chair, null, "shared-subject", "foreign-subject"), true);
});

test("foreign legacy schedule subjects are redacted without changing the response shape", () => {
  assert.deepEqual(presentScheduleSubject(chair, 12, {
    id: 12,
    code: "MATH-101",
    name: "Foreign subject",
    department_id: 8,
  }), { id: "12", code: null, name: null });
  assert.deepEqual(presentScheduleSubject(chair, 13, {
    id: 13,
    code: "GE-101",
    name: "Shared subject",
    department_id: null,
  }), { id: "13", code: "GE-101", name: "Shared subject" });
});

test("section validation trims only for comparison and permits an unchanged legacy value", () => {
  assert.equal(canUseSectionForSchedule(chair, " BSIT4A ", ["BSIT4A"]), true);
  assert.equal(canUseSectionForSchedule(chair, "BSIT4B", ["BSIT4A"]), false);
  assert.equal(canUseSectionForSchedule(chair, "BSIT4A\n", [], "BSIT4A\n"), true);
  assert.equal(canUseSectionForSchedule(chair, "BSIT4A\n", ["BSIT4A"]), true);
});

test("session signing secret prefers SESSION_SECRET and fails closed when configured empty or missing", () => {
  assert.equal(getSessionSecret({ SESSION_SECRET: "dedicated", SUPABASE_SERVICE_ROLE_KEY: "legacy" }), "dedicated");
  assert.equal(getSessionSecret({ SUPABASE_SERVICE_ROLE_KEY: "legacy" }), "legacy");
  assert.throws(() => getSessionSecret({ SESSION_SECRET: "", SUPABASE_SERVICE_ROLE_KEY: "legacy" }));
  assert.throws(() => getSessionSecret({ SESSION_SECRET: "   ", SUPABASE_SERVICE_ROLE_KEY: "legacy" }));
  assert.throws(() => getSessionSecret({}));
});

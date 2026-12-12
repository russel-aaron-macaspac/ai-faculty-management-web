import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { createClient } from "@supabase/supabase-js";

const BATCH_SIZE = 100;
const PAGE_SIZE = 1000;
const PROGRAMS = [
  { departmentId: 3, slug: "psych" },
  { departmentId: 6, slug: "ma" },
  { departmentId: 7, slug: "com" },
  { departmentId: 10, slug: "bus" },
];
const DEPARTMENT_IDS = PROGRAMS.map((program) => program.departmentId);

function chunks(values, size = BATCH_SIZE) {
  const result = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

function getProjectRef(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL must be a valid Supabase project URL");
  }
  const match = url.hostname.match(/^([a-z0-9-]+)\.supabase\.(?:co|net)$/i);
  if (!match) throw new Error("Cannot safely identify the project ref from NEXT_PUBLIC_SUPABASE_URL");
  return match[1];
}

async function confirmProject(projectRef) {
  console.log(`Supabase project ref: ${projectRef}`);
  const readline = createInterface({ input: stdin, output: stdout });
  try {
    const answer = await readline.question("Type this exact project ref to continue: ");
    if (answer.trim() !== projectRef) throw new Error("Project ref did not match; no API requests were made.");
  } finally {
    readline.close();
  }
}

function parseArguments() {
  const known = new Set(["--confirm", "--rooms-only", "--all-departments"]);
  const unknown = process.argv.slice(2).filter((argument) => !known.has(argument));
  if (unknown.length > 0) throw new Error(`Unknown argument(s): ${unknown.join(" ")}`);
  return {
    confirmed: process.argv.includes("--confirm"),
    roomsOnly: process.argv.includes("--rooms-only"),
    allDepartments: process.argv.includes("--all-departments"),
  };
}

async function fetchPaged(queryForPage, label) {
  const rows = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await queryForPage(offset, offset + PAGE_SIZE - 1);
    if (error) throw new Error(`Could not inspect ${label}: ${error.message}`);
    rows.push(...(data || []));
    if (!data || data.length < PAGE_SIZE) return rows;
  }
}

async function fetchByValues(supabase, table, columns, column, values) {
  const rows = [];
  for (const valueChunk of chunks(values)) {
    const pageRows = await fetchPaged(
      (from, to) => supabase.from(table).select(columns).in(column, valueChunk).range(from, to),
      table,
    );
    rows.push(...pageRows);
  }
  return rows;
}

async function fetchScheduleRowsByValues(supabase, column, values) {
  return fetchByValues(
    supabase,
    "schedules",
    "id, term_id, faculty_id, faculty_id_uuid, created_by, subject_id, section, room_id",
    column,
    values,
  );
}

// Classes in archived semesters are read-only (database trigger b_prevent_archived_term_write).
// Cleanup refuses to start while any listed class is in one, instead of failing halfway.
async function findArchivedTermSchedules(supabase, schedules) {
  if (schedules.length === 0) return [];
  const { data, error } = await supabase.from("academic_terms").select("id").eq("status", "archived");
  if (error) {
    // Before the academic-terms migration there are no archived semesters.
    if (error.code === "42P01" || error.code === "PGRST205") return [];
    throw new Error(`Could not inspect academic terms: ${error.message}`);
  }
  const archivedIds = new Set((data || []).map((term) => String(term.id)));
  return schedules.filter((schedule) => archivedIds.has(String(schedule.term_id)));
}

function addRows(target, rows) {
  for (const row of rows) target.set(String(row.id), row);
}

function formatRow(row) {
  return JSON.stringify(row);
}

async function deleteByIds(supabase, table, column, ids) {
  let deleted = 0;
  for (const idChunk of chunks(ids)) {
    const { data, error } = await supabase
      .from(table)
      .delete()
      .in(column, idChunk)
      .select(column);
    if (error) throw new Error(`Could not delete ${table}: ${error.message}`);
    deleted += (data || []).length;
  }
  return deleted;
}

// With --all-departments the department filter is dropped; the test-account
// markers below still have to match.
function inDepartments(query, allDepartments) {
  return allDepartments ? query : query.in("department_id", DEPARTMENT_IDS);
}

// Seeded accounts carry real-looking names, so a user counts as test data only
// when its phone number has the seed's TEST-PHONE- prefix AND its email is on
// a seed domain (@sdca.edu.ph now, @example.test for accounts from older runs).
const TEST_PHONE_PATTERN = "TEST-PHONE-%";
const TEST_EMAIL_DOMAINS = ["@sdca.edu.ph", "@example.test"];

async function fetchTestUsers(supabase, columns, allDepartments) {
  const rows = await fetchPaged(
    (from, to) => inDepartments(
      supabase.from("users").select(`${columns}, email, phone_number`),
      allDepartments,
    )
      .like("phone_number", TEST_PHONE_PATTERN)
      .range(from, to),
    "marked public.users rows",
  );
  return rows.filter((row) => {
    const email = String(row.email || "").toLowerCase();
    return TEST_EMAIL_DOMAINS.some((domain) => email.endsWith(domain));
  });
}

async function inspectRows(supabase, allDepartments) {
  const users = await fetchTestUsers(
    supabase,
    "user_id, supabase_id, first_name, last_name, role, department_id",
    allDepartments,
  );
  const invalidUsers = users.filter((user) => user.user_id == null || !user.supabase_id);
  if (invalidUsers.length > 0) {
    throw new Error(`Found ${invalidUsers.length} marked public.users row(s) without both user_id and supabase_id; refusing cleanup.`);
  }
  const subjects = await fetchPaged(
    (from, to) => inDepartments(
      supabase.from("subjects").select("id, code, name, department_id"),
      allDepartments,
    )
      .like("code", "TEST-%")
      .range(from, to),
    "marked subjects",
  );
  const sections = await fetchPaged(
    (from, to) => inDepartments(
      supabase.from("sections").select("id, name, department_id"),
      allDepartments,
    )
      .like("name", "TEST%")
      .range(from, to),
    "marked sections",
  );
  const rooms = await fetchPaged(
    (from, to) => supabase
      .from("rooms")
      .select("id, name")
      .like("name", "TEST-ROOM-STRESS-%")
      .range(from, to),
    "marked rooms",
  );

  const testUserIds = users.map((user) => user.user_id).filter((id) => id != null);
  const testAuthUsers = users.map((user) => ({ id: user.supabase_id, email: user.email }));
  const testFaculty = users.filter((user) => user.role === "faculty");
  const testFacultyUserIds = testFaculty.map((user) => user.user_id).filter((id) => id != null);
  const testFacultyAuthIds = testFaculty.map((user) => user.supabase_id).filter(Boolean);
  const subjectIds = subjects.map((subject) => subject.id);
  const sectionNames = sections.map((section) => section.name);
  const roomIds = rooms.map((room) => room.id);
  const scheduleMap = new Map();

  addRows(scheduleMap, await fetchScheduleRowsByValues(supabase, "faculty_id", testFacultyUserIds));
  addRows(scheduleMap, await fetchScheduleRowsByValues(supabase, "faculty_id_uuid", testFacultyAuthIds));
  addRows(scheduleMap, await fetchScheduleRowsByValues(supabase, "created_by", testUserIds));
  addRows(scheduleMap, await fetchScheduleRowsByValues(supabase, "subject_id", subjectIds));
  addRows(scheduleMap, await fetchScheduleRowsByValues(supabase, "room_id", roomIds));

  if (sectionNames.length > 0) {
    addRows(scheduleMap, await fetchPaged(
      (from, to) => supabase
        .from("schedules")
        .select("id, term_id, faculty_id, faculty_id_uuid, created_by, subject_id, section, room_id")
        .in("section", sectionNames)
        .range(from, to),
      "schedules referencing marked sections",
    ));
  }

  const userIdSet = new Set(testUserIds.map(String));
  const facultyUserIdSet = new Set(testFacultyUserIds.map(String));
  const facultyAuthIdSet = new Set(testFacultyAuthIds.map(String));
  const subjectIdSet = new Set(subjectIds.map(String));
  const roomIdSet = new Set(roomIds.map(String));
  const sectionNameSet = new Set(sectionNames.map(String));
  const schedules = [...scheduleMap.values()];
  const isTestOwned = (schedule) =>
    facultyUserIdSet.has(String(schedule.faculty_id))
    || facultyAuthIdSet.has(String(schedule.faculty_id_uuid))
    || userIdSet.has(String(schedule.created_by));
  const referencesTestResource = (schedule) =>
    subjectIdSet.has(String(schedule.subject_id))
    || roomIdSet.has(String(schedule.room_id))
    || sectionNameSet.has(String(schedule.section));
  const schedulesToDelete = schedules.filter(isTestOwned);
  const blockingSchedules = schedules.filter((schedule) => !isTestOwned(schedule) && referencesTestResource(schedule));

  const availability = await fetchByValues(
    supabase,
    "faculty_availability",
    "id, faculty_id, day, start_time, end_time, delivery_mode",
    "faculty_id",
    testFacultyAuthIds,
  );

  return {
    users,
    subjects,
    sections,
    rooms,
    availability,
    schedulesToDelete,
    blockingSchedules,
    testAuthUsers,
  };
}

async function inspectRoomRows(supabase, allDepartments) {
  const users = await fetchTestUsers(supabase, "user_id, supabase_id, role", allDepartments);
  const rooms = await fetchPaged(
    (from, to) => supabase
      .from("rooms")
      .select("id, name")
      .like("name", "TEST-ROOM-STRESS-%")
      .range(from, to),
    "marked rooms",
  );

  const userIdSet = new Set(users.map((user) => user.user_id).filter((id) => id != null).map(String));
  const testFaculty = users.filter((user) => user.role === "faculty");
  const facultyUserIdSet = new Set(testFaculty.map((user) => user.user_id).filter((id) => id != null).map(String));
  const facultyAuthIdSet = new Set(testFaculty.map((user) => user.supabase_id).filter(Boolean).map(String));
  const isTestOwned = (schedule) =>
    facultyUserIdSet.has(String(schedule.faculty_id))
    || facultyAuthIdSet.has(String(schedule.faculty_id_uuid))
    || userIdSet.has(String(schedule.created_by));

  const schedules = await fetchScheduleRowsByValues(supabase, "room_id", rooms.map((room) => room.id));

  return {
    users: [],
    subjects: [],
    sections: [],
    rooms,
    availability: [],
    schedulesToDelete: schedules.filter(isTestOwned),
    blockingSchedules: schedules.filter((schedule) => !isTestOwned(schedule)),
    testAuthUsers: [],
  };
}

function showDryRun(plan) {
  console.log("\nDry run - no rows will be deleted:");
  const tables = [
    ["schedules", plan.schedulesToDelete],
    ["faculty_availability", plan.availability],
    ["subjects", plan.subjects],
    ["sections", plan.sections],
    ["rooms", plan.rooms],
    ["public.users", plan.users],
    ["Auth users", plan.testAuthUsers],
  ];
  for (const [table, rows] of tables) {
    console.log(`\n${table}: ${rows.length} row(s)`);
    for (const row of rows) console.log(typeof row === "object" ? formatRow(row) : String(row));
  }

  console.log(`\nBlocking schedules: ${plan.blockingSchedules.length} non-test-owned schedule(s) reference a marked subject, section, or room.`);
  for (const row of plan.blockingSchedules) console.log(formatRow(row));
  if (plan.blockingSchedules.length > 0) {
    console.log("Real deletion will stop until these schedules no longer reference marked resources.");
  }

  console.log(`
Archived-semester schedules: ${plan.archivedSchedules.length} listed schedule(s) belong to an archived semester (read-only).`);
  for (const row of plan.archivedSchedules) console.log(formatRow(row));
  if (plan.archivedSchedules.length > 0) {
    console.log("Real deletion will stop: archived semesters can't be changed. Remove these rows by hand with");
    console.log("  begin; set local app.allow_archived_write = 'on'; delete from public.schedules where id in (...); commit;");
    console.log("only if they really are disposable test data.");
  }
}

async function performCleanup(supabase, plan) {
  if (plan.blockingSchedules.length > 0) {
    throw new Error("Cleanup stopped before deleting anything: non-test-owned schedules reference marked subjects, sections, or rooms.");
  }
  if (plan.archivedSchedules.length > 0) {
    throw new Error("Cleanup stopped before deleting anything: some listed schedules belong to an archived semester (see the dry run).");
  }

  const summary = {};
  summary.schedules = await deleteByIds(supabase, "schedules", "id", plan.schedulesToDelete.map((row) => row.id));
  summary.faculty_availability = await deleteByIds(supabase, "faculty_availability", "id", plan.availability.map((row) => row.id));
  summary.subjects = await deleteByIds(supabase, "subjects", "id", plan.subjects.map((row) => row.id));
  summary.sections = await deleteByIds(supabase, "sections", "id", plan.sections.map((row) => row.id));
  summary.rooms = await deleteByIds(supabase, "rooms", "id", plan.rooms.map((row) => row.id));
  summary["public.users"] = await deleteByIds(supabase, "users", "user_id", plan.users.map((row) => row.user_id));

  let authDeleted = 0;
  for (const authUser of plan.testAuthUsers) {
    const { error } = await supabase.auth.admin.deleteUser(authUser.id);
    if (error) throw new Error(`Public rows were deleted, but Auth user ${authUser.email} (${authUser.id}) could not be deleted: ${error.message}`);
    authDeleted += 1;
  }
  summary["Auth users"] = authDeleted;
  return summary;
}

async function main() {
  const { confirmed, roomsOnly, allDepartments } = parseArguments();
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!supabaseUrl) throw new Error("NEXT_PUBLIC_SUPABASE_URL is required");
  if (!serviceRoleKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY is required");

  const projectRef = getProjectRef(supabaseUrl);
  await confirmProject(projectRef);

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
  const plan = roomsOnly ? await inspectRoomRows(supabase, allDepartments) : await inspectRows(supabase, allDepartments);
  plan.archivedSchedules = await findArchivedTermSchedules(supabase, [...plan.schedulesToDelete, ...plan.blockingSchedules]);
  showDryRun(plan);

  if (!confirmed) {
    console.log("\nDry run complete. Re-run with --confirm to delete the listed rows.");
    return;
  }

  const summary = await performCleanup(supabase, plan);
  console.log("\nCleanup summary:");
  for (const [table, count] of Object.entries(summary)) console.log(`${table}: ${count} deleted`);
}

main().catch((error) => {
  console.error(`Cleanup stopped: ${error.message}`);
  process.exitCode = 1;
});

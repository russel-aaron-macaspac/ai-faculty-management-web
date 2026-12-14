// Fills the room schedules for the programs below by doing what a program chair
// does on the AI schedule generator screen, through the same API:
//   log in as the chair -> POST /api/scheduling/ai-generate -> POST /api/scheduling
// so every class is placed by the app's own AI scheduler and conflict checks.
//
// Usage (the app must be running, e.g. `npm run dev`):
//   node --env-file=.env.local scripts/ai-fill-room-schedules.mjs            # dry run
//   node --env-file=.env.local scripts/ai-fill-room-schedules.mjs --confirm  # generate and save
//   add --program=ABCOMM (section prefix, repeatable) to fill only some programs
//
// The chairs are real people: src/lib/emailSuppression.js keeps the app from emailing them.
// Env: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, TEST_ACCOUNT_PASSWORD (the chairs' password),
//      APP_URL (default http://localhost:3000), SEMESTER (default 1st).
// Re-runnable: subject + section pairs that already have a schedule are skipped.

import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { createClient } from "@supabase/supabase-js";

const PROGRAMS = [
  { departmentId: 3, name: "Psychology", sectionPrefix: "BSPSY", chairEmail: "philip.cuizon@sdca.edu.ph" },
  { departmentId: 6, name: "Multimedia Arts", sectionPrefix: "BMMA", chairEmail: "laudimer.hingada@sdca.edu.ph" },
  { departmentId: 7, name: "Communication", sectionPrefix: "ABCOMM", chairEmail: "richardson.mojica@sdca.edu.ph" },
];
const YEAR_LEVELS = [1, 2, 3, 4];
const TEST_PHONE_PATTERN = "TEST-PHONE-%";
const REQUEST_TIMEOUT_MS = 180_000;

function parseArguments() {
  const argumentsList = process.argv.slice(2);
  const unknown = argumentsList.filter((argument) => argument !== "--confirm" && !argument.startsWith("--program="));
  if (unknown.length > 0) throw new Error(`Unknown argument(s): ${unknown.join(" ")}`);
  const only = argumentsList
    .filter((argument) => argument.startsWith("--program="))
    .map((argument) => argument.slice("--program=".length).trim().toUpperCase());
  const invalid = only.filter((prefix) => !PROGRAMS.some((program) => program.sectionPrefix === prefix));
  if (invalid.length > 0) {
    throw new Error(`Unknown program(s): ${invalid.join(", ")}. Use one of: ${PROGRAMS.map((program) => program.sectionPrefix).join(", ")}`);
  }
  return {
    confirmed: argumentsList.includes("--confirm"),
    programs: only.length > 0 ? PROGRAMS.filter((program) => only.includes(program.sectionPrefix)) : PROGRAMS,
  };
}

function requireEnvironment() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const password = process.env.TEST_ACCOUNT_PASSWORD;
  if (!supabaseUrl) throw new Error("NEXT_PUBLIC_SUPABASE_URL is required");
  if (!serviceRoleKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY is required");
  if (!password) throw new Error("TEST_ACCOUNT_PASSWORD is required (the program chairs log in with it)");
  return {
    supabaseUrl,
    serviceRoleKey,
    password,
    appUrl: (process.env.APP_URL || "http://localhost:3000").replace(/\/$/, ""),
    semester: process.env.SEMESTER || "1st",
  };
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
    if (answer.trim() !== projectRef) throw new Error("Project ref did not match; no requests were made.");
  } finally {
    readline.close();
  }
}

function fullName(user) {
  return [user.first_name, user.middle_name, user.last_name].filter(Boolean).join(" ");
}

function minutesBetween(start, end) {
  const toMinutes = (value) => {
    const [hours, minutes] = String(value || "").split(":").map(Number);
    return hours * 60 + minutes;
  };
  const diff = toMinutes(end) - toMinutes(start);
  return Number.isFinite(diff) && diff > 0 ? diff : 0;
}

function sectionName(program, yearLevel) {
  return `${program.sectionPrefix}${yearLevel}A`;
}

async function must(promise, label) {
  const { data, error } = await promise;
  if (error) throw new Error(`${label}: ${error.message}`);
  return data || [];
}

// ---------- Planning (database reads + section creation) ----------

async function loadProgram(supabase, program, semester) {
  const subjects = (await must(
    supabase
      .from("subjects")
      .select("id, code, name, year_level, semester, hours, lecture_units, lab_units, required_equipment_type")
      .eq("department_id", program.departmentId)
      .eq("semester", semester)
      .order("year_level")
      .order("code"),
    `Could not read ${program.name} subjects`,
  )).filter((subject) => !String(subject.code).startsWith("TEST-"));

  const chairs = await must(
    supabase
      .from("users")
      .select("user_id, email, first_name, middle_name, last_name")
      .eq("department_id", program.departmentId)
      .eq("role", "program_chair")
      .eq("status", "active")
      .eq("email", program.chairEmail),
    `Could not read the ${program.name} program chair`,
  );
  if (chairs.length !== 1) {
    throw new Error(`Program chair ${program.chairEmail} for ${program.name} was not found. Run scripts/set-program-chairs.mjs first.`);
  }

  const faculty = await must(
    supabase
      .from("users")
      .select("user_id, email, first_name, middle_name, last_name")
      .eq("department_id", program.departmentId)
      .eq("role", "faculty")
      .eq("status", "active")
      .eq("approval_status", "approved")
      .like("phone_number", TEST_PHONE_PATTERN)
      .order("user_id"),
    `Could not read ${program.name} faculty`,
  );
  if (faculty.length === 0) throw new Error(`No seeded active faculty found for ${program.name}. Run the seed script first.`);

  const existingSections = await must(
    supabase.from("sections").select("name, year_level").eq("department_id", program.departmentId),
    `Could not read ${program.name} sections`,
  );
  const sectionNames = new Set(existingSections.map((section) => section.name));
  const missingSections = YEAR_LEVELS
    .map((yearLevel) => ({ name: sectionName(program, yearLevel), department_id: program.departmentId, year_level: yearLevel }))
    .filter((section) => !sectionNames.has(section.name));

  const subjectIds = subjects.map((subject) => subject.id);
  const scheduled = subjectIds.length === 0 ? [] : await must(
    supabase.from("schedules").select("subject_id, section").in("subject_id", subjectIds).neq("status", "rejected"),
    `Could not read ${program.name} schedules`,
  );
  const scheduledKeys = new Set(scheduled.map((row) => `${row.subject_id}::${String(row.section || "").toLowerCase()}`));

  const facultyLoad = await must(
    supabase
      .from("schedules")
      .select("faculty_id, start_time, end_time")
      .in("faculty_id", faculty.map((member) => member.user_id))
      .neq("status", "rejected"),
    `Could not read ${program.name} faculty loads`,
  );
  const minutesByFaculty = new Map(faculty.map((member) => [String(member.user_id), 0]));
  for (const row of facultyLoad) {
    const key = String(row.faculty_id);
    minutesByFaculty.set(key, (minutesByFaculty.get(key) || 0) + minutesBetween(row.start_time, row.end_time));
  }

  // One class per subject: the section of the subject's year level.
  const classes = [];
  let alreadyScheduled = 0;
  let noYearLevel = 0;
  for (const subject of subjects) {
    const yearLevel = Number(subject.year_level);
    if (!YEAR_LEVELS.includes(yearLevel)) {
      noYearLevel += 1;
      continue;
    }
    const section = sectionName(program, yearLevel);
    if (scheduledKeys.has(`${subject.id}::${section.toLowerCase()}`)) {
      alreadyScheduled += 1;
      continue;
    }
    classes.push({ subject, section });
  }

  // A subject's lecture and lab parts share a code; keep them with one teacher.
  const durationOf = (subject) => (Number(subject.hours) > 0 ? Number(subject.hours) * 60 : 90);
  const bundles = new Map();
  for (const item of classes) {
    const key = `${item.subject.code}::${item.section}`;
    if (!bundles.has(key)) bundles.set(key, []);
    bundles.get(key).push(item);
  }
  const bundleMinutes = (bundle) => bundle.reduce((total, item) => total + durationOf(item.subject), 0);

  // Balance loads: biggest bundles first, each to the faculty member with the fewest minutes.
  const assignments = new Map(faculty.map((member) => [String(member.user_id), { faculty: member, classes: [] }]));
  for (const bundle of [...bundles.values()].sort((left, right) => bundleMinutes(right) - bundleMinutes(left))) {
    const [facultyId] = [...minutesByFaculty.entries()].sort((left, right) => left[1] - right[1] || Number(left[0]) - Number(right[0]))[0];
    assignments.get(facultyId).classes.push(...bundle);
    minutesByFaculty.set(facultyId, minutesByFaculty.get(facultyId) + bundleMinutes(bundle));
  }

  return {
    program,
    chair: chairs[0],
    missingSections,
    assignments: [...assignments.values()].filter((assignment) => assignment.classes.length > 0),
    classCount: classes.length,
    alreadyScheduled,
    noYearLevel,
  };
}

function printPlan(plans, semester) {
  console.log(`\nPlan (${semester} semester, real subjects only):`);
  for (const plan of plans) {
    console.log(`\n${plan.program.name} - chair ${fullName(plan.chair)} <${plan.chair.email}>`);
    if (plan.missingSections.length > 0) console.log(`  Sections to create: ${plan.missingSections.map((section) => section.name).join(", ")}`);
    console.log(`  Classes to schedule: ${plan.classCount} (already scheduled: ${plan.alreadyScheduled}${plan.noYearLevel ? `, skipped without a year level: ${plan.noYearLevel}` : ""})`);
    for (const { faculty, classes } of plan.assignments) {
      const hours = classes.reduce((total, { subject }) => total + (Number(subject.hours) || 1.5), 0);
      console.log(`  ${fullName(faculty)} (${hours}h): ${classes.map(({ subject, section }) => `${subject.code}${toGeneratorSubject({ subject, section }).classType === "lab" ? " (lab)" : ""} ${section}`).join(", ")}`);
    }
  }
}

// ---------- App API (same calls the generator screen makes) ----------

async function callApp(url, { cookie, body }) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  let data = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  return { response, data };
}

async function logIn(appUrl, email, password) {
  let result;
  try {
    result = await callApp(`${appUrl}/api/auth/login`, { body: { email, password } });
  } catch (error) {
    throw new Error(`Could not reach the app at ${appUrl} (${error.message}). Start it with \`npm run dev\` first.`);
  }
  const { response, data } = result;
  if (!response.ok) throw new Error(`Login failed for ${email}: ${data?.error || response.status}`);
  const cookie = response.headers.getSetCookie().map((header) => header.split(";")[0]).join("; ");
  if (!cookie) throw new Error(`Login for ${email} returned no session cookie`);
  return { cookie, user: data.user };
}

// Same subject payload as AIScheduleGenerator.tsx builds for on-campus subjects.
function toGeneratorSubject({ subject, section }) {
  return {
    subjectId: subject.id,
    code: subject.code,
    name: subject.name,
    requiredEquipmentType: subject.required_equipment_type || null,
    sections: [section],
    classType: (subject.lab_units ?? 0) > 0 && (subject.lecture_units ?? 0) === 0 ? "lab" : "lecture",
    durationMinutes: Number(subject.hours) > 0 ? Number(subject.hours) * 60 : undefined,
  };
}

async function generate(appUrl, cookie, facultyId, classes) {
  const { response, data } = await callApp(`${appUrl}/api/scheduling/ai-generate`, {
    cookie,
    body: { assignments: [{ facultyId: String(facultyId), subjects: classes.map(toGeneratorSubject) }] },
  });
  const recommendations = Array.isArray(data?.recommendations) ? data.recommendations : [];
  if (response.ok) return { recommendation: recommendations[0] || null, data, preflight: false };
  if (response.status === 422) {
    const best = [...recommendations].sort((left, right) => (right.summary?.scheduled || 0) - (left.summary?.scheduled || 0))[0] || null;
    return { recommendation: best, data, preflight: recommendations.length === 0 };
  }
  throw new Error(`ai-generate failed (${response.status}): ${data?.error || "no details"}`);
}

async function saveRow(appUrl, cookie, chairUserId, row) {
  const { response, data } = await callApp(`${appUrl}/api/scheduling`, {
    cookie,
    body: {
      facultyId: row.facultyId,
      subjectId: row.subjectId,
      roomId: row.roomId,
      section: row.section,
      day: row.day,
      startTime: row.startTime,
      endTime: row.endTime,
      units: row.units ?? undefined,
      lectureContactHours: row.lectureContactHours ?? undefined,
      labContactHours: row.labContactHours ?? undefined,
      classSize: row.classSize ?? undefined,
      loadType: row.loadType || "regular",
      createdBy: chairUserId,
      creatorRole: "program_chair",
    },
  });
  return { ok: response.status === 201, status: response.status, error: data?.error };
}

function emptyStats() {
  return { saved: 0, aiPlaced: 0, repaired: 0, saveFailed: 0, waitlisted: 0, unplaced: [] };
}

async function scheduleBatch({ appUrl, session, plan, faculty, classes, stats }) {
  const result = await generate(appUrl, session.cookie, faculty.user_id, classes);
  stats.waitlisted += Number(result.data?.waitlisted) || 0;

  const rows = result.recommendation?.generated || [];
  if (result.recommendation?.summary) {
    stats.aiPlaced += Number(result.recommendation.summary.aiPlaced) || 0;
    stats.repaired += Number(result.recommendation.summary.repaired) || 0;
  }
  for (const row of rows) {
    const saved = await saveRow(appUrl, session.cookie, session.user.id, row);
    if (saved.ok) {
      stats.saved += 1;
      console.log(`    saved  ${row.code} ${row.section} -> ${row.roomName} ${row.day.slice(0, 3)} ${row.startTime}-${row.endTime}`);
    } else {
      stats.saveFailed += 1;
      console.log(`    FAILED ${row.code} ${row.section}: ${saved.status} ${saved.error || ""}`);
    }
  }

  const placedKeys = new Set(rows.map((row) => `${row.subjectId}::${row.section}`));
  const unplaced = Array.isArray(result.data?.unplaced) ? result.data.unplaced : [];
  for (const item of unplaced) {
    if (placedKeys.has(`${item.subjectId}::${item.section}`)) continue;
    stats.unplaced.push({ program: plan.program.name, code: item.code, section: item.section, faculty: fullName(faculty), reason: item.message || item.reason || item.cause || "Could not be placed" });
  }
  return result;
}

async function fill(plans, { appUrl, password }) {
  const sessions = new Map();
  for (const plan of plans) {
    sessions.set(plan.program.departmentId, await logIn(appUrl, plan.chair.email, password));
    console.log(`Logged in as ${plan.chair.email}`);
  }

  // ai-generate matches AI proposals by code + section, so a lecture and lab with
  // the same code go in separate requests (the second sees the first as booked).
  const splitByCode = (classes) => {
    const batches = [];
    for (const item of classes) {
      const key = `${item.subject.code}::${item.section}`;
      let batch = batches.find((candidate) => !candidate.keys.has(key));
      if (!batch) {
        batch = { keys: new Set(), classes: [] };
        batches.push(batch);
      }
      batch.keys.add(key);
      batch.classes.push(item);
    }
    return batches.map((batch) => batch.classes);
  };

  // Take turns across programs so one program cannot take every room first.
  const queue = [];
  const longest = Math.max(0, ...plans.map((plan) => plan.assignments.length));
  for (let index = 0; index < longest; index += 1) {
    for (const plan of plans) {
      const assignment = plan.assignments[index];
      if (!assignment) continue;
      for (const classes of splitByCode(assignment.classes)) queue.push({ plan, faculty: assignment.faculty, classes });
    }
  }

  const statsByProgram = new Map(plans.map((plan) => [plan.program.name, emptyStats()]));
  for (const [position, { plan, faculty, classes }] of queue.entries()) {
    const session = sessions.get(plan.program.departmentId);
    const stats = statsByProgram.get(plan.program.name);
    console.log(`\n[${position + 1}/${queue.length}] ${plan.program.name}: ${fullName(faculty)} - ${classes.length} class(es)`);
    const result = await scheduleBatch({ appUrl, session, plan, faculty, classes, stats });
    if (result.preflight && classes.length > 1) {
      // Rooms cannot hold the whole set; try each class alone so the ones that fit still get a room.
      console.log("    rooms are too full for the whole set; trying each class on its own");
      const retried = new Set(classes.map(({ subject, section }) => `${subject.code}::${section}`));
      stats.unplaced = stats.unplaced.filter((item) => !(item.faculty === fullName(faculty) && retried.has(`${item.code}::${item.section}`)));
      stats.waitlisted -= Number(result.data?.waitlisted) || 0;
      for (const item of classes) await scheduleBatch({ appUrl, session, plan, faculty, classes: [item], stats });
    }
  }
  return statsByProgram;
}

function printReport(plans, statsByProgram) {
  console.log("\n================ Result ================");
  for (const plan of plans) {
    const stats = statsByProgram.get(plan.program.name);
    console.log(`\n${plan.program.name}: ${stats.saved}/${plan.classCount} classes saved (AI-placed ${stats.aiPlaced}, repaired by the constraint checker ${stats.repaired}), ${stats.waitlisted} added to the room waiting list, ${stats.saveFailed} failed to save`);
    for (const item of stats.unplaced) console.log(`  not placed: ${item.code} ${item.section} (${item.faculty}) - ${item.reason}`);
  }
}

async function main() {
  const { confirmed, programs } = parseArguments();
  const { supabaseUrl, serviceRoleKey, password, appUrl, semester } = requireEnvironment();
  await confirmProject(getProjectRef(supabaseUrl));

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const departments = await must(
    supabase.from("departments").select("department_id, name").in("department_id", programs.map((program) => program.departmentId)),
    "Could not verify departments",
  );
  for (const program of programs) {
    const department = departments.find((row) => String(row.department_id) === String(program.departmentId));
    if (!department || department.name !== program.name) {
      throw new Error(`Expected department ${program.departmentId} to be "${program.name}"; nothing was changed.`);
    }
  }

  const plans = [];
  for (const program of programs) plans.push(await loadProgram(supabase, program, semester));
  printPlan(plans, semester);

  if (!confirmed) {
    console.log("\nDry run complete. Re-run with --confirm to create the sections and let the AI scheduler place and save these classes.");
    return;
  }

  const sectionsToCreate = plans.flatMap((plan) => plan.missingSections);
  if (sectionsToCreate.length > 0) {
    await must(supabase.from("sections").insert(sectionsToCreate).select("name"), "Could not create sections");
    console.log(`\nCreated sections: ${sectionsToCreate.map((section) => section.name).join(", ")}`);
  }

  const statsByProgram = await fill(plans, { appUrl, password });
  printReport(plans, statsByProgram);
}

main().catch((error) => {
  console.error(`Fill stopped: ${error.message}`);
  process.exitCode = 1;
});

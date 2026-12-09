import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import bcrypt from "bcryptjs";
import { createClient } from "@supabase/supabase-js";

const BATCH_SIZE = 100;
const PAGE_SIZE = 1000;
const PROGRAMS = [
  { departmentId: 3, name: "Psychology", slug: "psych", code: "PSY" },
  { departmentId: 6, name: "Multimedia Arts", slug: "ma", code: "MA" },
  { departmentId: 7, name: "Communication", slug: "com", code: "COM" },
  { departmentId: 10, name: "Business Administration", slug: "bus", code: "BUS" },
];
const SEMESTERS = ["1st", "2nd", "summer"];
const EMAIL_DOMAIN = "sdca.edu.ph";
// Seeded accounts look like real people, so the phone number is what marks
// them as test data (the cleanup script deletes by this prefix).
const TEST_PHONE_PREFIX = "TEST-PHONE-";
const FIRST_NAMES = [
  "Maria", "Jose", "Juan", "Ana", "Mark", "Angela", "John", "Kristine", "Paolo", "Camille",
  "Miguel", "Patricia", "Carlo", "Bea", "Rafael", "Joanna", "Gabriel", "Nicole", "Antonio", "Sofia",
  "Vincent", "Andrea", "Marco", "Bianca", "Ramon", "Katrina", "Daniel", "Isabel", "Francis", "Clarisse",
  "Adrian", "Jasmine", "Enrique", "Lorraine", "Christian", "Denise", "Ricardo", "Hazel", "Joshua", "Monica",
  "Emmanuel", "Grace", "Leonardo", "Rowena", "Jerome", "Trisha", "Benedict", "Aileen", "Noel", "Erica",
];
const LAST_NAMES = [
  "Santos", "Reyes", "Cruz", "Bautista", "Ocampo", "Garcia", "Mendoza", "Torres", "Tomas", "Andrada",
  "Castillo", "Flores", "Villanueva", "Ramos", "Castro", "Rivera", "Aquino", "Navarro", "Salazar", "Mercado",
  "Domingo", "Gonzales", "Lopez", "Fernandez", "Aguilar", "Pascual", "Soriano", "Manalo", "Tolentino", "Valdez",
  "Gutierrez", "Javier", "Santiago", "Dizon", "Marquez", "Lim", "Tan", "Sy", "Rosales", "Medina",
  "Robles", "Galang", "Panganiban", "Mallari", "Lacson", "Samonte", "Buenaventura", "Evangelista", "Concepcion", "Del Rosario",
];
// Fixed name slots per program so a program's accounts keep the same names
// even if FACULTY_PER_PROGRAM / PENDING_COUNT change between runs.
const NAME_SLOTS_PER_PROGRAM = 601; // chair + up to 500 faculty + up to 100 pending
const AVAILABILITY_DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];

function chunks(values, size = BATCH_SIZE) {
  const result = [];
  for (let index = 0; index < values.length; index += size) {
    result.push(values.slice(index, index + size));
  }
  return result;
}

function readCount(name, fallback, { minimum = 0, maximum = 1000 } = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  }
  return value;
}

function getProjectRef(rawUrl) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL must be a valid Supabase project URL");
  }
  const match = url.hostname.match(/^([a-z0-9-]+)\.supabase\.(?:co|net)$/i);
  if (!match) {
    throw new Error("Cannot safely identify the project ref from NEXT_PUBLIC_SUPABASE_URL");
  }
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

function requireEnvironment() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const password = process.env.TEST_ACCOUNT_PASSWORD;
  if (!supabaseUrl) throw new Error("NEXT_PUBLIC_SUPABASE_URL is required");
  if (!serviceRoleKey) throw new Error("SUPABASE_SERVICE_ROLE_KEY is required");
  if (!password) throw new Error("TEST_ACCOUNT_PASSWORD is required");
  if (
    password.length < 16
    || !/[a-z]/.test(password)
    || !/[A-Z]/.test(password)
    || !/\d/.test(password)
    || !/[^A-Za-z0-9]/.test(password)
  ) {
    throw new Error("TEST_ACCOUNT_PASSWORD must be at least 16 characters and include an uppercase letter, a lowercase letter, a number, and a symbol");
  }
  return { supabaseUrl, serviceRoleKey, password };
}

async function fetchByValues(supabase, table, columns, column, values) {
  const rows = [];
  for (const valueChunk of chunks(values)) {
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { data, error } = await supabase
        .from(table)
        .select(columns)
        .in(column, valueChunk)
        .range(offset, offset + PAGE_SIZE - 1);
      if (error) throw new Error(`Could not read ${table}: ${error.message}`);
      rows.push(...(data || []));
      if (!data || data.length < PAGE_SIZE) break;
    }
  }
  return rows;
}

async function insertBatches(supabase, table, rows, returning = null) {
  const inserted = [];
  for (const batch of chunks(rows)) {
    let query = supabase.from(table).insert(batch);
    if (returning) query = query.select(returning);
    const { data, error } = await query;
    if (error) throw new Error(`Could not insert ${table}: ${error.message}`);
    if (data) inserted.push(...data);
  }
  return inserted;
}

function emailPart(name) {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z]/g, "");
}

// 50 x 50 names give 2,500 distinct pairs. Each mixing round below can be
// undone, so every slot under 2,500 gets its own pair (names never repeat),
// while neighbouring slots and programs still get varied first and last names.
function nameForSlot(slot) {
  const size = FIRST_NAMES.length; // === LAST_NAMES.length
  let first = slot % size;
  let last = Math.floor(slot / size) % size;
  for (let round = 0; round < 3; round += 1) {
    first = (first + last * 7 + 3) % size;
    last = (last + first * 11 + 5) % size;
  }
  return { firstName: FIRST_NAMES[first], lastName: LAST_NAMES[last] };
}

function makeAccounts(counts) {
  const accounts = [];
  const usedEmails = new Set();
  const addAccount = (account, slot) => {
    const { firstName, lastName } = nameForSlot(slot);
    const base = `${emailPart(firstName)}.${emailPart(lastName)}`;
    let email = `${base}@${EMAIL_DOMAIN}`;
    for (let n = 2; usedEmails.has(email); n += 1) email = `${base}${n}@${EMAIL_DOMAIN}`;
    usedEmails.add(email);
    accounts.push({ ...account, email, firstName, lastName });
  };

  PROGRAMS.forEach((program, programIndex) => {
    const base = programIndex * NAME_SLOTS_PER_PROGRAM;
    addAccount({ program, role: "program_chair", kind: "chair", ordinal: 1, state: "active" }, base);
    for (let ordinal = 1; ordinal <= counts.faculty; ordinal += 1) {
      addAccount({ program, role: "faculty", kind: "faculty", ordinal, state: "active" }, base + ordinal);
    }
    for (let ordinal = 1; ordinal <= counts.pending; ordinal += 1) {
      addAccount({ program, role: "faculty", kind: "pending", ordinal, state: "pending" }, base + 500 + ordinal);
    }
  });
  return accounts;
}

function toProfileRow(account, authUserId, passwordHash) {
  const employeeToken = authUserId.replace(/-/g, "").slice(0, 8).toUpperCase();
  const accountLabel = `${account.program.code}-${account.kind}-${String(account.ordinal).padStart(2, "0")}`;
  return {
    supabase_id: authUserId,
    employee_no: `FAC-${employeeToken}`,
    rfid_card_uid: null,
    first_name: account.firstName,
    middle_name: null,
    last_name: account.lastName,
    email: account.email,
    password_hash: passwordHash,
    role: account.role,
    department_id: account.program.departmentId,
    phone_number: `${TEST_PHONE_PREFIX}${accountLabel}`,
    status: account.state === "active" ? "active" : "inactive",
    approval_status: account.state === "active" ? "approved" : "pending",
    status_of_appointment: "full-time",
  };
}

async function provisionAccounts(supabase, accounts, password) {
  const existingRows = await fetchByValues(
    supabase,
    "users",
    "user_id, supabase_id, email, phone_number, role, department_id",
    "email",
    accounts.map((account) => account.email),
  );
  const existingByEmail = new Map(existingRows.map((row) => [row.email.toLowerCase(), row]));
  const newAccounts = [];
  const profileRows = [];
  const createdAuthIds = [];
  const passwordHash = await bcrypt.hash(password, 12);

  try {
    for (const account of accounts) {
      const existing = existingByEmail.get(account.email);
      if (existing) {
        if (
          !existing.phone_number?.startsWith(TEST_PHONE_PREFIX)
          || String(existing.department_id) !== String(account.program.departmentId)
          || existing.role !== account.role
          || !existing.supabase_id
        ) {
          throw new Error(`Existing profile ${account.email} does not match the expected test marker and department; refusing to modify it.`);
        }
        account.supabaseId = existing.supabase_id;
        account.userId = existing.user_id;
        account.existed = true;
        continue;
      }

      const { data, error } = await supabase.auth.admin.createUser({
        email: account.email,
        password,
        email_confirm: true,
        user_metadata: {
          first_name: account.firstName,
          middle_name: null,
          last_name: account.lastName,
          role: account.role,
          seeded_test_account: true,
        },
      });
      if (error || !data?.user?.id) {
        throw new Error(`Could not create Auth user ${account.email}: ${error?.message || "Auth returned no user id"}`);
      }

      account.supabaseId = data.user.id;
      account.existed = false;
      createdAuthIds.push(data.user.id);
      newAccounts.push(account);
      profileRows.push(toProfileRow(account, data.user.id, passwordHash));
    }

    for (const batch of chunks(profileRows)) {
      const { data, error } = await supabase
        .from("users")
        .insert(batch)
        .select("user_id, supabase_id, email");
      if (error) throw new Error(`Could not insert public.users: ${error.message}`);
      for (const row of data || []) {
        const account = newAccounts.find((item) => item.email === row.email);
        if (!account) throw new Error(`Inserted profile ${row.email} could not be matched to its Auth user`);
        account.userId = row.user_id;
      }
    }

    const unlinked = newAccounts.filter((account) => account.userId == null);
    if (unlinked.length > 0) {
      throw new Error(`Could not confirm public.users rows for: ${unlinked.map((account) => account.email).join(", ")}`);
    }
  } catch (error) {
    if (createdAuthIds.length > 0) {
      const { error: profileDeleteError } = await supabase
        .from("users")
        .delete()
        .in("supabase_id", createdAuthIds);
      if (profileDeleteError) {
        console.error(`Rollback could not remove newly inserted public.users rows: ${profileDeleteError.message}`);
        console.error(`Auth users were retained to avoid breaking possible profile links: ${createdAuthIds.join(", ")}`);
        throw error;
      }
      for (const authUserId of createdAuthIds) {
        const { error: authDeleteError } = await supabase.auth.admin.deleteUser(authUserId);
        if (authDeleteError) console.error(`Rollback could not delete Auth user ${authUserId}: ${authDeleteError.message}`);
      }
    }
    throw error;
  }

  // Accounts from an earlier run keep whatever password that run used; reset
  // them so every seeded account shares TEST_ACCOUNT_PASSWORD.
  const existingAccounts = accounts.filter((account) => account.existed);
  for (const account of existingAccounts) {
    const { error } = await supabase.auth.admin.updateUserById(account.supabaseId, { password });
    if (error) throw new Error(`Could not reset the password of ${account.email}: ${error.message}`);
  }
  for (const idChunk of chunks(existingAccounts.map((account) => account.supabaseId))) {
    const { error } = await supabase
      .from("users")
      .update({ password_hash: passwordHash })
      .in("supabase_id", idChunk)
      .like("phone_number", `${TEST_PHONE_PREFIX}%`);
    if (error) throw new Error(`Could not update public.users password hashes: ${error.message}`);
  }

  return {
    accounts,
    authCreated: createdAuthIds.length,
    profilesCreated: profileRows.length,
    skipped: existingAccounts.length,
  };
}

function makeSubjects(program, count) {
  return Array.from({ length: count }, (_, index) => {
    const courseNumber = String(101 + index).padStart(3, "0");
    const courseType = index % 4;
    const units = courseType === 2 ? 2 : 3;
    const lectureUnits = courseType === 1 ? 2 : courseType === 2 ? 0 : 3;
    const labUnits = units - lectureUnits;
    return {
      code: `TEST-${program.code}-${courseNumber}`,
      name: `TEST ${program.name} Course ${String(index + 1).padStart(2, "0")}`,
      department_id: program.departmentId,
      units,
      lecture_units: lectureUnits,
      lab_units: labUnits,
      hours: courseType === 1 || courseType === 2 ? 4 : 3,
      year_level: (index % 4) + 1,
      semester: SEMESTERS[Math.floor(index / 4) % SEMESTERS.length],
      required_equipment_type: index % 11 === 0 ? "computer" : index % 17 === 0 ? "networking_tools" : null,
    };
  });
}

function makeSections(program, count) {
  return Array.from({ length: count }, (_, index) => ({
    name: `TEST-${program.code}${index + 1}A`,
    department_id: program.departmentId,
    year_level: index + 1,
  }));
}

function makeAvailability(accounts) {
  return accounts
    .filter((account) => account.role === "faculty")
    .flatMap((account) => AVAILABILITY_DAYS.map((day) => ({
      faculty_id: account.supabaseId,
      day,
      start_time: "08:00:00",
      end_time: "17:00:00",
      delivery_mode: "on-campus",
    })));
}

function identifyMissingByMarker(expectedRows, existingRows, marker, tableName) {
  const existingByMarker = new Map();
  for (const row of existingRows) {
    const key = row[marker];
    if (!existingByMarker.has(key)) existingByMarker.set(key, []);
    existingByMarker.get(key).push(row);
  }

  const missing = [];
  for (const expected of expectedRows) {
    const matches = existingByMarker.get(expected[marker]) || [];
    if (matches.length === 0) {
      missing.push(expected);
      continue;
    }
    if (matches.some((row) => String(row.department_id) !== String(expected.department_id))) {
      throw new Error(`A ${tableName} marker ${expected[marker]} already exists outside its assigned department; refusing to modify it.`);
    }
  }
  return missing;
}

async function seedSubjects(supabase, expectedRows) {
  const existingRows = [];
  for (const codeChunk of chunks(expectedRows.map((row) => row.code))) {
    for (let offset = 0; ; offset += PAGE_SIZE) {
      const { data, error } = await supabase
        .from("subjects")
        .select("code, department_id")
        .in("code", codeChunk)
        .in("department_id", PROGRAMS.map((program) => program.departmentId))
        .range(offset, offset + PAGE_SIZE - 1);
      if (error) throw new Error(`Could not read subjects: ${error.message}`);
      existingRows.push(...(data || []));
      if (!data || data.length < PAGE_SIZE) break;
    }
  }
  const missing = identifyMissingByMarker(expectedRows, existingRows, "code", "subject");
  await insertBatches(supabase, "subjects", missing);
  return { created: missing.length, skipped: expectedRows.length - missing.length };
}

async function seedSections(supabase, expectedRows) {
  const existingRows = await fetchByValues(supabase, "sections", "name, department_id", "name", expectedRows.map((row) => row.name));
  const missing = identifyMissingByMarker(expectedRows, existingRows, "name", "section");
  await insertBatches(supabase, "sections", missing);
  return { created: missing.length, skipped: expectedRows.length - missing.length };
}

function availabilityKey(row) {
  return [
    row.faculty_id,
    row.day,
    String(row.start_time).slice(0, 5),
    String(row.end_time).slice(0, 5),
    row.delivery_mode,
  ].join("|");
}

async function seedAvailability(supabase, expectedRows) {
  const facultyIds = [...new Set(expectedRows.map((row) => row.faculty_id))];
  const existingRows = await fetchByValues(
    supabase,
    "faculty_availability",
    "faculty_id, day, start_time, end_time, delivery_mode",
    "faculty_id",
    facultyIds,
  );
  const existingKeys = new Set(existingRows.map(availabilityKey));
  const missing = expectedRows.filter((row) => !existingKeys.has(availabilityKey(row)));
  await insertBatches(supabase, "faculty_availability", missing);
  return { created: missing.length, skipped: expectedRows.length - missing.length };
}

async function main() {
  const { supabaseUrl, serviceRoleKey, password } = requireEnvironment();
  const counts = {
    faculty: readCount("FACULTY_PER_PROGRAM", 8, { maximum: 500 }),
    pending: readCount("PENDING_COUNT", 2, { maximum: 100 }),
    subjects: readCount("SUBJECTS_PER_PROGRAM", 20, { maximum: 500 }),
    sections: readCount("SECTIONS_PER_PROGRAM", 4, { minimum: 3, maximum: 4 }),
  };
  if (counts.subjects < 1) throw new Error("SUBJECTS_PER_PROGRAM must be at least 1");

  const projectRef = getProjectRef(supabaseUrl);
  await confirmProject(projectRef);

  const supabase = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });

  const { data: departments, error: departmentError } = await supabase
    .from("departments")
    .select("department_id, name")
    .in("department_id", PROGRAMS.map((program) => program.departmentId));
  if (departmentError) throw new Error(`Could not verify target departments: ${departmentError.message}`);
  for (const program of PROGRAMS) {
    const department = (departments || []).find((row) => String(row.department_id) === String(program.departmentId));
    if (!department || department.name !== program.name) {
      throw new Error(`Expected department ${program.departmentId} to be "${program.name}"; no seed rows were inserted.`);
    }
  }

  const accounts = makeAccounts(counts);
  const accountSummary = await provisionAccounts(supabase, accounts, password);
  const subjectRows = PROGRAMS.flatMap((program) => makeSubjects(program, counts.subjects));
  const sectionRows = PROGRAMS.flatMap((program) => makeSections(program, counts.sections));
  const availabilityRows = makeAvailability(accounts);

  const subjectSummary = await seedSubjects(supabase, subjectRows);
  const sectionSummary = await seedSections(supabase, sectionRows);
  const availabilitySummary = await seedAvailability(supabase, availabilityRows);

  console.log("\nSeed summary:");
  console.log(`Auth users: ${accountSummary.authCreated} created, ${accountSummary.skipped} already present (password reset)`);
  console.log(`public.users: ${accountSummary.profilesCreated} created, ${accountSummary.skipped} already present`);
  console.log(`subjects: ${subjectSummary.created} created, ${subjectSummary.skipped} already present`);
  console.log(`sections: ${sectionSummary.created} created, ${sectionSummary.skipped} already present`);
  console.log(`faculty_availability: ${availabilitySummary.created} created, ${availabilitySummary.skipped} already present`);

  console.log("\nTest accounts (all use TEST_ACCOUNT_PASSWORD):");
  for (const account of accounts) {
    const label = account.kind === "chair" ? "program chair" : account.kind === "pending" ? "faculty (pending)" : "faculty";
    console.log(`  ${account.email.padEnd(36)} ${account.firstName} ${account.lastName} - ${account.program.name} ${label}`);
  }
}

main().catch((error) => {
  console.error(`Seed stopped: ${error.message}`);
  process.exitCode = 1;
});

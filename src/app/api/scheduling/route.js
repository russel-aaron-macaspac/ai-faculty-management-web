// route.js
import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { detectScheduleConflicts, generateConflictSuggestions } from "@/lib/scheduling/conflictDetection";
import { getInitialStatusForCreator } from "@/lib/scheduling/approvalWorkflow";
import { hasDepartmentAccess } from "@/lib/scheduling/departmentAccess";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";
import { canUseSectionForSchedule, canUseSubjectForSchedule, presentScheduleSubject } from "@/lib/scheduling/departmentPolicy";
import { loadProgramNamesForConflicts, redactConflictsForActor } from "@/lib/scheduling/conflictRedaction";
import { recordAuditEvent } from "@/lib/auditLog";
import { notifyAllUsers } from "@/lib/notifications";
import { resolveUserDisplayName } from "@/lib/userDisplay";
import { markWaitlistScheduled } from "@/lib/scheduling/waitlistStore";
import { SEMESTER_CHANGED_MESSAGE, resolveReadTerm, resolveWritableTerm, termDbErrorResponse, describeError } from "@/lib/academicTerms";

function normalizeRoomName(value) {
  const name = String(value || "").trim();
  return /^(tba|tbd)(\s*[-: ].*)?$/i.test(name) ? "TBA" : name;
}

/* SELECT fragments for GET */
const BASE_SCHEDULE_SELECT = `
  id,
  faculty_id,
  subject_id,
  room_id,
  day,
  start_time,
  end_time,
  units,
  lecture_contact_hours,
  lab_contact_hours,
  class_size,
  load_type,
  status,
  created_by,
  approved_by,
  approved_at,
  remarks,
  faculty:users!schedules_faculty_id_fkey (
    user_id,
    employee_no,
    supabase_id,
    first_name,
    middle_name,
    last_name,
    email
  ),
  subject:subjects!schedules_subject_id_fkey (
    id,
    code,
    name,
    department_id
  ),
  room:rooms!schedules_room_id_fkey (
    id,
    name,
    capacity
  )
`;

const SCHEDULE_SELECT_WITH_SECTION = `
  id,
  faculty_id,
  section,
  subject_id,
  room_id,
  day,
  start_time,
  end_time,
  units,
  lecture_contact_hours,
  lab_contact_hours,
  class_size,
  load_type,
  status,
  created_by,
  approved_by,
  approved_at,
  remarks,
  faculty:users!schedules_faculty_id_fkey (
    user_id,
    employee_no,
    supabase_id,
    first_name,
    middle_name,
    last_name,
    email
  ),
  subject:subjects!schedules_subject_id_fkey (
    id,
    code,
    name,
    department_id
  ),
  room:rooms!schedules_room_id_fkey (
    id,
    name,
    capacity
  )
`;

const LEGACY_SCHEDULE_SELECT = BASE_SCHEDULE_SELECT
  .replace("  units,\n", "")
  .replace("  lecture_contact_hours,\n", "")
  .replace("  lab_contact_hours,\n", "")
  .replace("  class_size,\n", "");

/* Helpers */
function isMissingSectionColumnError(error) {
  const message = `${error?.message || ""} ${error?.details || ""}`.toLowerCase();
  return message.includes("column") && message.includes("section") && message.includes("does not exist");
}

function looksLikeInteger(value) {
  if (value == null) return false;
  return /^-?\d+$/.test(String(value));
}

function looksLikeUUID(value) {
  if (value == null) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(value));
}

/* Safe candidate search */
async function findUserCandidates(supabase, term, limit = 8) {
  if (!term) return [];
  const t = String(term).trim();
  const orFilter = `first_name.ilike.%${t}%,last_name.ilike.%${t}%,email.ilike.%${t}%,employee_no.ilike.%${t}%`;

  const { data, error } = await supabase
    .from("users")
    .select("user_id, employee_no, supabase_id, first_name, middle_name, last_name, email")
    .or(orFilter)
    .limit(limit);

  if (error) {
    console.error("[FIND USER CANDIDATES ERROR]", error);
    return [];
  }
  return data || [];
}

/* Resolver */
async function resolveUserIdentifier(supabase, identifier) {
  if (!identifier) return { userId: null, userUuid: null, debug: "no identifier provided", candidates: [] };
  const s = String(identifier).trim();

  // numeric user_id
  if (looksLikeInteger(s)) {
    const { data, error } = await supabase
      .from("users")
      .select("user_id, supabase_id, employee_no, first_name, last_name, email")
      .eq("user_id", parseInt(s, 10))
      .maybeSingle();
    if (!error && data) return { userId: data.user_id, userUuid: data.supabase_id ?? null, debug: "matched user_id", candidates: [] };
  }

  // employee_no
  {
    const { data, error } = await supabase
      .from("users")
      .select("user_id, supabase_id, employee_no, first_name, last_name, email")
      .ilike("employee_no", s)
      .maybeSingle();
    if (!error && data) return { userId: data.user_id, userUuid: data.supabase_id ?? null, debug: "matched employee_no", candidates: [] };
  }

  // supabase_id
  if (looksLikeUUID(s)) {
    const { data, error } = await supabase
      .from("users")
      .select("user_id, supabase_id, employee_no, first_name, last_name, email")
      .eq("supabase_id", s)
      .maybeSingle();
    if (!error && data) return { userId: data.user_id, userUuid: data.supabase_id ?? null, debug: "matched supabase_id", candidates: [] };
  }

  // email
  if (s.includes("@")) {
    const { data, error } = await supabase
      .from("users")
      .select("user_id, supabase_id, employee_no, first_name, last_name, email")
      .ilike("email", s)
      .maybeSingle();
    if (!error && data) return { userId: data.user_id, userUuid: data.supabase_id ?? null, debug: "matched email", candidates: [] };
  }

  // exact first + last
  const parts = s.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    const first = parts[0];
    const last = parts[parts.length - 1];
    const { data, error } = await supabase
      .from("users")
      .select("user_id, supabase_id, employee_no, first_name, last_name, email")
      .ilike("first_name", first)
      .ilike("last_name", last)
      .maybeSingle();
    if (!error && data) return { userId: data.user_id, userUuid: data.supabase_id ?? null, debug: "matched first+last", candidates: [] };
  }

  // loose candidates
  const candidates = await findUserCandidates(supabase, s, 8);
  if (candidates && candidates.length === 1) {
    const c = candidates[0];
    return { userId: c.user_id ?? null, userUuid: c.supabase_id ?? null, debug: "single loose match auto-selected", candidates: [] };
  }

  return { userId: null, userUuid: null, debug: "no match", candidates: candidates || [] };
}

/* Normalize HH:MM (returns "HH:MM") */
function normalizeHHMM(t) {
  if (!t) return t;
  const parts = String(t).trim().split(":");
  const hh = (parts[0] || "0").padStart(2, "0");
  const mm = (parts[1] || "00").padStart(2, "0");
  return `${hh}:${mm}`;
}

function isOnlineRoom(roomName) {
  return /\b(online|virtual|remote|tbd|tba)\b/i.test(String(roomName || ""));
}

async function createVirtualRoom(supabase, { name, capacity }) {
  const { data, error } = await supabase
    .from("rooms")
    .insert({
      name: `${name} - ${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      capacity: Math.max(Number(capacity) || 1, 1),
    })
    .select("id")
    .single();

  if (error) throw error;
  return data.id;
}

/* GET handler */
export async function GET(request) {
  try {
    const supabase = createSupabaseAdminClient();
    const { searchParams } = new URL(request.url);
    const facultyId = searchParams.get("facultyId");
    const actor = await getSchedulingActor(request, supabase, { allowedRoles: null });
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });
    // ?termId= selects the semester to show (archived ones stay viewable); default: the active term.
    const termResult = await resolveReadTerm(supabase, searchParams.get("termId"));
    if (termResult.error) return NextResponse.json({ error: termResult.error }, { status: termResult.status });
    const { term } = termResult;
    if (!term) return NextResponse.json({ data: [], term: null });
    const isAdmin = actor.role === "admin" || actor.normalizedRole === "registrar";
    let allowedFacultyIds = null;
    if (actor.role === "program_chair") {
      const { data: departmentFaculty, error: departmentError } = await supabase
        .from("users")
        .select("user_id")
        .eq("department_id", actor.departmentId)
        .in("role", ["faculty", "program_chair", "dean"]);
      if (departmentError) throw departmentError;
      allowedFacultyIds = (departmentFaculty || []).map((faculty) => faculty.user_id);
    } else if (!isAdmin && facultyId) {
      if (String(facultyId) !== String(actor.user.user_id)) {
        return NextResponse.json({ error: "You can only view your own schedules" }, { status: 403 });
      }
      allowedFacultyIds = [actor.user.user_id];
    } else if (!isAdmin) {
      allowedFacultyIds = [];
    }

    if (allowedFacultyIds && allowedFacultyIds.length === 0) {
      return NextResponse.json({ data: [], term });
    }

    const applyReadScope = (query) => {
      let scopedQuery = query.eq("term_id", term.id);
      if (facultyId) scopedQuery = scopedQuery.eq("faculty_id", facultyId);
      if (allowedFacultyIds) scopedQuery = scopedQuery.in("faculty_id", allowedFacultyIds);
      return scopedQuery;
    };

    const orderedQuery = supabase
      .from("schedules")
      .select(SCHEDULE_SELECT_WITH_SECTION)
      .order("day", { ascending: true })
      .order("start_time", { ascending: true });
    let { data, error } = await applyReadScope(orderedQuery);

    if (error) {
      const fallbackQuery = supabase
        .from("schedules")
        .select(BASE_SCHEDULE_SELECT)
        .order("day", { ascending: true })
        .order("start_time", { ascending: true });
      const fallbackResponse = await applyReadScope(fallbackQuery);
      data = fallbackResponse.data;
      error = fallbackResponse.error;

      if (error) {
        const legacyQuery = supabase
          .from("schedules")
          .select(LEGACY_SCHEDULE_SELECT)
          .order("day", { ascending: true })
          .order("start_time", { ascending: true });
        const legacyResponse = await applyReadScope(legacyQuery);
        data = legacyResponse.data;
        error = legacyResponse.error;
      }
    }

    if (error) {
      console.error(`[SCHEDULING GET ERROR]: ${describeError(error)}`, error);
      return NextResponse.json(
        { error: "Failed to fetch schedules", details: error.message ?? String(error) },
        { status: 500 }
      );
    }

    const formatted = (data || []).map((row) => {
      const facultyName = row.faculty
        ? [row.faculty.first_name, row.faculty.middle_name, row.faculty.last_name].filter(Boolean).join(" ")
        : "Unknown";
      const subject = presentScheduleSubject(actor, row.subject_id, row.subject);

      return {
        id: row.id,
        facultyId: String(row.faculty_id),
        section: row.section ?? null,
        subjectId: row.subject_id,
        roomId: row.room_id,
        day: row.day,
        startTime: String(row.start_time).slice(0, 5),
        endTime: String(row.end_time).slice(0, 5),
        units: row.units ?? null,
        lectureContactHours: row.lecture_contact_hours ?? null,
        labContactHours: row.lab_contact_hours ?? null,
        classSize: row.class_size ?? null,
        loadType: row.load_type ?? 'regular',
        status: row.status,
        createdBy: row.created_by,
        approvedBy: row.approved_by,
        approvedAt: row.approved_at,
        remarks: row.remarks,
        facultyName,
        subject,
        room: row.room ? { ...row.room, name: normalizeRoomName(row.room.name) } : row.room,
        employeeName: facultyName,
        dayOfWeek: row.day,
        subjectOrRole: subject.name || "",
        type: "class",
      };
    });

    return NextResponse.json({ data: formatted, term });
  } catch (err) {
    console.error(`[SCHEDULING GET ERROR]: ${describeError(err)}`, err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

/* POST handler */
export async function POST(request) {
  try {
    const body = await request.json();
    const { facultyId, section, subjectId, roomId, day, startTime, endTime, units, lectureContactHours, labContactHours, classSize, loadType, createdBy } = body;

    if (!facultyId || !subjectId || !roomId || !day || !startTime || !endTime || !createdBy) {
      return NextResponse.json(
        { error: "facultyId, subjectId, roomId, day, startTime, endTime, and createdBy are required" },
        { status: 400 }
      );
    }

    if (!['regular', 'overload'].includes(loadType)) {
      return NextResponse.json({ error: "loadType must be regular or overload" }, { status: 400 });
    }

    // Normalize times to HH:MM
    const normalizedStart = normalizeHHMM(startTime);
    const normalizedEnd = normalizeHHMM(endTime);

    if (normalizedStart >= normalizedEnd) {
      return NextResponse.json({ error: "startTime must be before endTime" }, { status: 400 });
    }

    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase);
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });
    const creatorRole = actor.role;

    // The class goes to the semester the user is working in (body.termId; default: the active term).
    // Upcoming semesters can be planned ahead; archived ones are read-only. A termId that has been
    // archived since the page loaded (e.g. a rollover during generation) means the user must re-run.
    const termResult = await resolveWritableTerm(supabase, body.termId, {
      staleMessage: body.termId ? SEMESTER_CHANGED_MESSAGE : undefined,
    });
    if (termResult.error) {
      return NextResponse.json({ error: termResult.error, code: "SEMESTER_CHANGED" }, { status: termResult.status });
    }
    const { term } = termResult;

    console.info("[SCHEDULING POST] raw facultyId:", facultyId, "createdBy:", createdBy);

    let resolvedFaculty = { userId: null, userUuid: null, debug: null, candidates: [] };
    if (looksLikeUUID(facultyId)) {
      const { data: byUuid, error: uuidErr } = await supabase
        .from("users")
        .select("user_id, supabase_id, employee_no, first_name, middle_name, last_name, email")
        .eq("supabase_id", facultyId)
        .maybeSingle();
      if (!uuidErr && byUuid) {
        resolvedFaculty = { userId: byUuid.user_id, userUuid: byUuid.supabase_id, debug: "matched supabase_id direct", candidates: [] };
      }
    }
    if (!resolvedFaculty.userId && !resolvedFaculty.userUuid) {
      resolvedFaculty = await resolveUserIdentifier(supabase, facultyId);
    }

    if (!resolvedFaculty.userId && resolvedFaculty.userUuid && looksLikeUUID(resolvedFaculty.userUuid)) {
      const { data: byUuid, error: uuidErr } = await supabase
        .from("users")
        .select("user_id, supabase_id")
        .eq("supabase_id", resolvedFaculty.userUuid)
        .maybeSingle();
      if (!uuidErr && byUuid) resolvedFaculty.userId = byUuid.user_id;
    }

    if (!resolvedFaculty.userId && !resolvedFaculty.userUuid) {
      const candidates = resolvedFaculty.candidates && resolvedFaculty.candidates.length ? resolvedFaculty.candidates : await findUserCandidates(supabase, facultyId, 8);
      return NextResponse.json(
        {
          error: "Faculty not found",
          debug: resolvedFaculty.debug,
          received: facultyId,
          candidates: candidates.map((c) => ({
            user_id: c.user_id,
            employee_no: c.employee_no,
            supabase_id: c.supabase_id,
            name: [c.first_name, c.middle_name, c.last_name].filter(Boolean).join(" "),
            email: c.email,
          })),
        },
        { status: 400 }
      );
    }

    const resolvedCreator = {
      userId: actor.user.user_id,
      userUuid: actor.user.supabase_id ?? null,
      debug: "authenticated session",
      candidates: [],
    };
    const scope = {
      isAdmin: actor.isAdmin,
      departmentId: actor.departmentId,
      actor: actor.user,
    };

    const { data: targetFaculty, error: targetFacultyError } = await supabase
      .from("users")
      .select("user_id, department_id, role")
      .eq("user_id", resolvedFaculty.userId)
      .maybeSingle();
    if (targetFacultyError || !targetFaculty) {
      return NextResponse.json({ error: "Faculty not found" }, { status: 404 });
    }
    if (!hasDepartmentAccess(scope, targetFaculty.department_id)) {
      return NextResponse.json({ error: "You can only load schedules for your department" }, { status: 403 });
    }

    if (actor.role === "program_chair") {
      const { data: subject, error: subjectError } = await supabase
        .from("subjects")
        .select("id, department_id")
        .eq("id", subjectId)
        .maybeSingle();
      if (subjectError) throw subjectError;
      if (!subject || !canUseSubjectForSchedule(actor, subject.department_id, subjectId)) {
        return NextResponse.json({ error: "Subject is not available in your department" }, { status: 403 });
      }

      if (section && String(section).trim()) {
        const { data: departmentSections, error: sectionError } = await supabase
          .from("sections")
          .select("name")
          .eq("department_id", actor.departmentId);
        if (sectionError) throw sectionError;
        if (!canUseSectionForSchedule(actor, String(section), (departmentSections || []).map((row) => row.name || ""))) {
          return NextResponse.json({ error: "Section is not available in your department" }, { status: 403 });
        }
      }
    }

    console.info("[SCHEDULING POST] resolvedFaculty:", resolvedFaculty);
    console.info("[SCHEDULING POST] resolvedCreator:", resolvedCreator);

    const { data: selectedRoomRecord, error: roomError } = await supabase
      .from("rooms")
      .select("name")
      .eq("id", roomId)
      .maybeSingle();

    const selectedRoom = roomId === "online" ? { name: "Online" } : selectedRoomRecord;
    if (roomError || !selectedRoom) {
      return NextResponse.json({ error: "Room not found" }, { status: 400 });
    }

    let storedRoomId = roomId;
    let conflictResult = { hasConflict: false };
    try {
      conflictResult = await detectScheduleConflicts(supabase, {
        userId: resolvedFaculty.userId ?? null,
        userUuid: resolvedFaculty.userUuid ?? null,
        roomId,
        day,
        startTime: normalizedStart,
        endTime: normalizedEnd,
        termId: term.id,
      });
    } catch (confErr) {
      console.error("[CONFLICT DETECTION ERROR]", confErr);
      return NextResponse.json({ error: "Conflict detection failed", details: String(confErr) }, { status: 500 });
    }

    if (conflictResult.hasConflict) {
      console.info("[SCHEDULING POST] conflict result:", {
        conflictType: conflictResult.conflict_type,
        conflicts: conflictResult.conflicts?.map((conflict) => ({
          type: conflict.conflict_type,
          count: conflict.details?.length ?? 0,
          details: conflict.conflict_type === "availability" ? conflict.details : undefined,
        })),
      });
      const suggestions = await generateConflictSuggestions(supabase, {
        userId: resolvedFaculty.userId ?? null,
        userUuid: resolvedFaculty.userUuid ?? null,
        day,
        startTime: normalizedStart,
        endTime: normalizedEnd,
        termId: term.id,
      });

      return NextResponse.json(
        {
          error: "Schedule conflict detected",
          conflict_type: conflictResult.conflict_type,
          conflicts: redactConflictsForActor(
            actor,
            conflictResult.conflicts,
            await loadProgramNamesForConflicts(supabase, actor, conflictResult.conflicts),
          ),
          suggestions,
        },
        { status: 409 }
      );
    }

    if (isOnlineRoom(selectedRoom.name)) {
      storedRoomId = await createVirtualRoom(supabase, {
        name: selectedRoom.name,
        capacity: classSize,
      });
    }

    const insertPayload = {
      faculty_id: resolvedFaculty.userId ?? undefined,
      subject_id: subjectId,
      room_id: storedRoomId,
      day,
      start_time: normalizedStart,
      end_time: normalizedEnd,
      units: units ?? null,
      lecture_contact_hours: lectureContactHours ?? null,
      lab_contact_hours: labContactHours ?? null,
      class_size: classSize ?? null,
      load_type: loadType,
      status: getInitialStatusForCreator(creatorRole),
      created_by: resolvedCreator.userId ?? undefined,
      term_id: Number(term.id),
      ...(section ? { section } : {}),
    };

    if (resolvedFaculty.userUuid && looksLikeUUID(resolvedFaculty.userUuid)) {
      insertPayload.faculty_id_uuid = resolvedFaculty.userUuid;
    }

    Object.keys(insertPayload).forEach((k) => {
      if (insertPayload[k] === undefined) delete insertPayload[k];
    });

    console.info("[SCHEDULING POST] insertPayload:", insertPayload);

    let { data: inserted, error: insertError } = await supabase
      .from("schedules")
      .insert(insertPayload)
      .select("id")
      .maybeSingle();

    if (insertError && section && isMissingSectionColumnError(insertError)) {
      const fallbackPayload = { ...insertPayload };
      delete fallbackPayload.section;

      console.info("[SCHEDULING POST] retrying insert without section:", fallbackPayload);

      const fallbackInsert = await supabase
        .from("schedules")
        .insert(fallbackPayload)
        .select("id")
        .maybeSingle();

      inserted = fallbackInsert.data;
      insertError = fallbackInsert.error;
    }

    const termError = insertError ? termDbErrorResponse(insertError, { archivedMessage: SEMESTER_CHANGED_MESSAGE }) : null;
    if (termError) {
      return NextResponse.json({ error: termError.error, code: "SEMESTER_CHANGED" }, { status: termError.status });
    }

    if (insertError) {
      console.error("[SCHEDULING POST ERROR]", insertError);
      console.error("[SCHEDULING POST PAYLOAD]", insertPayload);
      return NextResponse.json({ error: "Failed to create schedule", details: insertError.message }, { status: 500 });
    }

    if (!inserted) {
      console.error("[SCHEDULING POST ERROR] No row returned after insert");
      return NextResponse.json({ error: "Schedule insert returned no data" }, { status: 500 });
    }

    // The class has a room now, so it no longer waits on the room waiting list.
    await markWaitlistScheduled(supabase, { subjectId, section, termId: term.id });

    await recordAuditEvent(supabase, {
      actorName: body.createdByName,
      actorRole: creatorRole,
      category: "Schedule",
      action: "generated",
      target: `Schedule #${inserted.id}`,
      details: `${day} ${normalizedStart}-${normalizedEnd}`,
    });
    const facultyDisplayName = await resolveUserDisplayName(supabase, resolvedFaculty.userId);
    await notifyAllUsers(supabase, {
      title: "Schedule created",
      message: `A new schedule was created for ${facultyDisplayName}.`,
      type: "schedule_created",
      relatedId: String(inserted.id),
    });

    return NextResponse.json({ message: "Schedule created", id: inserted.id, termId: term.id }, { status: 201 });
  } catch (err) {
    console.error("[SCHEDULING POST ERROR]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

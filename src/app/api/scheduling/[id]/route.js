import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { detectScheduleConflicts, generateConflictSuggestions } from "@/lib/scheduling/conflictDetection";
import { getInitialStatusForCreator } from "@/lib/scheduling/approvalWorkflow";
import { hasDepartmentAccess } from "@/lib/scheduling/departmentAccess";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";
import { canUseSectionForSchedule, canUseSubjectForSchedule } from "@/lib/scheduling/departmentPolicy";
import { loadProgramNamesForConflicts, redactConflictsForActor } from "@/lib/scheduling/conflictRedaction";
import { notifyAllUsers } from "@/lib/notifications";
import { assertScheduleWritable, termDbErrorResponse } from "@/lib/academicTerms";

function isMissingSectionColumnError(error) {
  const message = `${error?.message || ""} ${error?.details || ""}`.toLowerCase();
  return message.includes("column") && message.includes("section") && message.includes("does not exist");
}

function normalizeHHMM(value) {
  if (!value) return value;

  const parts = String(value).trim().split(":");
  const hours = (parts[0] || "0").padStart(2, "0");
  const minutes = (parts[1] || "00").padStart(2, "0");

  return `${hours}:${minutes}`;
}

function isOnlineRoom(roomName) {
  return /\b(online|virtual|remote|tbd|tba)\b/i.test(String(roomName || ""));
}

function formatScheduleChanges(previous, next) {
  const fields = [
    ["faculty_id", "faculty", next.faculty_id],
    ["subject_id", "subject", next.subject_id],
    ["room_id", "room", next.room_id],
    ["section", "section", next.section],
    ["day", "day", next.day],
    ["start_time", "start time", next.start_time],
    ["end_time", "end time", next.end_time],
    ["units", "units", next.units],
    ["lecture_contact_hours", "lecture contact hours", next.lecture_contact_hours],
    ["lab_contact_hours", "lab contact hours", next.lab_contact_hours],
    ["class_size", "class size", next.class_size],
    ["load_type", "load type", next.load_type],
  ];

  return fields
    .filter(([field]) => String(previous[field] ?? "") !== String(next[field] ?? ""))
    .map(([, label, value]) => `${label}: ${value ?? "none"}`)
    .join("; ");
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

async function fetchScheduleById(supabase, id) {
  const { data, error } = await supabase
    .from("schedules")
    .select("id, faculty_id, subject_id, room_id, section, day, start_time, end_time, status, created_by")
    .eq("id", id)
    .single();

  return { data, error };
}

export async function PUT(request, { params }) {
  try {
    const { id } = await params;
    const body = await request.json();
    const { facultyId, subjectId, roomId, section, day, startTime, endTime, units, lectureContactHours, labContactHours, classSize, loadType } = body;

    if (!facultyId || !subjectId || !roomId || !day || !startTime || !endTime) {
      return NextResponse.json(
        { error: "facultyId, subjectId, roomId, day, startTime, and endTime are required" },
        { status: 400 }
      );
    }

    if (!['regular', 'overload'].includes(loadType)) {
      return NextResponse.json({ error: "loadType must be regular or overload" }, { status: 400 });
    }

    const normalizedStart = normalizeHHMM(startTime);
    const normalizedEnd = normalizeHHMM(endTime);

    if (normalizedStart >= normalizedEnd) {
      return NextResponse.json({ error: "startTime must be before endTime" }, { status: 400 });
    }

    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase);
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });
    const { data: schedule, error: fetchError } = await fetchScheduleById(supabase, id);

    if (fetchError || !schedule) {
      return NextResponse.json({ error: "Schedule not found" }, { status: 404 });
    }

    // Classes in an archived semester are read-only; the conflict check stays within the class's own term.
    const scheduleTerm = await assertScheduleWritable(supabase, id);
    if (scheduleTerm.error) return NextResponse.json({ error: scheduleTerm.error }, { status: scheduleTerm.status });

    if (schedule.status === "approved") {
      return NextResponse.json({ error: "Approved schedules cannot be edited" }, { status: 409 });
    }

    const { data: currentFaculty, error: currentFacultyError } = await supabase
      .from("users")
      .select("department_id")
      .eq("user_id", schedule.faculty_id)
      .maybeSingle();
    if (currentFacultyError || !currentFaculty) {
      return NextResponse.json({ error: "Current faculty member not found" }, { status: 404 });
    }
    if (!hasDepartmentAccess(actor, currentFaculty.department_id)) {
      return NextResponse.json({ error: "You can only edit schedules for faculty in your department" }, { status: 403 });
    }

    const { data: targetFaculty, error: targetFacultyError } = await supabase
      .from("users")
      .select("department_id")
      .eq("user_id", facultyId)
      .maybeSingle();
    if (targetFacultyError || !targetFaculty) {
      return NextResponse.json({ error: "Faculty not found" }, { status: 404 });
    }
    if (!hasDepartmentAccess(actor, targetFaculty.department_id)) {
      return NextResponse.json({ error: "You can only manage schedules for your department" }, { status: 403 });
    }

    if (actor.role === "program_chair") {
      const { data: subject, error: subjectError } = await supabase
        .from("subjects")
        .select("id, department_id")
        .eq("id", subjectId)
        .maybeSingle();
      if (subjectError) throw subjectError;
      if (!subject || !canUseSubjectForSchedule(actor, subject.department_id, subjectId, schedule.subject_id)) {
        return NextResponse.json({ error: "Subject is not available in your department" }, { status: 403 });
      }

      if (section !== undefined && section !== null && String(section).trim() && section !== schedule.section) {
        const { data: departmentSections, error: sectionError } = await supabase
          .from("sections")
          .select("name")
          .eq("department_id", actor.departmentId);
        if (sectionError) throw sectionError;
        if (!canUseSectionForSchedule(actor, String(section), (departmentSections || []).map((row) => row.name || ""), schedule.section)) {
          return NextResponse.json({ error: "Section is not available in your department" }, { status: 403 });
        }
      }
    }

    const { data: selectedRoom, error: roomError } = await supabase
      .from("rooms")
      .select("name")
      .eq("id", roomId)
      .maybeSingle();

    if (roomError || !selectedRoom) {
      return NextResponse.json({ error: "Room not found" }, { status: 400 });
    }

    const storedRoomId = isOnlineRoom(selectedRoom.name)
      ? await createVirtualRoom(supabase, { name: selectedRoom.name, capacity: classSize })
      : roomId;

    let conflictResult;
    try {
      conflictResult = await detectScheduleConflicts(supabase, {
        userId: facultyId,
        roomId,
        day,
        startTime: normalizedStart,
        endTime: normalizedEnd,
        excludeScheduleId: id,
        termId: scheduleTerm.termId,
      });
    } catch (conflictError) {
      console.error("[SCHEDULING UPDATE CONFLICT ERROR]", conflictError);
      return NextResponse.json(
        { error: "Conflict detection failed", details: String(conflictError) },
        { status: 500 }
      );
    }

    if (conflictResult.hasConflict) {
      let suggestions = { suggested_rooms: [], suggested_time_slots: [] };
      try {
        suggestions = await generateConflictSuggestions(supabase, {
          userId: facultyId,
          day,
          startTime: normalizedStart,
          endTime: normalizedEnd,
          termId: scheduleTerm.termId,
        });
      } catch (suggestionError) {
        console.error("[SCHEDULING UPDATE SUGGESTIONS ERROR]", suggestionError);
      }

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

    const updatePayload = {
      faculty_id: facultyId,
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
      approved_by: null,
      approved_at: null,
      remarks: null,
      status: getInitialStatusForCreator(actor.role),
    };

    if (section !== undefined) {
      updatePayload.section = section || null;
    }

    let { error: updateError } = await supabase.from("schedules").update(updatePayload).eq("id", id);

    if (updateError && section !== undefined && isMissingSectionColumnError(updateError)) {
      const fallbackPayload = { ...updatePayload };
      delete fallbackPayload.section;

      const fallbackUpdate = await supabase.from("schedules").update(fallbackPayload).eq("id", id);
      updateError = fallbackUpdate.error;
    }

    const updateTermError = updateError ? termDbErrorResponse(updateError) : null;
    if (updateTermError) return NextResponse.json({ error: updateTermError.error }, { status: updateTermError.status });

    if (updateError) {
      console.error("[SCHEDULING UPDATE ERROR]", updateError);
      return NextResponse.json({ error: "Failed to update schedule" }, { status: 500 });
    }

    const changes = formatScheduleChanges(schedule, updatePayload);
    await notifyAllUsers(supabase, {
      title: "Schedule updated",
      message: `Schedule #${id} was updated${changes ? `. Changes: ${changes}.` : "."}`,
      type: "schedule_updated",
      relatedId: String(id),
    });

    return NextResponse.json({ message: "Schedule updated successfully" });
  } catch (err) {
    console.error("[SCHEDULING UPDATE ERROR]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(request, { params }) {
  try {
    const { id } = await params;
    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase);
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });
    const { data: schedule, error: fetchError } = await fetchScheduleById(supabase, id);

    if (fetchError || !schedule) {
      return NextResponse.json({ error: "Schedule not found" }, { status: 404 });
    }

    const scheduleTerm = await assertScheduleWritable(supabase, id);
    if (scheduleTerm.error) return NextResponse.json({ error: scheduleTerm.error }, { status: scheduleTerm.status });

    if (schedule.status === "approved") {
      return NextResponse.json({ error: "Approved schedules cannot be deleted" }, { status: 409 });
    }

    const { data: targetFaculty, error: targetFacultyError } = await supabase
      .from("users")
      .select("department_id")
      .eq("user_id", schedule.faculty_id)
      .maybeSingle();
    if (targetFacultyError || !targetFaculty) {
      return NextResponse.json({ error: "Faculty not found" }, { status: 404 });
    }
    if (!hasDepartmentAccess(actor, targetFaculty.department_id)) {
      return NextResponse.json({ error: "You can only manage schedules for your department" }, { status: 403 });
    }

    if (actor.role !== "admin" && String(schedule.created_by) !== String(actor.user.user_id)) {
      return NextResponse.json({ error: "You can only delete schedules you created" }, { status: 403 });
    }

    const { error: deleteError } = await supabase.from("schedules").delete().eq("id", id);

    const deleteTermError = deleteError ? termDbErrorResponse(deleteError) : null;
    if (deleteTermError) return NextResponse.json({ error: deleteTermError.error }, { status: deleteTermError.status });

    if (deleteError) {
      console.error("[SCHEDULING DELETE ERROR]", deleteError);
      return NextResponse.json({ error: "Failed to delete schedule" }, { status: 500 });
    }

    await notifyAllUsers(supabase, {
      title: "Schedule deleted",
      message: `Schedule #${id} was deleted.`,
      type: "schedule_deleted",
      relatedId: String(id),
    });

    return NextResponse.json({ message: "Schedule deleted successfully" });
  } catch (err) {
    console.error("[SCHEDULING DELETE ERROR]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}
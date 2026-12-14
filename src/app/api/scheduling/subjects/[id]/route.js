import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";
import { countArchivedTermSchedules, termDbErrorResponse } from "@/lib/academicTerms";
import { canManageDepartmentRow } from "@/lib/scheduling/departmentPolicy";

export async function PUT(request, { params }) {
  try {
    const { id } = await params;
    const body = await request.json();

    const payload = {};
    if (body?.code !== undefined) {
      const code = String(body.code).trim();
      if (!code) {
        return NextResponse.json({ error: "code cannot be empty" }, { status: 400 });
      }
      payload.code = code;
    }

    if (body?.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) {
        return NextResponse.json({ error: "name cannot be empty" }, { status: 400 });
      }
      payload.name = name;
    }

    if (body?.hours !== undefined) {
      const hours = Number(body.hours);
      if (!Number.isFinite(hours) || hours <= 0) {
        return NextResponse.json({ error: "hours must be a positive number" }, { status: 400 });
      }
      payload.hours = hours;
    }

    for (const [inputName, columnName] of [["lectureUnits", "lecture_units"], ["labUnits", "lab_units"]]) {
      if (body?.[inputName] !== undefined) {
        const value = Number(body[inputName]);
        if (!Number.isFinite(value) || value < 0) {
          return NextResponse.json({ error: `${inputName} must be zero or a positive number` }, { status: 400 });
        }
        payload[columnName] = value;
      }
    }

    if (body?.units !== undefined) {
      const units = Number(body.units);
      if (!Number.isFinite(units) || units <= 0) {
        return NextResponse.json({ error: "units must be a positive number" }, { status: 400 });
      }
      payload.units = units;
    }

    if (body?.requiredEquipmentType !== undefined) {
      const value = body.requiredEquipmentType === null || body.requiredEquipmentType === "" ? null : String(body.requiredEquipmentType).trim().toLowerCase();
      if (value !== null && !["computer", "networking_tools"].includes(value)) {
        return NextResponse.json({ error: "requiredEquipmentType must be computer or networking_tools" }, { status: 400 });
      }
      payload.required_equipment_type = value;
    }

    if (Object.keys(payload).length === 0) {
      return NextResponse.json({ error: "No fields provided to update" }, { status: 400 });
    }

    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase);
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });

    const { data: currentSubject, error: currentSubjectError } = await supabase
      .from("subjects")
      .select("id, department_id")
      .eq("id", id)
      .maybeSingle();
    if (currentSubjectError) {
      console.error("[SUBJECTS PUT LOOKUP ERROR]", currentSubjectError);
      return NextResponse.json({ error: "Failed to verify subject ownership" }, { status: 500 });
    }
    if (!currentSubject) return NextResponse.json({ error: "Subject not found" }, { status: 404 });
    if (!canManageDepartmentRow(actor, currentSubject.department_id)) {
      return NextResponse.json({ error: "You can only edit subjects in your department" }, { status: 403 });
    }

    const { data, error } = await supabase
      .from("subjects")
      .update(payload)
      .eq("id", id)
      .select("id, code, name, department_id, units, lecture_units, lab_units, hours, required_equipment_type")
      .single();

    if (error) {
      console.error("[SUBJECTS PUT ERROR]", error);
      return NextResponse.json({ error: "Failed to update subject" }, { status: 500 });
    }

    return NextResponse.json({ message: "Subject updated", data });
  } catch (err) {
    console.error("[SUBJECTS PUT ERROR]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(request, { params }) {
  try {
    const { id } = await params;
    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase);
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });

    const { data: currentSubject, error: currentSubjectError } = await supabase
      .from("subjects")
      .select("id, department_id")
      .eq("id", id)
      .maybeSingle();
    if (currentSubjectError) {
      console.error("[SUBJECTS DELETE LOOKUP ERROR]", currentSubjectError);
      return NextResponse.json({ error: "Failed to verify subject ownership" }, { status: 500 });
    }
    if (!currentSubject) return NextResponse.json({ error: "Subject not found" }, { status: 404 });
    if (!canManageDepartmentRow(actor, currentSubject.department_id)) {
      return NextResponse.json({ error: "You can only delete subjects in your department" }, { status: 403 });
    }

    const { data: curriculumLinks, error: curriculumLinkError } = await supabase
      .from("program_curriculum_subjects")
      .select("curriculum_id")
      .eq("subject_id", id)
      .limit(1);
    if (curriculumLinkError) {
      console.error("[SUBJECTS DELETE CURRICULUM LOOKUP ERROR]", curriculumLinkError);
      return NextResponse.json({ error: "Failed to verify curriculum references" }, { status: 500 });
    }
    if (curriculumLinks?.length) {
      return NextResponse.json(
        { error: "This subject is part of a saved program curriculum, so it can't be deleted." },
        { status: 409 }
      );
    }

    if (!actor.isAdmin) {
      const { data: linkedSchedules, error: linkedScheduleError } = await supabase
        .from("schedules")
        .select("id, faculty:users!schedules_faculty_id_fkey(department_id)")
        .eq("subject_id", id);
      if (linkedScheduleError) {
        console.error("[SUBJECTS DELETE SCHEDULE LOOKUP ERROR]", linkedScheduleError);
        return NextResponse.json({ error: "Failed to verify linked schedules" }, { status: 500 });
      }
      if ((linkedSchedules || []).some((schedule) => String(schedule.faculty?.department_id) !== String(actor.departmentId))) {
        return NextResponse.json({ error: "Subject has schedules linked to another department" }, { status: 409 });
      }
    }

    // Deleting a subject also deletes its classes, which is not allowed for archived semesters.
    if (await countArchivedTermSchedules(supabase, "subject_id", id)) {
      return NextResponse.json(
        { error: "This subject has classes in an archived semester, so it can't be deleted. Archived semesters are kept as history." },
        { status: 409 }
      );
    }

    const { error: scheduleDeleteError } = await supabase.from("schedules").delete().eq("subject_id", id);
    const scheduleDeleteTermError = scheduleDeleteError ? termDbErrorResponse(scheduleDeleteError, {
      archivedMessage: "This subject has classes in an archived semester, so it can't be deleted.",
    }) : null;
    if (scheduleDeleteTermError) return NextResponse.json({ error: scheduleDeleteTermError.error }, { status: scheduleDeleteTermError.status });
    if (scheduleDeleteError) {
      console.error("[SUBJECTS DELETE ERROR] Failed to delete related schedules", scheduleDeleteError);
      return NextResponse.json({ error: "Failed to delete schedules linked to this subject" }, { status: 500 });
    }

    const { error } = await supabase.from("subjects").delete().eq("id", id);
    if (error) {
      console.error("[SUBJECTS DELETE ERROR]", error);
      return NextResponse.json({ error: "Failed to delete subject" }, { status: 500 });
    }

    return NextResponse.json({ message: "Subject deleted" });
  } catch (err) {
    console.error("[SUBJECTS DELETE ERROR]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

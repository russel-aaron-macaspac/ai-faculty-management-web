import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";
import { canManageDepartmentRow } from "@/lib/scheduling/departmentPolicy";
import { isSectionUsedInSchedules } from "@/lib/scheduling/sectionUsage";
import { termDbErrorResponse } from "@/lib/academicTerms";

function isMissingSectionsTableError(error) {
  const message = `${error?.message || ""} ${error?.details || ""}`.toLowerCase();
  return (
    (message.includes("relation") && message.includes("sections") && message.includes("does not exist")) ||
    (message.includes("table") && message.includes("sections") && message.includes("schema cache")) ||
    (message.includes("table") && message.includes("public.sections"))
  );
}

export async function PUT(request, { params }) {
  try {
    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase, { allowedRoles: ["program_chair"] });
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });

    const { id } = await params;
    const body = await request.json();

    const payload = {};
    if (body?.name !== undefined) {
      const name = String(body.name).trim();
      if (!name) {
        return NextResponse.json({ error: "name cannot be empty" }, { status: 400 });
      }
      payload.name = name;
    }

    if (Object.keys(payload).length === 0) {
      return NextResponse.json({ error: "No fields provided to update" }, { status: 400 });
    }

    const { data: currentSection, error: currentSectionError } = await supabase
      .from("sections")
      .select("id, department_id")
      .eq("id", id)
      .maybeSingle();
    if (currentSectionError) {
      if (isMissingSectionsTableError(currentSectionError)) {
        return NextResponse.json(
          { error: "Sections table is not set up yet. Run the SQL migration to enable editing sections." },
          { status: 400 }
        );
      }
      console.error("[SECTIONS PUT LOOKUP ERROR]", currentSectionError);
      return NextResponse.json({ error: "Failed to verify section ownership" }, { status: 500 });
    }
    if (!currentSection) return NextResponse.json({ error: "Section not found" }, { status: 404 });
    if (!canManageDepartmentRow(actor, currentSection.department_id)) {
      return NextResponse.json({ error: "You can only edit sections in your department" }, { status: 403 });
    }

    const { data, error } = await supabase
      .from("sections")
      .update(payload)
      .eq("id", id)
      .select("id, name, department_id")
      .single();

    if (error) {
      if (isMissingSectionsTableError(error)) {
        return NextResponse.json(
          { error: "Sections table is not set up yet. Run the SQL migration to enable editing sections." },
          { status: 400 }
        );
      }

      console.error("[SECTIONS PUT ERROR]", error);
      return NextResponse.json({ error: "Failed to update section" }, { status: 500 });
    }

    return NextResponse.json({ message: "Section updated", data });
  } catch (err) {
    console.error("[SECTIONS PUT ERROR]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function DELETE(request, { params }) {
  try {
    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase, { allowedRoles: ["program_chair"] });
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });

    const { id } = await params;
    const { data: currentSection, error: currentSectionError } = await supabase
      .from("sections")
      .select("id, name, department_id")
      .eq("id", id)
      .maybeSingle();
    if (currentSectionError) {
      if (isMissingSectionsTableError(currentSectionError)) {
        return NextResponse.json(
          { error: "Sections table is not set up yet. Run the SQL migration to enable deleting sections." },
          { status: 400 }
        );
      }
      console.error("[SECTIONS DELETE LOOKUP ERROR]", currentSectionError);
      return NextResponse.json({ error: "Failed to verify section ownership" }, { status: 500 });
    }
    if (!currentSection) return NextResponse.json({ error: "Section not found" }, { status: 404 });
    if (!canManageDepartmentRow(actor, currentSection.department_id)) {
      return NextResponse.json({ error: "You can only delete sections in your department" }, { status: 403 });
    }

    const batchSize = 500;
    let offset = 0;
    let hasMatchingSchedule = false;
    while (!hasMatchingSchedule) {
      const { data: schedules, error: scheduleError } = await supabase
        .from("schedules")
        .select("id, section")
        .not("section", "is", null)
        .order("id", { ascending: true })
        .range(offset, offset + batchSize - 1);
      if (scheduleError) {
        console.error("[SECTIONS DELETE SCHEDULE CHECK ERROR]", scheduleError);
        return NextResponse.json({ error: "Could not verify whether the section is in use" }, { status: 500 });
      }
      if (!Array.isArray(schedules)) {
        console.error("[SECTIONS DELETE SCHEDULE CHECK ERROR] Schedule query returned invalid data");
        return NextResponse.json({ error: "Could not verify whether the section is in use" }, { status: 500 });
      }

      hasMatchingSchedule = isSectionUsedInSchedules(currentSection.name, schedules);
      if (hasMatchingSchedule || schedules.length < batchSize) break;
      offset += batchSize;
    }

    // Classes can also reference the section by id (schedules.section_id, ON DELETE SET NULL).
    // Deleting would clear that link on every class, which archived semesters don't allow.
    if (!hasMatchingSchedule) {
      const { count: linkedCount, error: linkedError } = await supabase
        .from("schedules")
        .select("id", { count: "exact", head: true })
        .eq("section_id", id);
      if (linkedError && linkedError.code !== "42703") {
        console.error("[SECTIONS DELETE SCHEDULE CHECK ERROR]", linkedError);
        return NextResponse.json({ error: "Could not verify whether the section is in use" }, { status: 500 });
      }
      hasMatchingSchedule = Boolean(linkedCount);
    }

    if (hasMatchingSchedule) {
      return NextResponse.json(
        { error: "Cannot delete this section because it is assigned to one or more saved schedules." },
        { status: 409 }
      );
    }

    const { error } = await supabase.from("sections").delete().eq("id", id);
    const termError = error ? termDbErrorResponse(error, {
      archivedMessage: "This section is used by classes in an archived semester, so it can't be deleted.",
    }) : null;
    if (termError) return NextResponse.json({ error: termError.error }, { status: termError.status });
    if (error) {
      if (isMissingSectionsTableError(error)) {
        return NextResponse.json(
          { error: "Sections table is not set up yet. Run the SQL migration to enable deleting sections." },
          { status: 400 }
        );
      }

      console.error("[SECTIONS DELETE ERROR]", error);
      return NextResponse.json({ error: "Failed to delete section" }, { status: 500 });
    }

    return NextResponse.json({ message: "Section deleted" });
  } catch (err) {
    console.error("[SECTIONS DELETE ERROR]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

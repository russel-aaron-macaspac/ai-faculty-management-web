import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";

function isMissingSectionsTableError(error) {
  const message = `${error?.message || ""} ${error?.details || ""}`.toLowerCase();
  return (
    (message.includes("relation") && message.includes("sections") && message.includes("does not exist")) ||
    (message.includes("table") && message.includes("sections") && message.includes("schema cache")) ||
    (message.includes("table") && message.includes("public.sections"))
  );
}

function formatSectionName(name) {
  const value = String(name || "").trim();
  return /^\d[AB]$/i.test(value) ? `BSIT${value.toUpperCase()}` : value;
}

function normalizeRoomName(value) {
  const name = String(value || "").trim();
  return /^(tba|tbd)(\s*[-: ].*)?$/i.test(name) ? "TBA" : name;
}

function isAllocatableRoom(name) {
  return !/\b(tba|tbd|online|virtual|remote)\b/i.test(String(name || ""));
}

const DEFAULT_BSIT_SECTIONS = ["BSIT1A", "BSIT1B", "BSIT2A", "BSIT2B", "BSIT3A", "BSIT3B", "BSIT4A", "BSIT4B"];

export async function GET(request) {
  try {
    const supabase = createSupabaseAdminClient();
    const scope = await getSchedulingActor(request, supabase);
    if (scope.error) return NextResponse.json({ error: scope.error }, { status: scope.status });

    let subjectQuery = supabase
      .from("subjects")
      .select("id, code, name, department_id, year_level, units, lecture_units, lab_units, hours, required_equipment_type")
      .order("code", { ascending: true });
    let sectionQuery = supabase
      .from("sections")
      .select("id, name, department_id, year_level")
      .order("name", { ascending: true });
    if (!scope.isAdmin) {
      subjectQuery = subjectQuery.or(`department_id.eq.${scope.departmentId},department_id.is.null`);
      sectionQuery = sectionQuery.eq("department_id", scope.departmentId);
    }

    const [
      { data: faculties, error: facultyError },
      { data: subjects, error: subjectError },
      { data: rooms, error: roomError },
      { data: sections, error: sectionError },
    ] = await Promise.all([
        supabase
          .from("users")
          .select("user_id, supabase_id, first_name, middle_name, last_name, role, status_of_appointment, department_id")
          .in("role", ["faculty", "program_chair", "dean"])
          .eq("status", "active")
          .order("last_name", { ascending: true }),
        subjectQuery,
        supabase.from("rooms").select("id, name, capacity, equipment_type").order("name", { ascending: true }),
        sectionQuery,
      ]);

    if (facultyError || subjectError || roomError || (sectionError && !isMissingSectionsTableError(sectionError))) {
      console.error("[SCHEDULING META ERROR]", { facultyError, subjectError, roomError, sectionError });
      return NextResponse.json({ error: "Failed to fetch metadata" }, { status: 500 });
    }

    const scopedFaculties = scope.isAdmin
      ? faculties || []
      : (scope.departmentId == null ? [] : (faculties || []).filter((faculty) => String(faculty.department_id) === String(scope.departmentId)));

    let normalizedSections = sections || [];
    if (sectionError && isMissingSectionsTableError(sectionError)) {
      normalizedSections = scope.isAdmin ? [
        { id: "1A", name: "BSIT1A", year_level: 1 },
        { id: "1B", name: "BSIT1B", year_level: 1 },
        { id: "2A", name: "BSIT2A", year_level: 2 },
        { id: "2B", name: "BSIT2B", year_level: 2 },
        { id: "3A", name: "BSIT3A", year_level: 3 },
        { id: "3B", name: "BSIT3B", year_level: 3 },
        { id: "4A", name: "BSIT4A", year_level: 4 },
        { id: "4B", name: "BSIT4B", year_level: 4 },
      ] : [];
    }
    normalizedSections = normalizedSections.map((section) => ({ ...section, name: formatSectionName(section.name) }));
    const existingSectionNames = new Set(normalizedSections.map((section) => section.name.toUpperCase()));
    if (scope.isAdmin) {
      for (const name of DEFAULT_BSIT_SECTIONS) {
        if (!existingSectionNames.has(name)) normalizedSections.push({ id: name, name });
      }
    }

    return NextResponse.json({
      faculties: scopedFaculties
        .map((f) => ({
        // Keep IDs aligned with schedule rows, which store users.user_id in schedules.faculty_id.
        id: String(f.user_id ?? f.supabase_id),
        name: [f.first_name, f.middle_name, f.last_name].filter(Boolean).join(" "),
        role: f.role,
        statusOfAppointment: f.status_of_appointment || null,
        })),
      subjects: subjects || [],
      rooms: (rooms || [])
        .map((room) => ({ ...room, name: normalizeRoomName(room.name) }))
        .filter((room) => isAllocatableRoom(room.name)),
      sections: normalizedSections,
    });
  } catch (err) {
    console.error("[SCHEDULING META ERROR]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

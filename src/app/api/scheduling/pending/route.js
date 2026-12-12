import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";
import { compareTerms } from "@/lib/academicTermRules";
import { listTerms } from "@/lib/academicTerms";

const PENDING_SELECT_BASE = `
        id,
        term_id,
        faculty_id,
        subject_id,
        room_id,
        day,
        start_time,
        end_time,
        status,
        created_by,
        remarks,
        faculty:users!schedules_faculty_id_fkey (
          user_id,
          first_name,
          middle_name,
          last_name
        ),
        subject:subjects!schedules_subject_id_fkey (
          id,
          code,
          name
        ),
        room:rooms!schedules_room_id_fkey (
          id,
          name
        )
      `;

const PENDING_SELECT_WITH_SECTION = `
        id,
        term_id,
        faculty_id,
        section,
        subject_id,
        room_id,
        day,
        start_time,
        end_time,
        status,
        created_by,
        remarks,
        faculty:users!schedules_faculty_id_fkey (
          user_id,
          first_name,
          middle_name,
          last_name
        ),
        subject:subjects!schedules_subject_id_fkey (
          id,
          code,
          name
        ),
        room:rooms!schedules_room_id_fkey (
          id,
          name
        )
      `;

function isMissingSectionColumnError(error) {
  const message = `${error?.message || ""} ${error?.details || ""}`.toLowerCase();
  return message.includes("column") && message.includes("section") && message.includes("does not exist");
}

function statusForRole(role) {
  if (role === "dean") return "pending_dean";
  if (role === "ovpaa") return "pending_ovpaa";
  if (role === "registrar" || role === "hro") return "pending_registrar";
  return null;
}

export async function GET(request) {
  try {
    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase, { allowedRoles: null });
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });
    const status = statusForRole(actor.normalizedRole);

    if (!status) {
      return NextResponse.json({ data: [], terms: [] });
    }

    // Classes planned in upcoming semesters can be approved before the rollover; archived ones cannot.
    // Active term first, then upcoming terms in chronological order.
    const terms = (await listTerms(supabase))
      .filter((term) => term.status === "active" || term.status === "upcoming")
      .sort((left, right) => (left.status === "active" ? -1 : right.status === "active" ? 1 : compareTerms(left, right)));
    if (terms.length === 0) return NextResponse.json({ data: [], terms: [] });
    const termIds = terms.map((term) => term.id);
    const termById = new Map(terms.map((term) => [term.id, term]));

    let { data, error } = await supabase
      .from("schedules")
      .select(PENDING_SELECT_WITH_SECTION)
      .eq("status", status)
      .in("term_id", termIds)
      .order("created_at", { ascending: true });

    if (error && isMissingSectionColumnError(error)) {
      const fallbackResponse = await supabase
        .from("schedules")
        .select(PENDING_SELECT_BASE)
        .eq("status", status)
        .in("term_id", termIds)
        .order("created_at", { ascending: true });

      data = fallbackResponse.data;
      error = fallbackResponse.error;
    }

    if (error) {
      console.error("[SCHEDULING PENDING ERROR]", error);
      return NextResponse.json({ error: "Failed to fetch pending schedules" }, { status: 500 });
    }

    return NextResponse.json({
      terms,
      data: (data || []).map((row) => ({
        id: row.id,
        termId: String(row.term_id),
        termLabel: termById.get(String(row.term_id))?.label ?? "",
        termStatus: termById.get(String(row.term_id))?.status ?? null,
        facultyId: String(row.faculty_id),
        facultyName: row.faculty
          ? [row.faculty.first_name, row.faculty.middle_name, row.faculty.last_name].filter(Boolean).join(" ")
          : "Unknown",
        subject: row.subject,
        room: row.room,
        section: row.section ?? null,
        day: row.day,
        startTime: String(row.start_time).slice(0, 5),
        endTime: String(row.end_time).slice(0, 5),
        status: row.status,
        remarks: row.remarks,
        createdBy: row.created_by,
      })),
    });
  } catch (err) {
    console.error("[SCHEDULING PENDING ERROR]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";
import { recordAuditEvent } from "@/lib/auditLog";
import { isSemester, isValidAcademicYear } from "@/lib/academicTermRules";
import { TERM_COLUMNS, listTerms, toTerm, describeError } from "@/lib/academicTerms";
import { actorDisplayName } from "@/lib/academicTermActions";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/* GET /api/academic-terms: every term, newest first (any signed-in user). */
export async function GET(request) {
  try {
    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase, { allowedRoles: null });
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });

    const terms = await listTerms(supabase);
    return NextResponse.json({ data: terms, activeTermId: terms.find((term) => term.status === "active")?.id ?? null });
  } catch (error) {
    console.error(`[ACADEMIC TERMS GET ERROR]: ${describeError(error)}`, error);
    return NextResponse.json({ error: "Failed to load academic terms" }, { status: 500 });
  }
}

/* POST /api/academic-terms: add an upcoming term so it can be planned ahead (admin). */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => null);
    const academicYear = String(body?.academicYear ?? "").trim();
    const semester = String(body?.semester ?? "").trim();
    const startsOn = body?.startsOn ? String(body.startsOn) : null;
    const endsOn = body?.endsOn ? String(body.endsOn) : null;

    if (!isValidAcademicYear(academicYear)) {
      return NextResponse.json({ error: "Academic year must look like 2026-2027 (two consecutive years)" }, { status: 400 });
    }
    if (!isSemester(semester)) {
      return NextResponse.json({ error: "Semester must be 1st, 2nd or summer" }, { status: 400 });
    }
    if ((startsOn && !DATE_PATTERN.test(startsOn)) || (endsOn && !DATE_PATTERN.test(endsOn))) {
      return NextResponse.json({ error: "Dates must be in YYYY-MM-DD format" }, { status: 400 });
    }
    if (startsOn && endsOn && startsOn >= endsOn) {
      return NextResponse.json({ error: "The start date must be before the end date" }, { status: 400 });
    }

    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase, { allowedRoles: ["admin"] });
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });

    const { data, error } = await supabase
      .from("academic_terms")
      .insert({
        academic_year: academicYear,
        semester,
        status: "upcoming",
        starts_on: startsOn,
        ends_on: endsOn,
        created_by: Number(actor.user.user_id),
      })
      .select(TERM_COLUMNS)
      .single();

    if (error) {
      if (error.code === "23505") return NextResponse.json({ error: "That semester already exists" }, { status: 409 });
      if (error.code === "23514") return NextResponse.json({ error: "Invalid academic year, semester or dates" }, { status: 400 });
      throw error;
    }

    const term = toTerm(data);
    await recordAuditEvent(supabase, {
      actorName: actorDisplayName(actor.user),
      actorRole: actor.role,
      category: "Academic Term",
      action: "created",
      target: term.label,
      details: "Added as an upcoming semester.",
    });

    return NextResponse.json({ data: term }, { status: 201 });
  } catch (error) {
    console.error(`[ACADEMIC TERMS POST ERROR]: ${describeError(error)}`, error);
    return NextResponse.json({ error: "Failed to create the academic term" }, { status: 500 });
  }
}

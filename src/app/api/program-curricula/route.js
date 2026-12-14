import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";

const SEMESTERS = new Set(["1st", "2nd", "summer"]);

function normalizeSubject(value) {
  const code = String(value?.code ?? "").trim();
  const name = String(value?.name ?? "").trim();
  const units = Number(value?.units);
  const lectureUnits = Number(value?.lectureUnits);
  const labUnits = Number(value?.labUnits);
  const hours = Number(value?.hours);
  const yearLevel = Number(value?.yearLevel);
  const semester = String(value?.semester ?? "");

  if (!code || code.length > 32 || !name || name.length > 200) {
    return { error: "Every subject needs a code (up to 32 characters) and a name (up to 200 characters)." };
  }
  if (![units, lectureUnits, labUnits, hours].every(Number.isFinite)
    || units <= 0 || lectureUnits < 0 || labUnits < 0 || hours <= 0
    || lectureUnits + labUnits > units) {
    return { error: `${code}: enter valid units, lecture/lab units, and hours.` };
  }
  if (!Number.isInteger(yearLevel) || yearLevel < 1 || yearLevel > 6 || !SEMESTERS.has(semester)) {
    return { error: `${code}: choose a valid year level and semester.` };
  }

  return {
    subject: { code, name, units, lectureUnits, labUnits, hours, yearLevel, semester },
  };
}

export async function GET(request) {
  try {
    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase, { allowedRoles: ["program_chair"] });
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });

    const [
      { data: curricula, error },
      { data: department, error: departmentError },
      { data: availableSubjects, error: availableSubjectsError },
    ] = await Promise.all([
      supabase
        .from("program_curricula")
        .select("id, department_id, academic_year, source_curriculum_id, created_at")
        .eq("department_id", actor.departmentId)
        .order("academic_year", { ascending: false }),
      supabase
        .from("departments")
        .select("department_id, name")
        .eq("department_id", actor.departmentId)
        .maybeSingle(),
      supabase
        .from("subjects")
        .select("id, code, name, department_id, year_level, units, lecture_units, lab_units, hours")
        .eq("department_id", actor.departmentId)
        .order("code", { ascending: true }),
    ]);

    if (error || departmentError || availableSubjectsError) {
      console.error("[PROGRAM CURRICULA GET ERROR]", error || departmentError || availableSubjectsError);
      return NextResponse.json({ error: "Failed to fetch program curricula" }, { status: 500 });
    }

    const curriculumIds = (curricula || []).map((curriculum) => curriculum.id);
    const { data: entries, error: entriesError } = curriculumIds.length
      ? await supabase
        .from("program_curriculum_subjects")
        .select("curriculum_id, subject_id, code, name, units, lecture_units, lab_units, hours, year_level, semester, sort_order")
        .in("curriculum_id", curriculumIds)
        .order("sort_order", { ascending: true })
      : { data: [], error: null };
    if (entriesError) {
      console.error("[PROGRAM CURRICULA SUBJECTS GET ERROR]", entriesError);
      return NextResponse.json({ error: "Failed to fetch curriculum subjects" }, { status: 500 });
    }

    const subjectsByCurriculum = new Map();
    for (const curriculum of curricula || []) subjectsByCurriculum.set(curriculum.id, []);
    for (const entry of entries || []) {
      subjectsByCurriculum.get(entry.curriculum_id)?.push({
        subjectId: entry.subject_id,
        code: entry.code,
        name: entry.name,
        units: entry.units,
        lectureUnits: entry.lecture_units,
        labUnits: entry.lab_units,
        hours: entry.hours,
        yearLevel: entry.year_level,
        semester: entry.semester,
      });
    }
    return NextResponse.json({
      data: (curricula || []).map((curriculum) => ({
        ...curriculum,
        subjects: subjectsByCurriculum.get(curriculum.id) || [],
      })),
      department,
      availableSubjects: availableSubjects || [],
    });
  } catch (error) {
    console.error("[PROGRAM CURRICULA GET ERROR]", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const body = await request.json();
    const academicYear = String(body?.academicYear ?? "").trim();
    if (!/^\d{4}-\d{4}$/.test(academicYear)
      || Number(academicYear.slice(5)) !== Number(academicYear.slice(0, 4)) + 1) {
      return NextResponse.json({ error: "Academic year must look like 2026-2027." }, { status: 400 });
    }
    if (!Array.isArray(body?.subjects) || body.subjects.length === 0 || body.subjects.length > 500) {
      return NextResponse.json({ error: "Add between 1 and 500 subjects before saving the curriculum." }, { status: 400 });
    }

    const subjects = [];
    const seenCodes = new Set();
    for (const value of body.subjects) {
      const result = normalizeSubject(value);
      if (result.error) return NextResponse.json({ error: result.error }, { status: 400 });
      const identity = `${result.subject.code.toLowerCase()}\u0000${result.subject.name.toLowerCase()}`;
      if (seenCodes.has(identity)) {
        return NextResponse.json({ error: `${result.subject.code} - ${result.subject.name} appears more than once.` }, { status: 400 });
      }
      seenCodes.add(identity);
      subjects.push(result.subject);
    }

    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase, { allowedRoles: ["program_chair"] });
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });

    let sourceCurriculumId = null;
    if (body?.sourceCurriculumId !== undefined && body?.sourceCurriculumId !== null && body?.sourceCurriculumId !== "") {
      sourceCurriculumId = Number(body.sourceCurriculumId);
      if (!Number.isSafeInteger(sourceCurriculumId) || sourceCurriculumId <= 0) {
        return NextResponse.json({ error: "The source curriculum is invalid." }, { status: 400 });
      }
      const { data: source, error: sourceError } = await supabase
        .from("program_curricula")
        .select("id")
        .eq("id", sourceCurriculumId)
        .eq("department_id", actor.departmentId)
        .maybeSingle();
      if (sourceError) {
        console.error("[PROGRAM CURRICULA SOURCE LOOKUP ERROR]", sourceError);
        return NextResponse.json({ error: "Failed to verify the source curriculum" }, { status: 500 });
      }
      if (!source) return NextResponse.json({ error: "The source curriculum was not found in your program." }, { status: 404 });
    }

    const { data: curriculumId, error } = await supabase.rpc("save_program_curriculum", {
      p_department_id: Number(actor.departmentId),
      p_academic_year: academicYear,
      p_subjects: subjects,
      p_source_curriculum_id: sourceCurriculumId,
      p_created_by: Number(actor.user.user_id),
    });

    if (error?.code === "23505") {
      return NextResponse.json({ error: `A curriculum for ${academicYear} already exists for your program.` }, { status: 409 });
    }
    if (error?.code === "P0002") {
      return NextResponse.json({ error: "The source curriculum was not found in your program." }, { status: 404 });
    }
    if (error?.code === "23514" || error?.code === "22023") {
      return NextResponse.json({ error: "The curriculum contains invalid subject data." }, { status: 400 });
    }
    if (error) {
      console.error("[PROGRAM CURRICULA POST ERROR]", error);
      return NextResponse.json({ error: "Failed to save the program curriculum" }, { status: 500 });
    }

    return NextResponse.json({ data: { id: curriculumId, academic_year: academicYear } }, { status: 201 });
  } catch (error) {
    console.error("[PROGRAM CURRICULA POST ERROR]", error);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";
import { getCreateDepartmentId } from "@/lib/scheduling/departmentPolicy";

const DEFAULT_SECTIONS = ["BSIT1A", "BSIT1B", "BSIT2A", "BSIT2B", "BSIT3A", "BSIT3B", "BSIT4A", "BSIT4B"].map((name) => ({ id: name, name }));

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

export async function GET(request) {
  try {
    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase, { allowedRoles: ["program_chair"] });
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });

    let sectionQuery = supabase
      .from("sections")
      .select("id, name, department_id, year_level")
      .order("name", { ascending: true });
    if (!actor.isAdmin) sectionQuery = sectionQuery.eq("department_id", actor.departmentId);
    const { data, error } = await sectionQuery;

    if (error) {
      if (isMissingSectionsTableError(error)) {
        return NextResponse.json({ data: actor.isAdmin ? DEFAULT_SECTIONS : [], fallback: actor.isAdmin });
      }

      console.error("[SECTIONS GET ERROR]", error);
      return NextResponse.json({ error: "Failed to fetch sections" }, { status: 500 });
    }

    return NextResponse.json({ data: (data || []).map((section) => ({ ...section, name: formatSectionName(section.name) })) });
  } catch (err) {
    console.error("[SECTIONS GET ERROR]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

export async function POST(request) {
  try {
    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase, { allowedRoles: ["program_chair"] });
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });

    const body = await request.json();
    const name = String(body?.name || "").trim();
    if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });
    const yearLevel = Number(body?.yearLevel);
    if (!Number.isSafeInteger(yearLevel) || yearLevel < 1 || yearLevel > 4) {
      return NextResponse.json({ error: "yearLevel must be an integer from 1 to 4" }, { status: 400 });
    }

    const requestedDepartmentId = body?.departmentId;
    const departmentId = getCreateDepartmentId(actor, requestedDepartmentId);
    if (departmentId == null || (actor.isAdmin && (!Number.isSafeInteger(Number(departmentId)) || Number(departmentId) <= 0))) {
      return NextResponse.json({ error: "A valid departmentId is required" }, { status: 400 });
    }
    if (actor.isAdmin) {
      const { data: department, error: departmentError } = await supabase
        .from("departments")
        .select("department_id")
        .eq("department_id", Number(departmentId))
        .maybeSingle();
      if (departmentError) {
        console.error("[SECTIONS POST DEPARTMENT LOOKUP ERROR]", departmentError);
        return NextResponse.json({ error: "Failed to verify department" }, { status: 500 });
      }
      if (!department) return NextResponse.json({ error: "Department not found" }, { status: 400 });
    }

    const { data, error } = await supabase
      .from("sections")
      .insert({ name, department_id: Number(departmentId), year_level: yearLevel })
      .select("id, name, department_id, year_level")
      .single();

    if (error) {
      if (isMissingSectionsTableError(error)) {
        return NextResponse.json(
          { error: "Sections table is not set up yet. Run the SQL migration to enable adding sections." },
          { status: 400 }
        );
      }

      console.error("[SECTIONS POST ERROR]", error);
      return NextResponse.json({ error: "Failed to create section" }, { status: 500 });
    }

    return NextResponse.json({ message: "Section created", data }, { status: 201 });
  } catch (err) {
    console.error("[SECTIONS POST ERROR]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";
import { getActiveTerm, describeError } from "@/lib/academicTerms";

/* GET /api/academic-terms/active: the active term, or null (any signed-in user). */
export async function GET(request) {
  try {
    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase, { allowedRoles: null });
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });

    return NextResponse.json({ data: await getActiveTerm(supabase) });
  } catch (error) {
    console.error(`[ACADEMIC TERMS ACTIVE ERROR]: ${describeError(error)}`, error);
    return NextResponse.json({ error: "Failed to load the active semester" }, { status: 500 });
  }
}

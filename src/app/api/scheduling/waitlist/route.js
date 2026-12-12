import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";
import { canManageDepartmentRow } from "@/lib/scheduling/departmentPolicy";
import { WAITLIST_TABLE, isMissingWaitlistTable, listWaitlist } from "@/lib/scheduling/waitlistStore";
import { getTermById, resolveReadTerm, termDbErrorResponse } from "@/lib/academicTerms";

const MISSING_TABLE_MESSAGE = "The waiting list is not set up yet. Run database/migrations/20261130_schedule_waitlist.sql in Supabase (it is safe to run again).";

/* GET /api/scheduling/waitlist?termId=: classes waiting for a free room in that term (default: active), oldest first. */
export async function GET(request) {
  try {
    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase);
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });
    const termResult = await resolveReadTerm(supabase, new URL(request.url).searchParams.get("termId"));
    if (termResult.error) return NextResponse.json({ error: termResult.error }, { status: termResult.status });
    const { term } = termResult;
    if (!term) return NextResponse.json({ data: [], term: null });
    const entries = await listWaitlist(supabase, actor, { termId: term.id, readOnly: term.status === "archived" });
    return NextResponse.json({ data: entries, term });
  } catch (error) {
    if (isMissingWaitlistTable(error)) return NextResponse.json({ data: [], setupRequired: true, error: MISSING_TABLE_MESSAGE });
    console.error("[WAITLIST GET ERROR]", error);
    return NextResponse.json({ error: "Failed to load the waiting list" }, { status: 500 });
  }
}

/* DELETE /api/scheduling/waitlist?id=: take a class off the waiting list. */
export async function DELETE(request) {
  try {
    const id = new URL(request.url).searchParams.get("id");
    if (!id || !/^\d+$/.test(id)) return NextResponse.json({ error: "A valid waiting list id is required" }, { status: 400 });

    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase);
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });

    const { data: entry, error } = await supabase
      .from(WAITLIST_TABLE)
      .select("id, department_id, status, term_id")
      .eq("id", id)
      .maybeSingle();
    if (error) throw error;
    if (!entry || entry.status !== "waiting") return NextResponse.json({ error: "Waiting list entry not found" }, { status: 404 });
    if (!canManageDepartmentRow(actor, entry.department_id)) {
      return NextResponse.json({ error: "You can only manage your department's waiting list" }, { status: 403 });
    }
    const entryTerm = entry.term_id != null ? await getTermById(supabase, entry.term_id) : null;
    if (entryTerm?.status === "archived") {
      return NextResponse.json({ error: "This waiting list belongs to an archived semester and is read-only." }, { status: 409 });
    }

    const { error: updateError } = await supabase
      .from(WAITLIST_TABLE)
      .update({ status: "removed", resolved_at: new Date().toISOString() })
      .eq("id", id)
      .eq("status", "waiting");
    const updateTermError = updateError ? termDbErrorResponse(updateError) : null;
    if (updateTermError) return NextResponse.json({ error: updateTermError.error }, { status: updateTermError.status });
    if (updateError) throw updateError;
    return NextResponse.json({ message: "Removed from the waiting list" });
  } catch (error) {
    if (isMissingWaitlistTable(error)) return NextResponse.json({ error: MISSING_TABLE_MESSAGE }, { status: 503 });
    console.error("[WAITLIST DELETE ERROR]", error);
    return NextResponse.json({ error: "Failed to update the waiting list" }, { status: 500 });
  }
}

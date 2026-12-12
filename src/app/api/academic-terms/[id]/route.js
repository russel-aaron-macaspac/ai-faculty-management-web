import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";
import { recordAuditEvent } from "@/lib/auditLog";
import { getTermById, isTermIdParam, describeError } from "@/lib/academicTerms";
import { actorDisplayName } from "@/lib/academicTermActions";

/* DELETE /api/academic-terms/:id: remove an upcoming term that has no classes or waiting-list entries (admin). */
export async function DELETE(request, { params }) {
  try {
    const { id } = await params;
    if (!isTermIdParam(String(id))) return NextResponse.json({ error: "Invalid term id" }, { status: 400 });

    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase, { allowedRoles: ["admin"] });
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });

    const term = await getTermById(supabase, id);
    if (!term) return NextResponse.json({ error: "Academic term not found" }, { status: 404 });
    if (term.status !== "upcoming") {
      return NextResponse.json({ error: "Only upcoming semesters can be deleted. Active and archived semesters are kept." }, { status: 409 });
    }

    const [{ count: classCount, error: classError }, { count: waitlistCount, error: waitlistError }] = await Promise.all([
      supabase.from("schedules").select("id", { count: "exact", head: true }).eq("term_id", id),
      supabase.from("schedule_waitlist").select("id", { count: "exact", head: true }).eq("term_id", id),
    ]);
    if (classError) throw classError;
    if (waitlistError) throw waitlistError;
    if (classCount || waitlistCount) {
      return NextResponse.json(
        { error: `${term.label} already has ${classCount || 0} planned class(es) and ${waitlistCount || 0} waiting-list entr${waitlistCount === 1 ? "y" : "ies"}. Remove them first.` },
        { status: 409 },
      );
    }

    // The status filter keeps a concurrent activation from being undone by this delete.
    const { data: deleted, error } = await supabase.from("academic_terms").delete().eq("id", id).eq("status", "upcoming").select("id");
    if (error) {
      if (error.code === "23503") return NextResponse.json({ error: `${term.label} is in use and cannot be deleted.` }, { status: 409 });
      throw error;
    }
    if (!deleted?.length) return NextResponse.json({ error: `${term.label} is no longer upcoming. Reload the page.` }, { status: 409 });

    await recordAuditEvent(supabase, {
      actorName: actorDisplayName(actor.user),
      actorRole: actor.role,
      category: "Academic Term",
      action: "deleted",
      target: term.label,
      details: "Deleted an empty upcoming semester.",
    });

    return NextResponse.json({ message: `${term.label} deleted` });
  } catch (error) {
    console.error(`[ACADEMIC TERMS DELETE ERROR]: ${describeError(error)}`, error);
    return NextResponse.json({ error: "Failed to delete the academic term" }, { status: 500 });
  }
}

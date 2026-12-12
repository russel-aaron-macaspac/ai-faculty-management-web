import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { APPROVAL_ROLES, canRoleActOnStatus, resolveNextStatus } from "@/lib/scheduling/approvalWorkflow";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";
import { notifyAllUsers } from "@/lib/notifications";
import { getRoleDisplayName } from "@/lib/roleConfig";
import { assertScheduleWritable, termDbErrorResponse } from "@/lib/academicTerms";

export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const body = await request.json().catch(() => ({}));
    const { action, remarks } = body || {};

    if (!action || !["approve", "reject"].includes(action)) {
      return NextResponse.json({ error: "A valid action (approve or reject) is required" }, { status: 400 });
    }

    const supabase = createSupabaseAdminClient();

    // The approving role and actor come from the signed-in session, never from the request body.
    const actor = await getSchedulingActor(request, supabase, { allowedRoles: null });
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });
    const role = actor.normalizedRole;
    if (!APPROVAL_ROLES.includes(role)) {
      return NextResponse.json({ error: "Only the dean, OVPAA or registrar can approve schedules" }, { status: 403 });
    }
    // Older clients still send `role`; it must match the session.
    if (body?.role && body.role !== role && !(role === "hro" && body.role === "registrar")) {
      return NextResponse.json({ error: "The approval role does not match your account" }, { status: 403 });
    }
    const actorId = actor.user.user_id;

    const { data: schedule, error: scheduleError } = await supabase
      .from("schedules")
      .select("id, status")
      .eq("id", id)
      .single();

    if (scheduleError || !schedule) {
      return NextResponse.json({ error: "Schedule not found" }, { status: 404 });
    }

    // Classes in active and upcoming semesters can be approved; archived ones are read-only.
    const scheduleTerm = await assertScheduleWritable(supabase, id);
    if (scheduleTerm.error) return NextResponse.json({ error: scheduleTerm.error }, { status: scheduleTerm.status });

    if (!canRoleActOnStatus(role, schedule.status)) {
      return NextResponse.json({ error: "Role cannot process this schedule status" }, { status: 403 });
    }

    const nextStatus = resolveNextStatus({
      currentStatus: schedule.status,
      role,
      action,
    });

    if (!nextStatus) {
      return NextResponse.json({ error: "Invalid workflow transition" }, { status: 400 });
    }

    const updatePayload = {
      status: nextStatus,
      approved_by: actorId,
      approved_at: new Date().toISOString(),
      remarks: remarks || null,
    };

    const { data: updated, error: updateError } = await supabase
      .from("schedules")
      .update(updatePayload)
      .eq("id", id)
      .select("id, status, approved_by, approved_at, remarks")
      .single();

    const updateTermError = updateError ? termDbErrorResponse(updateError) : null;
    if (updateTermError) return NextResponse.json({ error: updateTermError.error }, { status: updateTermError.status });

    if (updateError) {
      console.error("[SCHEDULING APPROVAL UPDATE ERROR]", updateError);
      return NextResponse.json({ error: "Failed to update schedule status" }, { status: 500 });
    }

    const { error: logError } = await supabase.from("schedule_approvals").insert({
      schedule_id: id,
      role,
      action,
      remarks: remarks || null,
      created_by: Number(actorId),
    });

    if (logError) {
      console.error("[SCHEDULING APPROVAL LOG ERROR]", logError);
    }

    await notifyAllUsers(supabase, {
      title: `Schedule ${action === "approve" ? "approved" : "rejected"}`,
      message: `Schedule #${id} was ${action === "approve" ? "approved" : "rejected"} by ${getRoleDisplayName(role)}.`,
      type: action === "approve" ? "schedule_approved" : "schedule_updated",
      relatedId: String(id),
    });

    return NextResponse.json({ message: "Schedule updated", data: updated });
  } catch (err) {
    console.error("[SCHEDULING APPROVAL ERROR]", err);
    return NextResponse.json({ error: "Internal server error" }, { status: 500 });
  }
}

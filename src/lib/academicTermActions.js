// Shared steps for the academic-term admin routes: activation through the
// activate_academic_term() database function, plus audit entry and announcement.
import { recordAuditEvent } from "@/lib/auditLog";
import { notifyAllUsers } from "@/lib/notifications";
import { getActiveTerm, getTermById, termDbErrorResponse } from "@/lib/academicTerms";

const TERM_ANNOUNCEMENT_ROLES = ["admin", "program_chair", "dean", "registrar"];

export function actorDisplayName(user) {
  return [user?.first_name, user?.middle_name, user?.last_name].filter(Boolean).join(" ") || user?.email || "Administrator";
}

/** Parses expectedCurrentTermId: required key; null means "no term is active". Returns { value } or { error }. */
export function parseExpectedCurrentTermId(body) {
  if (!body || !Object.prototype.hasOwnProperty.call(body, "expectedCurrentTermId")) {
    return { error: "expectedCurrentTermId is required (null when no semester is active)" };
  }
  const raw = body.expectedCurrentTermId;
  if (raw === null) return { value: null };
  if (!/^\d+$/.test(String(raw))) return { error: "expectedCurrentTermId must be a numeric id or null" };
  return { value: Number(raw) };
}

/**
 * Makes `targetTermId` the active term. The currently active term becomes `outgoingStatus`
 * ('archived' for a rollover, 'upcoming' to undo one). Idempotent: repeating a successful call
 * changes nothing and does not audit or announce again.
 * Returns { activeTerm, previousTerm, changed } or { error, status }.
 */
export async function activateTerm(supabase, actor, { targetTermId, expectedCurrentTermId, outgoingStatus, auditAction }) {
  const before = await getTermById(supabase, targetTermId);
  if (!before) return { error: "Academic term not found", status: 404 };
  const previousActive = await getActiveTerm(supabase);

  const { error } = await supabase.rpc("activate_academic_term", {
    p_term_id: Number(targetTermId),
    p_expected_current_term_id: expectedCurrentTermId,
    p_outgoing_status: outgoingStatus,
    p_actor: Number(actor.user.user_id),
  });
  if (error) {
    const mapped = termDbErrorResponse(error);
    if (mapped) return mapped;
    throw error;
  }

  const activeTerm = await getActiveTerm(supabase);
  const changed = before.status !== "active";
  const previousTerm = changed && previousActive ? await getTermById(supabase, previousActive.id) : null;

  if (changed) {
    const previousText = previousTerm ? ` ${previousTerm.label} is now ${previousTerm.status}.` : "";
    await recordAuditEvent(supabase, {
      actorName: actorDisplayName(actor.user),
      actorRole: actor.role,
      category: "Academic Term",
      action: auditAction,
      target: activeTerm?.label ?? `Term #${targetTermId}`,
      details: `${activeTerm?.label ?? `Term #${targetTermId}`} is now the active semester.${previousText}`,
    });
    await notifyAllUsers(supabase, {
      title: "New active semester",
      message: `${activeTerm?.label ?? "A new semester"} is now the active semester.${previousTerm?.status === "archived" ? ` ${previousTerm.label} is archived and read-only.` : ""}`,
      type: "schedule_updated",
      // Scheduling staff only: notifyAllUsers also emails every recipient.
      recipientRoles: TERM_ANNOUNCEMENT_ROLES,
    });
  }

  return { activeTerm, previousTerm, changed };
}

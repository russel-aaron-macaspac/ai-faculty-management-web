import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";
import { isOlderThanLatestArchived, termLabelMatches } from "@/lib/academicTermRules";
import { isTermIdParam, listTerms, describeError } from "@/lib/academicTerms";
import { activateTerm, parseExpectedCurrentTermId } from "@/lib/academicTermActions";

/*
 * POST /api/academic-terms/:id/activate (admin)
 * { expectedCurrentTermId, outgoingStatus: 'archived' | 'upcoming', confirmLabel? }
 * Makes any term active. outgoingStatus 'upcoming' undoes a mistaken rollover (the current term
 * goes back to being planned). Reopening a term older than the most recently archived one needs
 * confirmLabel (the term's name typed out).
 */
export async function POST(request, { params }) {
  try {
    const { id } = await params;
    if (!isTermIdParam(String(id))) return NextResponse.json({ error: "Invalid term id" }, { status: 400 });

    const body = await request.json().catch(() => null);
    const outgoingStatus = body?.outgoingStatus;
    if (!["archived", "upcoming"].includes(outgoingStatus)) {
      return NextResponse.json({ error: "outgoingStatus must be archived or upcoming" }, { status: 400 });
    }
    const expected = parseExpectedCurrentTermId(body);
    if (expected.error) return NextResponse.json({ error: expected.error }, { status: 400 });

    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase, { allowedRoles: ["admin"] });
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });

    const terms = await listTerms(supabase);
    const target = terms.find((term) => term.id === String(id));
    if (!target) return NextResponse.json({ error: "Academic term not found" }, { status: 404 });

    if (target.status !== "active" && isOlderThanLatestArchived(target, terms) && !termLabelMatches(String(body?.confirmLabel ?? ""), target)) {
      return NextResponse.json(
        { error: `${target.label} is older than the most recently archived semester. Type "${target.label}" to confirm.`, code: "CONFIRM_REQUIRED" },
        { status: 400 },
      );
    }

    const result = await activateTerm(supabase, actor, {
      targetTermId: target.id,
      expectedCurrentTermId: expected.value,
      outgoingStatus,
      auditAction: outgoingStatus === "upcoming" ? "rollover undone" : "activated",
    });
    if (result.error) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });

    return NextResponse.json({ data: result });
  } catch (error) {
    console.error(`[ACADEMIC TERMS ACTIVATE ERROR]: ${describeError(error)}`, error);
    return NextResponse.json({ error: "Could not activate the semester. Nothing was changed; try again." }, { status: 500 });
  }
}

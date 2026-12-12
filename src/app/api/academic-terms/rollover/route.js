import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { getSchedulingActor } from "@/lib/scheduling/schedulingActor";
import { formatTermLabel, isSemester, isValidAcademicYear, suggestNextTerm, termLabelMatches } from "@/lib/academicTermRules";
import { TERM_COLUMNS, getActiveTerm, getTermSummary, listTerms, toTerm, describeError } from "@/lib/academicTerms";
import { activateTerm, parseExpectedCurrentTermId } from "@/lib/academicTermActions";

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/* GET /api/academic-terms/rollover: what a rollover would do (admin). */
export async function GET(request) {
  try {
    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase, { allowedRoles: ["admin"] });
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });

    const [activeTerm, terms] = await Promise.all([getActiveTerm(supabase), listTerms(supabase)]);
    const summary = activeTerm ? await getTermSummary(supabase, activeTerm.id) : null;
    const upcomingTerms = await Promise.all(
      terms
        .filter((term) => term.status === "upcoming")
        .map(async (term) => ({ ...term, plannedClasses: (await getTermSummary(supabase, term.id)).classes.total })),
    );

    return NextResponse.json({
      data: {
        activeTerm,
        summary,
        suggestions: activeTerm
          ? {
            withoutSummer: suggestNextTerm(activeTerm),
            withSummer: suggestNextTerm(activeTerm, { includeSummer: true }),
          }
          : null,
        upcomingTerms,
      },
    });
  } catch (error) {
    console.error(`[ACADEMIC TERMS ROLLOVER PREVIEW ERROR]: ${describeError(error)}`, error);
    return NextResponse.json({ error: "Failed to prepare the rollover" }, { status: 500 });
  }
}

/*
 * POST /api/academic-terms/rollover (admin)
 * { academicYear, semester, startsOn?, endsOn?, confirmLabel, expectedCurrentTermId }
 * Archives the active term and activates the given one (created as needed, or an existing upcoming
 * term with its planned classes). Safe to retry: a repeated request changes nothing.
 */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => null);
    const academicYear = String(body?.academicYear ?? "").trim();
    const semester = String(body?.semester ?? "").trim();
    const startsOn = body?.startsOn ? String(body.startsOn) : null;
    const endsOn = body?.endsOn ? String(body.endsOn) : null;

    if (!isValidAcademicYear(academicYear) || !isSemester(semester)) {
      return NextResponse.json({ error: "Choose a valid academic year (e.g. 2026-2027) and semester" }, { status: 400 });
    }
    if ((startsOn && !DATE_PATTERN.test(startsOn)) || (endsOn && !DATE_PATTERN.test(endsOn)) || (startsOn && endsOn && startsOn >= endsOn)) {
      return NextResponse.json({ error: "Dates must be YYYY-MM-DD, with the start before the end" }, { status: 400 });
    }
    if (!termLabelMatches(String(body?.confirmLabel ?? ""), { academicYear, semester })) {
      return NextResponse.json({ error: `Type "${formatTermLabel({ academicYear, semester })}" to confirm the rollover` }, { status: 400 });
    }
    const expected = parseExpectedCurrentTermId(body);
    if (expected.error) return NextResponse.json({ error: expected.error }, { status: 400 });

    const supabase = createSupabaseAdminClient();
    const actor = await getSchedulingActor(request, supabase, { allowedRoles: ["admin"] });
    if (actor.error) return NextResponse.json({ error: actor.error }, { status: actor.status });

    let { data: existing, error: existingError } = await supabase
      .from("academic_terms")
      .select(TERM_COLUMNS)
      .eq("academic_year", academicYear)
      .eq("semester", semester)
      .maybeSingle();
    if (existingError) throw existingError;

    if (existing?.status === "archived") {
      return NextResponse.json(
        { error: `${formatTermLabel({ academicYear, semester })} is archived. Use "Make active" on the Academic Terms page to reopen it.` },
        { status: 409 },
      );
    }

    if (!existing) {
      const { data: created, error: createError } = await supabase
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
      if (createError && createError.code !== "23505") throw createError;
      if (createError) {
        // Created by a concurrent request: use that row.
        ({ data: existing, error: existingError } = await supabase
          .from("academic_terms")
          .select(TERM_COLUMNS)
          .eq("academic_year", academicYear)
          .eq("semester", semester)
          .single());
        if (existingError) throw existingError;
      } else {
        existing = created;
      }
    } else if (existing.status === "upcoming" && (startsOn || endsOn)) {
      const { error: dateError } = await supabase
        .from("academic_terms")
        .update({ starts_on: startsOn ?? existing.starts_on, ends_on: endsOn ?? existing.ends_on })
        .eq("id", existing.id)
        .eq("status", "upcoming");
      if (dateError) {
        if (dateError.code === "23514") return NextResponse.json({ error: "The start date must be before the end date" }, { status: 400 });
        throw dateError;
      }
    }

    const result = await activateTerm(supabase, actor, {
      targetTermId: toTerm(existing).id,
      expectedCurrentTermId: expected.value,
      outgoingStatus: "archived",
      auditAction: "rolled over",
    });
    if (result.error) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status });

    return NextResponse.json({ data: result });
  } catch (error) {
    console.error(`[ACADEMIC TERMS ROLLOVER ERROR]: ${describeError(error)}`, error);
    return NextResponse.json({ error: "The rollover failed. Nothing was changed; try again." }, { status: 500 });
  }
}

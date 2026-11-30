import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { getAuthenticatedClearanceAccount } from "@/lib/auth/clearanceReviewSession";
import { canManageCategory } from "@/lib/clearanceCategoryAccess";

async function authorizeCategoryChange(request, supabase, id) {
  const account = await getAuthenticatedClearanceAccount(request, supabase);
  if (account.error) {
    return NextResponse.json({ error: account.error }, { status: account.status });
  }

  const { data: category, error } = await supabase
    .from("clearance_categories")
    .select("category_id, office_id, department_id")
    .eq("category_id", id)
    .maybeSingle();

  if (error) {
    console.error("[CLEARANCE CATEGORIES AUTH ERROR]", error);
    return NextResponse.json({ error: "Could not verify requirement" }, { status: 500 });
  }
  if (!category) {
    return NextResponse.json({ error: "Requirement not found" }, { status: 404 });
  }
  if (!canManageCategory(account.user, account.role, category)) {
    return NextResponse.json(
      { error: "You can only change requirements that belong to your office or department." },
      { status: 403 }
    );
  }
  return null;
}

export async function PUT(request, { params }) {
  try {
    const supabase = createSupabaseAdminClient();
    const { id } = await params;
    const body = await request.json();
    const { name, description, isRequired, sortOrder } = body;

    const denied = await authorizeCategoryChange(request, supabase, id);
    if (denied) return denied;

    if (!name) {
      return NextResponse.json(
        { error: "name is required" },
        { status: 400 }
      );
    }

    const { error } = await supabase
      .from("clearance_categories")
      .update({
        name,
        description:  description ?? null,
        is_required:  isRequired ?? false,
        sort_order:   sortOrder ?? 0,
      })
      .eq("category_id", id);

    if (error) {
      console.error("[CLEARANCE CATEGORIES PUT ERROR]", error);
      return NextResponse.json(
        { error: "Failed to update category" },
        { status: 500 }
      );
    }

    return NextResponse.json({ message: "Category updated successfully" });
  } catch (err) {
    console.error("[CLEARANCE CATEGORIES PUT ERROR]", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

export async function DELETE(request, { params }) {
  try {
    const supabase = createSupabaseAdminClient();
    const { id } = await params;

    const denied = await authorizeCategoryChange(request, supabase, id);
    if (denied) return denied;

    const { error } = await supabase
      .from("clearance_categories")
      .delete()
      .eq("category_id", id);

    if (error) {
      console.error("[CLEARANCE CATEGORIES DELETE ERROR]", error);
      return NextResponse.json(
        { error: "Failed to delete category" },
        { status: 500 }
      );
    }

    return NextResponse.json({ message: "Category deleted successfully" });
  } catch (err) {
    console.error("[CLEARANCE CATEGORIES DELETE ERROR]", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { notifyAllUsers } from "@/lib/notifications";
import { getAuthenticatedClearanceAccount } from "@/lib/auth/clearanceReviewSession";
import {
  canManageCategory,
  canViewCategory,
  departmentForNewCategory,
} from "@/lib/clearanceCategoryAccess";

export async function GET(request) {
  try {
    const supabase = createSupabaseAdminClient();

    const account = await getAuthenticatedClearanceAccount(request, supabase);
    if (account.error) {
      return NextResponse.json({ error: account.error }, { status: account.status });
    }

    const { data, error } = await supabase
      .from("clearance_categories")
      .select("category_id, office_id, department_id, name, description, is_required, sort_order, office:offices(name)")
      .order("sort_order", { ascending: true });

    if (error) {
      console.error("[CLEARANCE CATEGORIES GET ERROR]", error);
      return NextResponse.json(
        { error: "Failed to fetch categories" },
        { status: 500 }
      );
    }

    const formatted = data
      .filter((c) => canViewCategory(account.user, c))
      .map((c) => ({
        id:           String(c.category_id),
        officeId:     String(c.office_id),
        departmentId: c.department_id == null ? null : String(c.department_id),
        officeName:   c.office?.name ?? "",
        name:         c.name,
        description:  c.description ?? "",
        isRequired:   c.is_required ?? false,
        sortOrder:    c.sort_order ?? 0,
      }));

    return NextResponse.json({ data: formatted });
  } catch (err) {
    console.error("[CLEARANCE CATEGORIES GET ERROR]", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

export async function POST(request) {
  try {
    const supabase = createSupabaseAdminClient();

    const account = await getAuthenticatedClearanceAccount(request, supabase);
    if (account.error) {
      return NextResponse.json({ error: account.error }, { status: account.status });
    }
    const { user, role } = account;

    const body = await request.json();
    const { officeId, name, description, isRequired, sortOrder } = body;

    if (!officeId || !name) {
      return NextResponse.json(
        { error: "officeId and name are required" },
        { status: 400 }
      );
    }

    const departmentId = departmentForNewCategory(user);
    if (user.role === "program_chair" && departmentId == null) {
      return NextResponse.json(
        { error: "Your account has no department, so requirements cannot be added." },
        { status: 403 }
      );
    }

    const newCategory = { office_id: Number(officeId), department_id: departmentId };
    if (!canManageCategory(user, role, newCategory)) {
      return NextResponse.json(
        { error: "You cannot add requirements for this office." },
        { status: 403 }
      );
    }

    const { data, error } = await supabase
      .from("clearance_categories")
      .insert({
        ...newCategory,
        name,
        description:  description ?? null,
        is_required:  isRequired ?? false,
        sort_order:   sortOrder ?? 0,
      })
      .select("category_id")
      .single();

    if (error) {
      console.error("[CLEARANCE CATEGORIES POST ERROR]", error);
      return NextResponse.json(
        { error: "Failed to create category" },
        { status: 500 }
      );
    }

    const { data: office } = await supabase
      .from("offices")
      .select("name")
      .eq("office_id", Number(officeId))
      .maybeSingle();

    const notification = {
      title: "New clearance requirement",
      message: `${office?.name ?? "An office"} added a new requirement: ${name}.`,
      type: "requirement_added",
      relatedId: String(data.category_id),
      excludeUserId: user.supabase_id || user.user_id,
    };

    if (departmentId != null) {
      // Department-scoped requirement: only notify that department.
      const { data: departmentUsers, error: departmentUsersError } = await supabase
        .from("users")
        .select("user_id, supabase_id")
        .eq("status", "active")
        .eq("department_id", departmentId)
        .in("role", ["faculty", "program_chair"]);

      if (departmentUsersError) {
        console.error("[CLEARANCE CATEGORIES POST NOTIFY ERROR]", departmentUsersError);
      } else {
        const recipientUserIds = (departmentUsers || [])
          .map((u) => u.supabase_id || u.user_id)
          .filter(Boolean);
        if (recipientUserIds.length > 0) {
          await notifyAllUsers(supabase, { ...notification, recipientUserIds });
        }
      }
    } else {
      await notifyAllUsers(supabase, {
        ...notification,
        recipientRoles: ["faculty", "program_chair"],
      });
    }

    return NextResponse.json(
      { message: "Category created successfully", id: String(data.category_id) },
      { status: 201 }
    );
  } catch (err) {
    console.error("[CLEARANCE CATEGORIES POST ERROR]", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}

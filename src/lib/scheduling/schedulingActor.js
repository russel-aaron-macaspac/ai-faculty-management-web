import { getAuthenticatedClearanceAccount } from "@/lib/auth/clearanceReviewSession";
import { canUseSchedulingRole } from "@/lib/scheduling/departmentPolicy";

export async function getSchedulingActor(
  request,
  supabase,
  { allowedRoles = ["admin", "program_chair"] } = {},
) {
  let account;
  try {
    account = await getAuthenticatedClearanceAccount(request, supabase);
  } catch (error) {
    console.error("[SCHEDULING AUTH ERROR] Session verification failed", error);
    return { error: "Unable to verify the authenticated session", status: 503 };
  }

  if (account.error) return account;

  const { user } = account;
  if (user.role === "program_chair" && !canUseSchedulingRole({ role: user.role, departmentId: user.department_id ?? null })) {
    return { error: "Program chair account must have a department", status: 403 };
  }
  if (allowedRoles && !allowedRoles.includes(user.role)) {
    return { error: "Admin or program chair access required", status: 403 };
  }

  return {
    user,
    role: user.role,
    normalizedRole: account.role,
    isAdmin: user.role === "admin",
    departmentId: user.department_id ?? null,
  };
}

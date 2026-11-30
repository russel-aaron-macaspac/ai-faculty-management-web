import { getClearanceOfficeIdForRole } from "@/lib/roleConfig";

/**
 * A requirement with no department applies to everyone. A department-scoped
 * requirement (created by a program chair) only applies to that department.
 * Admins see everything.
 */
export function canViewCategory(user, category) {
  if (user?.role === "admin") return true;
  if (category.department_id == null) return true;
  return user?.department_id != null && String(user.department_id) === String(category.department_id);
}

/**
 * Who may create/edit/delete a requirement:
 * - admin: any requirement
 * - office officers: requirements of their own office that are not department-scoped
 * - program chairs: only Program Chair requirements of their own department
 */
export function canManageCategory(user, role, category) {
  if (user?.role === "admin") return true;

  const officeId = getClearanceOfficeIdForRole(role);
  if (officeId === undefined || String(officeId) !== String(category.office_id)) return false;

  if (user.role === "program_chair") {
    return user.department_id != null
      && category.department_id != null
      && String(user.department_id) === String(category.department_id);
  }

  return category.department_id == null;
}

/** Department a newly created requirement belongs to (null = office-wide). */
export function departmentForNewCategory(user) {
  return user?.role === "program_chair" ? user.department_id ?? null : null;
}

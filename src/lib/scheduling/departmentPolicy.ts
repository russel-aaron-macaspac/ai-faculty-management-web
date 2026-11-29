export interface DepartmentActor {
  role: string;
  departmentId: number | string | null;
}

export function canUseSchedulingRole(actor: DepartmentActor): boolean {
  return actor.role === "admin"
    || (actor.role === "program_chair" && actor.departmentId != null);
}

function sameDepartment(left: number | string | null | undefined, right: number | string | null | undefined) {
  return left != null && right != null && String(left) === String(right);
}

export function canViewSubject(actor: DepartmentActor, subjectDepartmentId: number | string | null): boolean {
  return actor.role === "admin"
    || (actor.role === "program_chair"
      && (subjectDepartmentId == null || sameDepartment(actor.departmentId, subjectDepartmentId)));
}

export function presentScheduleSubject(
  actor: DepartmentActor,
  scheduleSubjectId: number | string,
  subject: { id?: number | string; code?: string | null; name?: string | null; department_id?: number | string | null } | null,
) {
  if (!subject) return { id: String(scheduleSubjectId), code: null, name: null };
  const isVisible = actor.role !== "program_chair" || canViewSubject(actor, subject.department_id ?? null);
  return {
    id: String(subject.id ?? scheduleSubjectId),
    code: isVisible ? subject.code ?? null : null,
    name: isVisible ? subject.name ?? null : null,
  };
}

export function canManageDepartmentRow(actor: DepartmentActor, rowDepartmentId: number | string | null): boolean {
  return actor.role === "admin"
    || (actor.role === "program_chair"
      && rowDepartmentId != null
      && sameDepartment(actor.departmentId, rowDepartmentId));
}

export function getCreateDepartmentId(
  actor: DepartmentActor,
  requestedDepartmentId: number | string | null | undefined,
): number | string | null {
  if (actor.role === "program_chair") return actor.departmentId;
  if (actor.role === "admin" && requestedDepartmentId != null && String(requestedDepartmentId).trim()) {
    return requestedDepartmentId;
  }
  return null;
}

export function canUseSubjectForSchedule(
  actor: DepartmentActor,
  subjectDepartmentId: number | string | null,
  requestedSubjectId: number | string,
  existingSubjectId?: number | string | null,
): boolean {
  if (actor.role === "admin") return true;
  if (actor.role !== "program_chair") return false;
  if (existingSubjectId != null && String(requestedSubjectId) === String(existingSubjectId)) return true;
  return canViewSubject(actor, subjectDepartmentId);
}

export function canUseSectionForSchedule(
  actor: DepartmentActor,
  requestedSection: string | null | undefined,
  departmentSectionNames: string[],
  existingSection?: string | null,
): boolean {
  if (actor.role === "admin" || !requestedSection?.trim()) return true;
  if (actor.role !== "program_chair") return false;
  if (existingSection != null && requestedSection === existingSection) return true;
  return departmentSectionNames.some((name) => name.trim() === requestedSection.trim());
}

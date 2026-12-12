// Pure rules for academic terms (semesters). No imports, so it runs under
// `node --experimental-strip-types` and in the browser.
//
// A term is 'upcoming' (planned ahead, editable), 'active' (the current semester: attendance,
// insights) or 'archived' (read-only history). At most one term is active.

export const SEMESTERS = ["1st", "2nd", "summer"] as const;
export type Semester = (typeof SEMESTERS)[number];

export const TERM_STATUSES = ["upcoming", "active", "archived"] as const;
export type TermStatus = (typeof TERM_STATUSES)[number];

export interface AcademicTermLike {
  id?: string | number;
  academicYear: string;
  semester: string;
  status?: string;
  archivedAt?: string | null;
}

const SEMESTER_LABELS: Record<Semester, string> = {
  "1st": "1st Semester",
  "2nd": "2nd Semester",
  summer: "Summer",
};

export function isSemester(value: unknown): value is Semester {
  return typeof value === "string" && (SEMESTERS as readonly string[]).includes(value);
}

export function isTermStatus(value: unknown): value is TermStatus {
  return typeof value === "string" && (TERM_STATUSES as readonly string[]).includes(value);
}

/** "2025-2026": two four-digit years, the second one year after the first. */
export function isValidAcademicYear(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^(\d{4})-(\d{4})$/.exec(value.trim());
  return Boolean(match) && Number(match![2]) === Number(match![1]) + 1;
}

export function semesterLabel(semester: string): string {
  return isSemester(semester) ? SEMESTER_LABELS[semester] : semester;
}

/** "AY 2025-2026 · 1st Semester" / "AY 2025-2026 · Summer". Used as the typed confirmation text. */
export function formatTermLabel(term: Pick<AcademicTermLike, "academicYear" | "semester">): string {
  return `AY ${term.academicYear} · ${semesterLabel(term.semester)}`;
}

/** Normalizes a typed confirmation: trims, collapses spaces, accepts "-" or "|" for "·", ignores case. */
export function normalizeTermLabel(value: string): string {
  return String(value ?? "")
    .trim()
    .replace(/\s*[·|•-]\s*(?=(1st|2nd|summer))/i, " · ")
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function termLabelMatches(typed: string, term: Pick<AcademicTermLike, "academicYear" | "semester">): boolean {
  return normalizeTermLabel(typed) === normalizeTermLabel(formatTermLabel(term));
}

function nextAcademicYear(academicYear: string): string {
  const start = Number(academicYear.slice(0, 4)) + 1;
  return `${start}-${start + 1}`;
}

/** The term after `term`: 1st -> 2nd; 2nd -> summer (if included) or next year's 1st; summer -> next year's 1st. */
export function suggestNextTerm(
  term: Pick<AcademicTermLike, "academicYear" | "semester">,
  { includeSummer = false }: { includeSummer?: boolean } = {},
): { academicYear: string; semester: Semester } {
  if (term.semester === "1st") return { academicYear: term.academicYear, semester: "2nd" };
  if (term.semester === "2nd" && includeSummer) return { academicYear: term.academicYear, semester: "summer" };
  return { academicYear: nextAcademicYear(term.academicYear), semester: "1st" };
}

/** Chronological order: academic year, then 1st < 2nd < summer. */
export function compareTerms(
  left: Pick<AcademicTermLike, "academicYear" | "semester">,
  right: Pick<AcademicTermLike, "academicYear" | "semester">,
): number {
  if (left.academicYear !== right.academicYear) return left.academicYear < right.academicYear ? -1 : 1;
  return SEMESTERS.indexOf(left.semester as Semester) - SEMESTERS.indexOf(right.semester as Semester);
}

/** Only archived terms are read-only. */
export function isTermWritable(term: Pick<AcademicTermLike, "status"> | null | undefined): boolean {
  return Boolean(term) && term!.status !== "archived";
}

/**
 * True when `target` is chronologically older than the most recently archived term
 * (the archived term with the latest archivedAt). Reactivating such a term needs a typed confirmation.
 */
export function isOlderThanLatestArchived(target: AcademicTermLike, terms: readonly AcademicTermLike[]): boolean {
  const latest = terms
    .filter((term) => term.status === "archived" && term.archivedAt && String(term.id) !== String(target.id))
    .sort((left, right) => String(right.archivedAt).localeCompare(String(left.archivedAt)))[0];
  return Boolean(latest) && compareTerms(target, latest) < 0;
}

/**
 * Value of ACADEMIC_TERM_NOTIFICATIONS: "off" (any case, surrounding spaces ignored) skips the
 * "new active semester" announcement on rollover / Make active. Unset or anything else keeps it on.
 * The audit entry is recorded either way.
 */
export function termNotificationsEnabled(setting: string | undefined | null): boolean {
  return String(setting ?? "").trim().toLowerCase() !== "off";
}

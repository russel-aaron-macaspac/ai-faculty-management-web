export type AcademicTermStatus = 'upcoming' | 'active' | 'archived';

/** An academic term (semester) as returned by /api/academic-terms. */
export interface AcademicTerm {
  id: string;
  academicYear: string;
  semester: '1st' | '2nd' | 'summer' | string;
  status: AcademicTermStatus;
  startsOn: string | null;
  endsOn: string | null;
  archivedAt: string | null;
  archivedBy: string | null;
  createdAt: string | null;
  /** "AY 2025-2026 · 1st Semester" */
  label: string;
}

export interface TermSummary {
  classes: { total: number; approved: number; rejected: number; pending: number; byStatus: Record<string, number> };
  waitlistWaiting: number;
}

export interface RolloverPreview {
  activeTerm: AcademicTerm | null;
  summary: TermSummary | null;
  suggestions: {
    withoutSummer: { academicYear: string; semester: string };
    withSummer: { academicYear: string; semester: string };
  } | null;
  upcomingTerms: Array<AcademicTerm & { plannedClasses: number }>;
}

export interface ActivationResult {
  activeTerm: AcademicTerm | null;
  previousTerm: AcademicTerm | null;
  changed: boolean;
}

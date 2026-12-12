'use client';

import { Archive, CalendarClock, CalendarRange, Loader2 } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';
import type { UseAcademicTermResult } from '@/hooks/useAcademicTerm';
import type { AcademicTerm, AcademicTermStatus } from '@/types/academicTerm';

const STATUS_STYLES: Record<AcademicTermStatus, { label: string; className: string }> = {
  active: { label: 'Active', className: 'border-emerald-200 bg-emerald-50 text-emerald-800' },
  upcoming: { label: 'Upcoming', className: 'border-sky-200 bg-sky-50 text-sky-800' },
  archived: { label: 'Archived', className: 'border-slate-300 bg-slate-100 text-slate-700' },
};

export function TermStatusPill({ status, className }: Readonly<{ status: AcademicTermStatus; className?: string }>) {
  const style = STATUS_STYLES[status] ?? STATUS_STYLES.archived;
  return (
    <span className={cn('inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide', style.className, className)}>
      {style.label}
    </span>
  );
}

/**
 * The semester a page is showing, in large type next to the page title, so nobody edits the
 * wrong semester by accident.
 */
export function TermBadge({ term, loading, className }: Readonly<{ term: AcademicTerm | null; loading?: boolean; className?: string }>) {
  if (loading && !term) {
    return (
      <span className={cn('inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-500', className)}>
        <Loader2 className="h-4 w-4 animate-spin" /> Loading semester…
      </span>
    );
  }
  if (!term) {
    return (
      <span className={cn('inline-flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-sm font-semibold text-amber-900', className)}>
        No active semester
      </span>
    );
  }
  const tone = term.status === 'archived'
    ? 'border-slate-300 bg-slate-100 text-slate-800'
    : term.status === 'upcoming'
      ? 'border-sky-300 bg-sky-50 text-sky-900'
      : 'border-emerald-300 bg-emerald-50 text-emerald-900';
  return (
    <span
      className={cn('inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-semibold sm:text-base', tone, className)}
      aria-label={`Semester: ${term.label}, ${term.status}`}
    >
      <CalendarRange className="h-4 w-4 shrink-0" />
      <span>{term.label}</span>
      <TermStatusPill status={term.status} />
    </span>
  );
}

/** Semester picker (Active / Upcoming / Archived) with the matching banner below it. */
export function TermSelector({
  academicTerm,
  className,
  showBanner = true,
  label = 'Semester',
}: Readonly<{
  academicTerm: UseAcademicTermResult;
  className?: string;
  showBanner?: boolean;
  label?: string;
}>) {
  const { terms, selectedTerm, loading, error, setTermId } = academicTerm;
  const byId = new Map(terms.map((term) => [term.id, term]));
  const ordered = [
    ...terms.filter((term) => term.status === 'active'),
    ...terms.filter((term) => term.status === 'upcoming'),
    ...terms.filter((term) => term.status === 'archived'),
  ];

  return (
    <div className={cn('space-y-2', className)}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-slate-700">{label}</span>
        <div className="min-w-[260px]">
          <Select
            value={selectedTerm?.id ?? ''}
            onValueChange={(value) => setTermId(value ? String(value) : null)}
            disabled={loading || terms.length === 0}
          >
            <SelectTrigger size="sm" aria-label="Select semester">
              <SelectValue placeholder={loading ? 'Loading semesters…' : 'No semesters'}>
                {(value: string | null) => {
                  const term = value ? byId.get(String(value)) : null;
                  return term ? `${term.label} (${term.status})` : loading ? 'Loading semesters…' : 'Select a semester';
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {ordered.map((term) => (
                <SelectItem key={term.id} value={term.id}>
                  <span className="flex w-full items-center justify-between gap-3">
                    <span>{term.label}</span>
                    <TermStatusPill status={term.status} />
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>
      {error && <p className="text-sm text-rose-700">{error}</p>}
      {showBanner && selectedTerm?.status === 'archived' && (
        <div className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status">
          <Archive className="mt-0.5 h-4 w-4 shrink-0" />
          <span><strong>Archived semester — view only.</strong> Classes, approvals and the waiting list can&apos;t be changed. Pick the active or an upcoming semester to make changes.</span>
        </div>
      )}
      {showBanner && selectedTerm?.status === 'upcoming' && (
        <div className="flex items-start gap-2 rounded-lg border border-sky-300 bg-sky-50 px-3 py-2 text-sm text-sky-900" role="status">
          <CalendarClock className="mt-0.5 h-4 w-4 shrink-0" />
          <span><strong>Planning ahead: upcoming semester.</strong> Classes you add here belong to {selectedTerm.label}, not the current semester. They don&apos;t affect attendance until this semester becomes active.</span>
        </div>
      )}
    </div>
  );
}

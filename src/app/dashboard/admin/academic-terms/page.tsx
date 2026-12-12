'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { RouteGuard } from '@/components/RouteGuard';
import { Button, buttonVariants } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { TermStatusPill } from '@/components/TermSelector';
import { refreshAcademicTerms } from '@/hooks/useAcademicTerm';
import { academicTermService } from '@/services/academicTermService';
import { toast } from '@/lib/toast';
import {
  SEMESTERS,
  compareTerms,
  formatTermLabel,
  isOlderThanLatestArchived,
  isValidAcademicYear,
  semesterLabel,
  termLabelMatches,
} from '@/lib/academicTermRules';
import type { AcademicTerm, RolloverPreview } from '@/types/academicTerm';
import { AlertTriangle, ArrowRight, CalendarRange, Eye, Loader2, Plus, RotateCcw, Trash2 } from 'lucide-react';

type TermError = Error & { status?: number; code?: string };

const SELECT_CLASS = 'h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 shadow-sm outline-none transition focus:border-[#D4A017] focus:ring-4 focus:ring-[#D4A017]/10';
const STATUS_ORDER: Record<string, number> = { active: 0, upcoming: 1, archived: 2 };

const errorMessage = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);
const errorCode = (error: unknown) => (error as TermError | null)?.code;
const formatDate = (value: string | null) => (value ? new Date(value).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '—');

export default function AcademicTermsPage() {
  return (
    <RouteGuard requiredRoles={['admin']} fallbackPath="/dashboard/faculty">
      <AcademicTermsContent />
    </RouteGuard>
  );
}

function AcademicTermsContent() {
  const [terms, setTerms] = useState<AcademicTerm[]>([]);
  const [preview, setPreview] = useState<RolloverPreview | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [rolloverOpen, setRolloverOpen] = useState(false);
  const [activateTarget, setActivateTarget] = useState<AcademicTerm | null>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<AcademicTerm | null>(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    setLoadError(null);
    try {
      const [list, rollover] = await Promise.all([academicTermService.list(), academicTermService.getRolloverPreview()]);
      setTerms(list.terms);
      setPreview(rollover);
    } catch (error) {
      setLoadError(errorMessage(error, 'Could not load the semesters.'));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  /** After any change: reload this page and every term selector in the tab. */
  const afterChange = useCallback(async () => {
    refreshAcademicTerms();
    await load();
  }, [load]);

  /** Someone else changed the active semester since this page loaded. */
  const handleStale = useCallback(async (message: string) => {
    toast({ title: 'The active semester changed', description: `${message} The page has been refreshed; review the semesters and try again.`, type: 'error' });
    await afterChange();
  }, [afterChange]);

  const activeTerm = preview?.activeTerm ?? terms.find((term) => term.status === 'active') ?? null;
  const plannedById = useMemo(
    () => new Map((preview?.upcomingTerms ?? []).map((term) => [term.id, term.plannedClasses])),
    [preview],
  );
  const sortedTerms = useMemo(
    () => [...terms].sort((left, right) => (STATUS_ORDER[left.status] - STATUS_ORDER[right.status]) || compareTerms(right, left)),
    [terms],
  );
  const summary = preview?.summary;

  return (
    <div className="max-w-5xl space-y-6">
      <div className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-[0.24em] text-[#D4A017]">Administration</p>
        <h1 className="text-3xl font-semibold tracking-tight text-slate-900">Academic Terms</h1>
        <p className="text-slate-500">
          Plan the next semester ahead of time, then close the current one and make the next one active. Archived semesters stay viewable but can&apos;t be changed.
        </p>
      </div>

      {loadError && (
        <div className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800" role="alert">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="space-y-2">
            <p>{loadError}</p>
            <Button type="button" size="sm" variant="outline" onClick={() => void load()}>Try again</Button>
          </div>
        </div>
      )}

      <section className="surface-panel rounded-[12px] p-6 md:p-8">
        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CalendarRange className="h-5 w-5 text-[#D4A017]" />
            <h2 className="font-semibold text-slate-900">Active semester</h2>
          </div>
          <Button type="button" onClick={() => setRolloverOpen(true)} disabled={isLoading || !activeTerm}>
            <ArrowRight className="h-4 w-4" />
            Roll over to next semester
          </Button>
        </div>
        {isLoading && !preview ? (
          <p className="text-sm text-slate-500">Loading…</p>
        ) : activeTerm ? (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-2xl font-semibold text-slate-900">{activeTerm.label}</span>
              <TermStatusPill status={activeTerm.status} />
            </div>
            {(activeTerm.startsOn || activeTerm.endsOn) && (
              <p className="text-sm text-slate-500">{formatDate(activeTerm.startsOn)} – {formatDate(activeTerm.endsOn)}</p>
            )}
            {summary && (
              <dl className="grid gap-3 sm:grid-cols-5">
                <Stat label="Classes" value={summary.classes.total} />
                <Stat label="Approved" value={summary.classes.approved} />
                <Stat label="Pending approval" value={summary.classes.pending} />
                <Stat label="Rejected" value={summary.classes.rejected} />
                <Stat label="On waiting list" value={summary.waitlistWaiting} />
              </dl>
            )}
          </div>
        ) : (
          <p className="text-sm text-slate-500">No semester is active. Use <strong>Make active</strong> on a semester below.</p>
        )}

        {(preview?.upcomingTerms.length ?? 0) > 0 && (
          <div className="mt-6 space-y-2 border-t border-slate-200 pt-5">
            <h3 className="text-sm font-semibold text-slate-700">Planned ahead</h3>
            <ul className="space-y-1 text-sm text-slate-600">
              {preview!.upcomingTerms.map((term) => (
                <li key={term.id} className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-slate-900">{term.label}</span>
                  <TermStatusPill status={term.status} />
                  <span>{term.plannedClasses} class{term.plannedClasses === 1 ? '' : 'es'} planned</span>
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section className="surface-panel rounded-[12px] p-6 md:p-8">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <CalendarRange className="h-5 w-5 text-[#D4A017]" />
            <h2 className="font-semibold text-slate-900">All semesters</h2>
            <span className="text-sm text-slate-500">({terms.length})</span>
          </div>
          <Button type="button" variant="outline" onClick={() => setAddOpen(true)} disabled={isLoading}>
            <Plus className="h-4 w-4" />
            Add upcoming semester
          </Button>
        </div>
        {isLoading && terms.length === 0 ? <p className="text-sm text-slate-500">Loading semesters…</p> : (
          <div className="divide-y divide-slate-200 border-y border-slate-200">
            {sortedTerms.map((term) => {
              const planned = plannedById.get(term.id);
              return (
                <div key={term.id} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-slate-900">{term.label}</span>
                      <TermStatusPill status={term.status} />
                    </div>
                    <p className="text-sm text-slate-500">
                      {term.startsOn || term.endsOn ? `${formatDate(term.startsOn)} – ${formatDate(term.endsOn)}` : 'No dates set'}
                      {term.status === 'archived' && term.archivedAt ? ` · archived ${formatDate(term.archivedAt)}` : ''}
                      {term.status === 'upcoming' && planned !== undefined ? ` · ${planned} class${planned === 1 ? '' : 'es'} planned` : ''}
                    </p>
                  </div>
                  <div className="flex shrink-0 flex-wrap gap-2">
                    <Link href={`/schedule-loading?termId=${term.id}`} className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                      <Eye className="h-3.5 w-3.5" />
                      View schedules
                    </Link>
                    {term.status !== 'active' && (
                      <Button type="button" variant="outline" size="sm" onClick={() => setActivateTarget(term)}>
                        <RotateCcw className="h-3.5 w-3.5" />
                        Make active
                      </Button>
                    )}
                    {term.status === 'upcoming' && (
                      <Button type="button" variant="destructive" size="sm" onClick={() => setDeleteTarget(term)} disabled={(planned ?? 0) > 0} title={(planned ?? 0) > 0 ? 'Only semesters without classes can be deleted' : undefined}>
                        <Trash2 className="h-3.5 w-3.5" />
                        Delete
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {rolloverOpen && preview?.activeTerm && (
        <RolloverDialog
          preview={preview}
          terms={terms}
          onClose={() => setRolloverOpen(false)}
          onDone={afterChange}
          onStale={handleStale}
        />
      )}
      {activateTarget && (
        <ActivateDialog
          target={activateTarget}
          activeTerm={activeTerm}
          terms={terms}
          onClose={() => setActivateTarget(null)}
          onDone={afterChange}
          onStale={handleStale}
        />
      )}
      {addOpen && (
        <AddTermDialog
          suggestion={preview?.suggestions?.withoutSummer ?? null}
          onClose={() => setAddOpen(false)}
          onDone={afterChange}
        />
      )}
      {deleteTarget && (
        <DeleteTermDialog target={deleteTarget} onClose={() => setDeleteTarget(null)} onDone={afterChange} />
      )}
    </div>
  );
}

function Stat({ label, value }: Readonly<{ label: string; value: number }>) {
  return (
    <div className="rounded-xl border border-slate-200 bg-slate-50 px-4 py-3">
      <dt className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</dt>
      <dd className="mt-1 text-xl font-semibold text-slate-900">{value}</dd>
    </div>
  );
}

function DialogError({ message }: Readonly<{ message: string | null }>) {
  if (!message) return null;
  return (
    <div className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800" role="alert">
      <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
      <p>{message}</p>
    </div>
  );
}

function SemesterFields({
  idPrefix,
  academicYear,
  semester,
  startsOn,
  endsOn,
  onChange,
}: Readonly<{
  idPrefix: string;
  academicYear: string;
  semester: string;
  startsOn: string;
  endsOn: string;
  onChange: (patch: Partial<{ academicYear: string; semester: string; startsOn: string; endsOn: string }>) => void;
}>) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-year`}>Academic year</Label>
        <Input id={`${idPrefix}-year`} value={academicYear} onChange={(event) => onChange({ academicYear: event.target.value })} placeholder="e.g. 2026-2027" />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-semester`}>Semester</Label>
        <select id={`${idPrefix}-semester`} className={SELECT_CLASS} value={semester} onChange={(event) => onChange({ semester: event.target.value })}>
          {SEMESTERS.map((value) => <option key={value} value={value}>{semesterLabel(value)}</option>)}
        </select>
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-start`}>Starts on (optional)</Label>
        <Input id={`${idPrefix}-start`} type="date" value={startsOn} onChange={(event) => onChange({ startsOn: event.target.value })} />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-end`}>Ends on (optional)</Label>
        <Input id={`${idPrefix}-end`} type="date" value={endsOn} onChange={(event) => onChange({ endsOn: event.target.value })} />
      </div>
    </div>
  );
}

function datesError(startsOn: string, endsOn: string): string | null {
  return startsOn && endsOn && startsOn >= endsOn ? 'The start date must be before the end date.' : null;
}

/** Three steps: choose the next semester → review what happens → type its name to confirm. */
function RolloverDialog({
  preview,
  terms,
  onClose,
  onDone,
  onStale,
}: Readonly<{
  preview: RolloverPreview;
  terms: AcademicTerm[];
  onClose: () => void;
  onDone: () => Promise<void>;
  onStale: (message: string) => Promise<void>;
}>) {
  const outgoing = preview.activeTerm!;
  const upcoming = preview.upcomingTerms;
  const [step, setStep] = useState<1 | 2 | 3>(1);
  // An upcoming semester that was planned ahead is the natural choice; otherwise a new one.
  const [choice, setChoice] = useState<string>(upcoming[0]?.id ?? 'new');
  const [includeSummer, setIncludeSummer] = useState(false);
  const suggestion = (includeSummer ? preview.suggestions?.withSummer : preview.suggestions?.withoutSummer) ?? null;
  const [form, setForm] = useState({
    academicYear: preview.suggestions?.withoutSummer.academicYear ?? '',
    semester: preview.suggestions?.withoutSummer.semester ?? '1st',
    startsOn: '',
    endsOn: '',
  });
  const [confirmText, setConfirmText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const chosenUpcoming = upcoming.find((term) => term.id === choice) ?? null;
  const target = chosenUpcoming
    ? { academicYear: chosenUpcoming.academicYear, semester: chosenUpcoming.semester }
    : { academicYear: form.academicYear.trim(), semester: form.semester };
  const targetLabel = formatTermLabel(target);
  // Typing a new semester that already exists reuses it (the server does the same).
  const existing = terms.find((term) => term.academicYear === target.academicYear && term.semester === target.semester) ?? null;
  const plannedClasses = existing ? (upcoming.find((term) => term.id === existing.id)?.plannedClasses ?? 0) : 0;
  const summary = preview.summary;

  const chooseError = (() => {
    if (!isValidAcademicYear(target.academicYear)) return 'Enter the academic year as two consecutive years, e.g. 2026-2027.';
    if (existing?.status === 'active') return `${targetLabel} is already the active semester.`;
    if (existing?.status === 'archived') return `${targetLabel} is archived. Use "Make active" in the semester list to reopen it.`;
    if (!chosenUpcoming) return datesError(form.startsOn, form.endsOn);
    return null;
  })();

  const applySuggestion = (withSummer: boolean) => {
    setIncludeSummer(withSummer);
    const next = withSummer ? preview.suggestions?.withSummer : preview.suggestions?.withoutSummer;
    if (next) setForm((current) => ({ ...current, academicYear: next.academicYear, semester: next.semester }));
  };

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const result = await academicTermService.rollover({
        academicYear: target.academicYear,
        semester: target.semester,
        startsOn: chosenUpcoming ? null : form.startsOn || null,
        endsOn: chosenUpcoming ? null : form.endsOn || null,
        confirmLabel: confirmText,
        expectedCurrentTermId: outgoing.id,
      });
      toast({
        title: result.changed ? 'Semester rolled over' : 'Already done',
        description: result.changed
          ? `${result.activeTerm?.label ?? targetLabel} is now active. ${outgoing.label} is archived and read-only.`
          : `${result.activeTerm?.label ?? targetLabel} was already the active semester.`,
        type: 'success',
      });
      onClose();
      await onDone();
    } catch (submitError) {
      if (errorCode(submitError) === 'STALE_TERM') {
        onClose();
        await onStale(errorMessage(submitError, 'The active semester changed.'));
        return;
      }
      setError(errorMessage(submitError, 'The rollover failed. Nothing was changed.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !submitting) onClose(); }}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-[#D4A017]">Step {step} of 3</p>
          <DialogTitle>
            {step === 1 ? 'Choose the next semester' : step === 2 ? 'Review the rollover' : 'Confirm the rollover'}
          </DialogTitle>
          <DialogDescription>
            Closing <strong>{outgoing.label}</strong>. Nothing is copied: the next semester keeps only the classes already planned in it.
          </DialogDescription>
        </DialogHeader>

        {step === 1 && (
          <div className="space-y-4">
            <fieldset className="space-y-2">
              <legend className="sr-only">Next semester</legend>
              {upcoming.map((term) => (
                <label key={term.id} className="flex cursor-pointer items-center gap-3 rounded-xl border border-slate-200 p-3 text-sm has-[:checked]:border-[#D4A017] has-[:checked]:bg-amber-50/50">
                  <input type="radio" name="rollover-target" value={term.id} checked={choice === term.id} onChange={() => setChoice(term.id)} />
                  <span className="flex-1">
                    <span className="font-medium text-slate-900">{term.label}</span>
                    <span className="block text-slate-500">Planned ahead · {term.plannedClasses} class{term.plannedClasses === 1 ? '' : 'es'}</span>
                  </span>
                </label>
              ))}
              <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-slate-200 p-3 text-sm has-[:checked]:border-[#D4A017] has-[:checked]:bg-amber-50/50">
                <input type="radio" name="rollover-target" value="new" checked={choice === 'new'} onChange={() => setChoice('new')} />
                <span className="font-medium text-slate-900">{upcoming.length > 0 ? 'A different semester' : 'New semester'}</span>
              </label>
            </fieldset>

            {choice === 'new' && (
              <div className="space-y-4 rounded-xl border border-slate-200 p-4">
                {preview.suggestions && (
                  <label className="flex items-center gap-2 text-sm text-slate-700">
                    <input type="checkbox" checked={includeSummer} onChange={(event) => applySuggestion(event.target.checked)} />
                    This school year has a summer term
                    {suggestion && <span className="text-slate-500">(suggests {formatTermLabel(suggestion)})</span>}
                  </label>
                )}
                <SemesterFields
                  idPrefix="rollover"
                  {...form}
                  onChange={(patch) => setForm((current) => ({ ...current, ...patch }))}
                />
              </div>
            )}
            {chooseError && target.academicYear && <DialogError message={chooseError} />}
          </div>
        )}

        {step === 2 && (
          <div className="space-y-3 text-sm text-slate-700">
            <div className="rounded-xl border border-slate-200 p-4">
              <p className="font-semibold text-slate-900">{outgoing.label} → archived (view only)</p>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                <li>{summary?.classes.total ?? 0} classes become read-only: they stay viewable and exportable but can&apos;t be edited or deleted.</li>
                {(summary?.classes.pending ?? 0) > 0 && (
                  <li className="text-amber-800">
                    {summary!.classes.pending} class{summary!.classes.pending === 1 ? ' is' : 'es are'} still pending approval and will be frozen as-is.
                  </li>
                )}
                <li>{summary?.waitlistWaiting ?? 0} waiting-list entr{summary?.waitlistWaiting === 1 ? 'y' : 'ies'} will be marked expired.</li>
              </ul>
            </div>
            <div className="rounded-xl border border-slate-200 p-4">
              <p className="font-semibold text-slate-900">{targetLabel} → active</p>
              <ul className="mt-2 list-disc space-y-1 pl-5">
                <li>{existing ? `${plannedClasses} class${plannedClasses === 1 ? '' : 'es'} already planned in it.` : 'A new, empty semester will be created.'}</li>
                <li>Attendance and insights switch to this semester.</li>
              </ul>
            </div>
            <p className="text-slate-500">If this was a mistake, use <strong>Make active</strong> on {outgoing.label} with &quot;Back to upcoming&quot; to undo it.</p>
          </div>
        )}

        {step === 3 && (
          <div className="space-y-3">
            <Label htmlFor="rollover-confirm">Type <strong>{targetLabel}</strong> to confirm</Label>
            <Input id="rollover-confirm" value={confirmText} onChange={(event) => setConfirmText(event.target.value)} placeholder={targetLabel} autoComplete="off" autoFocus />
            <DialogError message={error} />
          </div>
        )}

        <DialogFooter>
          {step === 1 ? (
            <DialogClose render={<Button type="button" variant="outline" />}>Cancel</DialogClose>
          ) : (
            <Button type="button" variant="outline" onClick={() => setStep(step === 3 ? 2 : 1)} disabled={submitting}>Back</Button>
          )}
          {step < 3 ? (
            <Button type="button" onClick={() => setStep(step === 1 ? 2 : 3)} disabled={step === 1 && Boolean(chooseError)}>
              Continue
            </Button>
          ) : (
            <Button type="button" onClick={() => void submit()} disabled={submitting || !termLabelMatches(confirmText, target)}>
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <ArrowRight className="h-4 w-4" />}
              {submitting ? 'Rolling over…' : `Make ${targetLabel} active`}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ActivateDialog({
  target,
  activeTerm,
  terms,
  onClose,
  onDone,
  onStale,
}: Readonly<{
  target: AcademicTerm;
  activeTerm: AcademicTerm | null;
  terms: AcademicTerm[];
  onClose: () => void;
  onDone: () => Promise<void>;
  onStale: (message: string) => Promise<void>;
}>) {
  // Reopening an archived semester usually means undoing a rollover: send the current one back.
  const [outgoingStatus, setOutgoingStatus] = useState<'archived' | 'upcoming'>(target.status === 'archived' ? 'upcoming' : 'archived');
  const [needsConfirm, setNeedsConfirm] = useState(() => isOlderThanLatestArchived(target, terms));
  const [confirmText, setConfirmText] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const result = await academicTermService.activate(target.id, {
        expectedCurrentTermId: activeTerm?.id ?? null,
        outgoingStatus,
        ...(needsConfirm ? { confirmLabel: confirmText } : {}),
      });
      const previous = result.previousTerm;
      toast({
        title: result.changed ? 'Active semester changed' : 'Already active',
        description: result.changed
          ? `${result.activeTerm?.label ?? target.label} is now active.${previous ? ` ${previous.label} is now ${previous.status}.` : ''}`
          : `${target.label} was already the active semester.`,
        type: 'success',
      });
      onClose();
      await onDone();
    } catch (submitError) {
      const code = errorCode(submitError);
      if (code === 'STALE_TERM') {
        onClose();
        await onStale(errorMessage(submitError, 'The active semester changed.'));
        return;
      }
      if (code === 'CONFIRM_REQUIRED') setNeedsConfirm(true);
      setError(errorMessage(submitError, 'Could not change the active semester.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !submitting) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Make {target.label} active?</DialogTitle>
          <DialogDescription>
            {target.status === 'archived'
              ? 'This reopens an archived semester: its classes become editable again and its expired waiting-list entries return to the list.'
              : 'Attendance and insights will switch to this semester. Its planned classes are kept.'}
          </DialogDescription>
        </DialogHeader>

        {activeTerm ? (
          <fieldset className="space-y-2 text-sm">
            <legend className="mb-1 font-medium text-slate-700">What happens to {activeTerm.label}?</legend>
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-3 has-[:checked]:border-[#D4A017] has-[:checked]:bg-amber-50/50">
              <input type="radio" name="outgoing-status" className="mt-1" checked={outgoingStatus === 'upcoming'} onChange={() => setOutgoingStatus('upcoming')} />
              <span>
                <span className="font-medium text-slate-900">Back to upcoming (undo rollover)</span>
                <span className="block text-slate-500">It stays editable, ready to be made active again later.</span>
              </span>
            </label>
            <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-3 has-[:checked]:border-[#D4A017] has-[:checked]:bg-amber-50/50">
              <input type="radio" name="outgoing-status" className="mt-1" checked={outgoingStatus === 'archived'} onChange={() => setOutgoingStatus('archived')} />
              <span>
                <span className="font-medium text-slate-900">Archive it</span>
                <span className="block text-slate-500">It becomes view-only and its waiting-list entries expire.</span>
              </span>
            </label>
          </fieldset>
        ) : (
          <p className="text-sm text-slate-500">No semester is active right now.</p>
        )}

        {needsConfirm && (
          <div className="space-y-2">
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">
              {target.label} is older than the most recently archived semester. Make sure this is the semester you mean.
            </div>
            <Label htmlFor="activate-confirm">Type <strong>{target.label}</strong> to confirm</Label>
            <Input id="activate-confirm" value={confirmText} onChange={(event) => setConfirmText(event.target.value)} placeholder={target.label} autoComplete="off" />
          </div>
        )}
        <DialogError message={error} />

        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" disabled={submitting} />}>Cancel</DialogClose>
          <Button type="button" onClick={() => void submit()} disabled={submitting || (needsConfirm && !termLabelMatches(confirmText, target))}>
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
            {submitting ? 'Switching…' : 'Make active'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AddTermDialog({
  suggestion,
  onClose,
  onDone,
}: Readonly<{
  suggestion: { academicYear: string; semester: string } | null;
  onClose: () => void;
  onDone: () => Promise<void>;
}>) {
  const [form, setForm] = useState({
    academicYear: suggestion?.academicYear ?? '',
    semester: suggestion?.semester ?? '1st',
    startsOn: '',
    endsOn: '',
  });
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const academicYear = form.academicYear.trim();
    const validation = !isValidAcademicYear(academicYear)
      ? 'Enter the academic year as two consecutive years, e.g. 2026-2027.'
      : datesError(form.startsOn, form.endsOn);
    if (validation) {
      setError(validation);
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const term = await academicTermService.create({
        academicYear,
        semester: form.semester,
        startsOn: form.startsOn || null,
        endsOn: form.endsOn || null,
      });
      toast({ title: 'Semester added', description: `${term.label} is ready for planning. Pick it in the semester selector on Schedule Loading.`, type: 'success' });
      onClose();
      await onDone();
    } catch (submitError) {
      setError(errorMessage(submitError, 'Could not add the semester.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !submitting) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Add an upcoming semester</DialogTitle>
            <DialogDescription>Program chairs can plan classes in it before it becomes active.</DialogDescription>
          </DialogHeader>
          <SemesterFields idPrefix="add" {...form} onChange={(patch) => setForm((current) => ({ ...current, ...patch }))} />
          <DialogError message={error} />
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" disabled={submitting} />}>Cancel</DialogClose>
            <Button type="submit" disabled={submitting}>
              {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              {submitting ? 'Adding…' : 'Add semester'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function DeleteTermDialog({
  target,
  onClose,
  onDone,
}: Readonly<{ target: AcademicTerm; onClose: () => void; onDone: () => Promise<void> }>) {
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    try {
      await academicTermService.remove(target.id);
      toast({ title: 'Semester deleted', description: `${target.label} was removed.`, type: 'success' });
      onClose();
      await onDone();
    } catch (submitError) {
      setError(errorMessage(submitError, 'Could not delete the semester.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !submitting) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <div className="mb-1 flex h-11 w-11 items-center justify-center rounded-full bg-rose-50 text-rose-600">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <DialogTitle>Delete {target.label}?</DialogTitle>
          <DialogDescription>Only upcoming semesters without any classes or waiting-list entries can be deleted.</DialogDescription>
        </DialogHeader>
        <DialogError message={error} />
        <DialogFooter>
          <DialogClose render={<Button type="button" variant="outline" disabled={submitting} />}>Cancel</DialogClose>
          <Button type="button" variant="destructive" onClick={() => void submit()} disabled={submitting}>
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
            {submitting ? 'Deleting…' : 'Delete semester'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

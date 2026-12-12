'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { RouteGuard } from '@/components/RouteGuard';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/lib/toast';
import { AlertTriangle, BookOpen, Loader2, Plus, Trash2, Users } from 'lucide-react';

type Section = {
  id: string | number;
  name: string;
  department_id: number;
  year_level: number | string | null;
};

const YEAR_LEVELS = [
  { value: '1', label: '1st Year' },
  { value: '2', label: '2nd Year' },
  { value: '3', label: '3rd Year' },
  { value: '4', label: '4th Year' },
];

const getYearLevelLabel = (yearLevel: number | string | null | undefined) =>
  YEAR_LEVELS.find((option) => option.value === String(yearLevel ?? '').trim())?.label ?? 'Year not set';

function SectionManagementContent() {
  const [sections, setSections] = useState<Section[]>([]);
  const [name, setName] = useState('');
  const [yearLevel, setYearLevel] = useState('');
  const [selectedYear, setSelectedYear] = useState('all');
  const [loadError, setLoadError] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [sectionToDelete, setSectionToDelete] = useState<Section | null>(null);
  const [deleteError, setDeleteError] = useState('');
  const [deletingSectionId, setDeletingSectionId] = useState<string | null>(null);

  const loadSections = useCallback(async () => {
    setIsLoading(true);
    setLoadError('');
    try {
      const response = await fetch('/api/scheduling/sections');
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error || 'Unable to load sections.');
      if (!Array.isArray(payload?.data)) throw new Error('The sections response was invalid.');
      setSections(payload.data);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : 'Unable to load sections.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadSections();
  }, [loadSections]);

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      toast({ title: 'Enter a section name', type: 'error' });
      return;
    }
    const selectedYearLevel = Number(yearLevel);
    if (!YEAR_LEVELS.some((option) => option.value === String(selectedYearLevel))) {
      toast({ title: 'Choose a valid year level', description: 'Select a year from 1st to 4th year.', type: 'error' });
      return;
    }
    if (sections.some((section) => section.name.toLowerCase() === trimmedName.toLowerCase())) {
      toast({ title: 'Section already exists', description: 'Choose a different section name.', type: 'error' });
      return;
    }

    setIsSaving(true);
    try {
      const response = await fetch('/api/scheduling/sections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: trimmedName, yearLevel: selectedYearLevel }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error || 'Unable to add the section.');

      setName('');
      setYearLevel('');
      toast({ title: 'Section added', description: `${payload.data.name} is available for scheduling.`, type: 'success' });
      await loadSections();
    } catch (error) {
      toast({ title: 'Section could not be added', description: error instanceof Error ? error.message : 'Please try again.', type: 'error' });
    } finally {
      setIsSaving(false);
    }
  };

  const filteredSections = sections.filter((section) => {
    if (selectedYear === 'all') return true;
    if (selectedYear === 'unassigned') return section.year_level == null;
    return String(section.year_level ?? '').trim() === selectedYear;
  });

  const openDeleteDialog = (section: Section) => {
    setSectionToDelete(section);
    setDeleteError('');
  };

  const handleDelete = async () => {
    if (!sectionToDelete) return;
    const section = sectionToDelete;
    setDeletingSectionId(String(section.id));
    setDeleteError('');
    try {
      const response = await fetch(`/api/scheduling/sections/${section.id}`, { method: 'DELETE' });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error || 'Unable to delete the section.');

      setSections((currentSections) => currentSections.filter((currentSection) => currentSection.id !== section.id));
      setSectionToDelete(null);
      toast({ title: 'Section deleted', description: `${section.name} was removed.`, type: 'success' });
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : 'Unable to delete the section. Please try again.');
    } finally {
      setDeletingSectionId(null);
    }
  };

  return (
    <div className="w-full space-y-6">
      <header className="flex flex-col gap-5 rounded-2xl border border-slate-200 bg-gradient-to-br from-white via-white to-slate-50 p-6 shadow-sm sm:flex-row sm:items-center sm:justify-between sm:p-8">
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-[0.24em] text-[#B8860B]">Scheduling</p>
          <h1 className="text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">Manage Sections</h1>
          <p className="max-w-2xl text-sm leading-6 text-slate-600 sm:text-base">
            Create class groups for your program as enrollment demand grows, then schedule their subjects.
          </p>
        </div>
        <div className="flex min-w-48 items-center gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
            <Users className="h-5 w-5" />
          </span>
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Your sections</p>
            <p className="text-2xl font-semibold leading-7 text-slate-900" aria-live="polite">
              {isLoading ? '...' : sections.length}
            </p>
          </div>
        </div>
      </header>

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(280px,0.85fr)_minmax(0,1.8fr)]">
        <section className="surface-panel rounded-2xl p-5 sm:p-6">
          <div className="mb-5 flex items-center gap-3">
            <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-amber-50 text-amber-700">
              <Plus className="h-5 w-5" />
            </span>
            <div>
              <h2 className="font-semibold text-slate-900">Add a section</h2>
              <p className="mt-0.5 text-sm text-slate-500">Set the year level used to match subjects during automatic scheduling.</p>
            </div>
          </div>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="sectionName">Section name</Label>
              <Input
                id="sectionName"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="e.g. BSIT1C"
                maxLength={60}
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="sectionYearLevel">Year level</Label>
              <select
                id="sectionYearLevel"
                className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 shadow-sm outline-none transition focus:border-[#D4A017] focus:ring-4 focus:ring-[#D4A017]/10"
                value={yearLevel}
                onChange={(event) => setYearLevel(event.target.value)}
                required
              >
                <option value="">Choose a year level</option>
                {YEAR_LEVELS.map((option) => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
            </div>
            <Button type="submit" className="w-full" disabled={isSaving || isLoading}>
              {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              {isSaving ? 'Adding section...' : 'Add section'}
            </Button>
          </form>
          <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <p className="text-sm font-medium text-slate-800">Assigned to your department</p>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              Automatic scheduling will offer subjects that match this section&apos;s year level.
            </p>
          </div>
        </section>

        <section className="surface-panel min-w-0 rounded-2xl p-5 sm:p-6">
          <div className="mb-5 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex items-center gap-3">
              <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-slate-100 text-slate-700">
                <BookOpen className="h-5 w-5" />
              </span>
              <div>
                <h2 className="font-semibold text-slate-900">Your sections</h2>
                <p className="mt-0.5 text-sm text-slate-500">Available for program scheduling</p>
              </div>
            </div>
            <div className="flex items-end gap-3">
              <label htmlFor="sectionYearFilter" className="min-w-36 space-y-1">
                <span className="block text-xs font-medium text-slate-500">Filter by year</span>
                <select
                  id="sectionYearFilter"
                  className="h-9 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-800 shadow-sm outline-none focus:border-[#D4A017] focus:ring-4 focus:ring-[#D4A017]/10"
                  value={selectedYear}
                  onChange={(event) => setSelectedYear(event.target.value)}
                >
                  <option value="all">All years</option>
                  {YEAR_LEVELS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                  <option value="unassigned">Year not set</option>
                </select>
              </label>
              {!isLoading && (
                <span className="mb-0.5 rounded-full bg-slate-100 px-3 py-1 text-sm font-medium text-slate-600">
                  {filteredSections.length}
                </span>
              )}
            </div>
          </div>
          {isLoading ? (
            <div className="grid gap-3 sm:grid-cols-2">
              {Array.from({ length: 4 }, (_, index) => (
                <div key={index} className="h-[68px] animate-pulse rounded-xl border border-slate-200 bg-slate-50" />
              ))}
            </div>
          ) : loadError ? (
            <div className="flex flex-col items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4" role="alert">
              <p className="text-sm text-rose-700">{loadError}</p>
              <Button type="button" variant="outline" onClick={() => void loadSections()}>Try again</Button>
            </div>
          ) : sections.length === 0 ? (
            <div className="flex min-h-44 flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 px-5 text-center">
              <Users className="mb-3 h-8 w-8 text-slate-400" />
              <p className="font-medium text-slate-800">No sections yet</p>
              <p className="mt-1 max-w-sm text-sm text-slate-500">Add your first section to make it available for scheduling.</p>
            </div>
          ) : filteredSections.length === 0 ? (
            <div className="flex min-h-44 flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 px-5 text-center">
              <Users className="mb-3 h-8 w-8 text-slate-400" />
              <p className="font-medium text-slate-800">No sections for this year</p>
              <p className="mt-1 max-w-sm text-sm text-slate-500">Try another year level or choose All years.</p>
            </div>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-3">
              {filteredSections.map((section, index) => (
                <li
                  key={section.id}
                  className="flex min-w-0 items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-3 transition-colors hover:border-amber-300 hover:bg-amber-50/40 sm:p-4"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-xs font-semibold text-slate-500">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-slate-900">{section.name}</p>
                      <p className={`mt-0.5 text-xs ${section.year_level == null ? 'font-medium text-amber-700' : 'text-slate-500'}`}>
                        {getYearLevelLabel(section.year_level)}
                        {section.year_level == null ? ' · excluded from automatic scheduling' : ''}
                      </p>
                    </div>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`Delete ${section.name}`}
                    title={`Delete ${section.name}`}
                    onClick={() => openDeleteDialog(section)}
                    disabled={deletingSectionId !== null}
                    className="shrink-0 text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <Dialog
        open={sectionToDelete !== null}
        onOpenChange={(open) => {
          if (!open && deletingSectionId === null) {
            setSectionToDelete(null);
            setDeleteError('');
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <div className="mb-1 flex h-11 w-11 items-center justify-center rounded-full bg-rose-50 text-rose-600">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <DialogTitle>Delete {sectionToDelete?.name}?</DialogTitle>
            <DialogDescription>
              Sections assigned to saved schedules cannot be deleted. If this section is in use, remove or reassign its schedules first.
            </DialogDescription>
          </DialogHeader>
          {deleteError ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800" role="alert">
              {deleteError}
            </div>
          ) : (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              Please confirm that you want to delete this section.
            </div>
          )}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setSectionToDelete(null)}
              disabled={deletingSectionId !== null}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => void handleDelete()}
              disabled={deletingSectionId !== null}
            >
              {deletingSectionId !== null ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {deletingSectionId !== null ? 'Deleting...' : 'Delete section'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function SectionManagementPage() {
  return (
    <RouteGuard requiredRoles={['program_chair']} fallbackPath="/dashboard/faculty">
      <SectionManagementContent />
    </RouteGuard>
  );
}

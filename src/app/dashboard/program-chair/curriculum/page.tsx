'use client';

import { RouteGuard } from '@/components/RouteGuard';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/lib/toast';
import { parseCurriculumOcrText, type CurriculumSubjectDraft } from '@/lib/curriculumImport';
import { BookOpen, Copy, FileUp, Loader2, Plus, Save, Trash2 } from 'lucide-react';
import { ChangeEvent, useEffect, useState } from 'react';

type Curriculum = {
  id: number;
  academic_year: string;
  subjects: CurriculumSubjectDraft[];
  source_curriculum_id: number | null;
  created_at: string;
};

type AvailableSubject = {
  id: string;
  code: string;
  name: string;
  year_level: number | string | null;
  units: number | null;
  lecture_units: number | null;
  lab_units: number | null;
  hours: number | null;
};

const EMPTY_SUBJECT: CurriculumSubjectDraft = {
  code: '',
  name: '',
  units: 3,
  lectureUnits: 3,
  labUnits: 0,
  hours: 3,
  yearLevel: 1,
  semester: '1st',
};

const MAX_FILE_SIZE = 20 * 1024 * 1024;
const MAX_PDF_PAGES = 20;

export default function ProgramChairCurriculumPage() {
  return (
    <RouteGuard requiredRoles={['program_chair']} fallbackPath="/dashboard/faculty">
      <CurriculumContent />
    </RouteGuard>
  );
}

function CurriculumContent() {
  const [curricula, setCurricula] = useState<Curriculum[]>([]);
  const [availableSubjects, setAvailableSubjects] = useState<AvailableSubject[]>([]);
  const [departmentName, setDepartmentName] = useState('');
  const [academicYear, setAcademicYear] = useState('');
  const [sourceCurriculumId, setSourceCurriculumId] = useState('');
  const [subjects, setSubjects] = useState<CurriculumSubjectDraft[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isScanning, setIsScanning] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [scanStatus, setScanStatus] = useState('');

  const loadCurricula = async () => {
    try {
      const [curriculaResponse, termsResponse] = await Promise.all([
        fetch('/api/program-curricula'),
        fetch('/api/academic-terms'),
      ]);
      const curriculaPayload = await curriculaResponse.json();
      const termsPayload = await termsResponse.json();
      if (!curriculaResponse.ok) throw new Error(curriculaPayload?.error || 'Unable to load program curricula.');
      if (!termsResponse.ok) throw new Error(termsPayload?.error || 'Unable to load academic years.');

      const loadedCurricula = (curriculaPayload.data || []) as Curriculum[];
      setCurricula(loadedCurricula);
      setAvailableSubjects(curriculaPayload.availableSubjects || []);
      setDepartmentName(curriculaPayload.department?.name || 'Your program');
      const activeTerm = (termsPayload.data || []).find((term: { status: string }) => term.status === 'active');
      if (!academicYear) {
        const activeYear = String(activeTerm?.academicYear || new Date().getFullYear());
        const latestCurriculumStart = loadedCurricula.reduce(
          (latest, curriculum) => Math.max(latest, Number(curriculum.academic_year.slice(0, 4))),
          0,
        );
        const nextYearStart = (latestCurriculumStart || Number(activeYear.slice(0, 4))) + 1;
        setAcademicYear(`${nextYearStart}-${nextYearStart + 1}`);
      }
    } catch (error) {
      toast({ title: 'Unable to load curricula', description: error instanceof Error ? error.message : 'Please try again.', type: 'error' });
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadCurricula();
    // Load initial curriculum data once; the academic year is then controlled by the chair.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const copyPreviousCurriculum = () => {
    const source = curricula.find((curriculum) => String(curriculum.id) === sourceCurriculumId);
    if (!source) {
      toast({ title: 'Choose a previous curriculum', description: 'Select the program curriculum you want to copy.', type: 'error' });
      return;
    }
    setSubjects(source.subjects.map((subject) => ({ ...subject })));
    toast({ title: 'Curriculum copied', description: `${source.academic_year} is ready to edit for ${academicYear || 'the new academic year'}.`, type: 'success' });
  };

  const scanFile = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > MAX_FILE_SIZE) {
      toast({ title: 'File is too large', description: 'Choose a PDF or image smaller than 20 MB.', type: 'error' });
      return;
    }
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    const isImage = file.type.startsWith('image/');
    if (!isPdf && !isImage) {
      toast({ title: 'Unsupported file', description: 'Upload a PDF or an image file.', type: 'error' });
      return;
    }

    setIsScanning(true);
    setScanStatus('Preparing OCR…');
    let worker: Awaited<ReturnType<typeof import('tesseract.js')['createWorker']>> | null = null;
    try {
      const { createWorker } = await import('tesseract.js');
      worker = await createWorker('eng');
      let text = '';

      if (isPdf) {
        const pdfjs = await import('pdfjs-dist');
        pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
        const pdf = await pdfjs.getDocument({ data: await file.arrayBuffer() }).promise;
        if (pdf.numPages > MAX_PDF_PAGES) {
          throw new Error(`This PDF has ${pdf.numPages} pages. Upload a PDF with ${MAX_PDF_PAGES} pages or fewer.`);
        }
        for (let pageNumber = 1; pageNumber <= pdf.numPages; pageNumber += 1) {
          setScanStatus(`Scanning page ${pageNumber} of ${pdf.numPages}…`);
          const page = await pdf.getPage(pageNumber);
          const viewport = page.getViewport({ scale: 1.6 });
          const canvas = document.createElement('canvas');
          canvas.width = Math.ceil(viewport.width);
          canvas.height = Math.ceil(viewport.height);
          const context = canvas.getContext('2d');
          if (!context) throw new Error('Your browser could not prepare the PDF page for scanning.');
          await page.render({ canvas, canvasContext: context, viewport }).promise;
          const result = await worker.recognize(canvas);
          text += `\n${result.data.text}`;
          canvas.width = 0;
          canvas.height = 0;
        }
      } else {
        setScanStatus('Scanning image…');
        const image = await createImageBitmap(file);
        const canvas = document.createElement('canvas');
        canvas.width = image.width;
        canvas.height = image.height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Your browser could not prepare this image for scanning.');
        context.drawImage(image, 0, 0);
        image.close();
        const result = await worker.recognize(canvas);
        text = result.data.text;
        canvas.width = 0;
        canvas.height = 0;
      }

      const extractedSubjects = parseCurriculumOcrText(text);
      if (extractedSubjects.length === 0) {
        throw new Error('No subject rows were recognized. Try a clearer image, or add the subjects manually.');
      }
      setSubjects((current) => [...current, ...extractedSubjects]);
      setScanStatus('');
      toast({ title: 'Scan complete', description: `Found ${extractedSubjects.length} subject rows. Review and correct them before saving.`, type: 'success' });
    } catch (error) {
      setScanStatus('');
      toast({ title: 'Curriculum scan failed', description: error instanceof Error ? error.message : 'Please try another file.', type: 'error' });
    } finally {
      await worker?.terminate();
      setIsScanning(false);
    }
  };

  const updateSubject = <K extends keyof CurriculumSubjectDraft>(
    index: number,
    key: K,
    value: CurriculumSubjectDraft[K],
  ) => {
    setSubjects((current) => current.map((subject, subjectIndex) => (
      subjectIndex === index ? { ...subject, [key]: value } : subject
    )));
  };

  const saveCurriculum = async () => {
    setIsSaving(true);
    try {
      const response = await fetch('/api/program-curricula', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          academicYear,
          sourceCurriculumId: sourceCurriculumId || null,
          subjects,
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error || 'Unable to save the curriculum.');
      setSubjects([]);
      setSourceCurriculumId('');
      await loadCurricula();
      toast({ title: 'Curriculum saved', description: `${departmentName} curriculum for AY ${academicYear} has been saved.`, type: 'success' });
    } catch (error) {
      toast({ title: 'Unable to save curriculum', description: error instanceof Error ? error.message : 'Please try again.', type: 'error' });
    } finally {
      setIsSaving(false);
    }
  };

  const addSubject = () => setSubjects((current) => [...current, { ...EMPTY_SUBJECT }]);

  const addExistingSubject = (subject: AvailableSubject) => {
    setSubjects((current) => {
      const alreadyAdded = current.some((draft) => (
        draft.subjectId === String(subject.id)
        || (draft.code.trim().toLowerCase() === subject.code.trim().toLowerCase()
          && draft.name.trim().toLowerCase() === subject.name.trim().toLowerCase())
      ));
      if (alreadyAdded) return current;

      const units = Number(subject.units);
      const yearLevel = Number(subject.year_level);
      return [...current, {
        subjectId: String(subject.id),
        code: subject.code,
        name: subject.name,
        units: Number.isFinite(units) && units > 0 ? units : 3,
        lectureUnits: Number(subject.lecture_units) || 0,
        labUnits: Number(subject.lab_units) || 0,
        hours: Number(subject.hours) > 0 ? Number(subject.hours) : (Number.isFinite(units) && units > 0 ? units : 3),
        yearLevel: Number.isInteger(yearLevel) && yearLevel >= 1 && yearLevel <= 6 ? yearLevel : 1,
        semester: '1st',
      }];
    });
  };

  const isSubjectInDraft = (subject: AvailableSubject) => subjects.some((draft) => (
    draft.subjectId === String(subject.id)
    || (draft.code.trim().toLowerCase() === subject.code.trim().toLowerCase()
      && draft.name.trim().toLowerCase() === subject.name.trim().toLowerCase())
  ));

  return (
    <div className="max-w-6xl space-y-6">
      <header className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-[0.24em] text-[#D4A017]">Program chair</p>
        <h1 className="text-3xl font-semibold tracking-tight text-slate-900">Curriculum Management</h1>
        <p className="text-slate-500">Build year-specific curricula for {departmentName || 'your program'} using its existing subject records.</p>
      </header>

      <section className="surface-panel space-y-5 rounded-[12px] p-6 md:p-8">
        <div className="grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <div className="space-y-2">
            <Label htmlFor="curriculumYear">New academic year</Label>
            <Input id="curriculumYear" value={academicYear} onChange={(event) => setAcademicYear(event.target.value)} placeholder="2026-2027" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="previousCurriculum">Start from a previous curriculum (optional)</Label>
            <div className="flex flex-col gap-2 sm:flex-row">
              <select
                id="previousCurriculum"
                value={sourceCurriculumId}
                onChange={(event) => setSourceCurriculumId(event.target.value)}
                className="h-11 min-w-0 flex-1 rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 shadow-sm outline-none focus:border-[#D4A017] focus:ring-4 focus:ring-[#D4A017]/10"
              >
                <option value="">Choose a saved curriculum</option>
                {curricula.map((curriculum) => (
                  <option key={curriculum.id} value={curriculum.id}>AY {curriculum.academic_year} · {curriculum.subjects.length} subjects</option>
                ))}
              </select>
              <Button type="button" variant="outline" onClick={copyPreviousCurriculum} disabled={!sourceCurriculumId}>
                <Copy className="mr-2 h-4 w-4" /> Copy subjects
              </Button>
            </div>
            <p className="text-xs text-slate-500">Copied subjects stay editable and are saved as a separate year-specific curriculum.</p>
          </div>
        </div>

        <div className="flex flex-col gap-3 rounded-xl border border-dashed border-slate-300 bg-slate-50 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <p className="font-medium text-slate-900">Scan a PDF or photo</p>
            <p className="text-sm text-slate-500">OCR runs in your browser. Review the extracted rows before saving.</p>
          </div>
          <div className="flex items-center gap-3">
            <input id="curriculumUpload" type="file" accept="application/pdf,image/*,.pdf" className="sr-only" onChange={scanFile} disabled={isScanning} />
            <Button type="button" variant="outline" disabled={isScanning} onClick={() => document.getElementById('curriculumUpload')?.click()}>
              {isScanning ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <FileUp className="mr-2 h-4 w-4" />}
              {isScanning ? scanStatus || 'Scanning…' : 'Upload and scan'}
            </Button>
          </div>
        </div>

        <div className="space-y-3 rounded-xl border border-slate-200 p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div>
              <h2 className="font-semibold text-slate-900">Existing subjects in {departmentName || 'your program'}</h2>
              <p className="text-sm text-slate-500">Choose saved subjects to include in this curriculum.</p>
            </div>
            <span className="text-sm text-slate-500">{availableSubjects.length} subjects</span>
          </div>
          {isLoading ? <p className="text-sm text-slate-500">Loading your program subjects…</p> : availableSubjects.length === 0 ? (
            <p className="text-sm text-slate-500">No saved subjects were found for this program. You can scan or add subjects manually.</p>
          ) : (
            <div className="max-h-72 divide-y divide-slate-100 overflow-y-auto rounded-lg border border-slate-100">
              {availableSubjects.map((subject) => {
                const added = isSubjectInDraft(subject);
                return (
                  <div key={subject.id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900">{subject.code} · {subject.name}</p>
                      <p className="text-xs text-slate-500">{subject.units ?? '—'} units · {subject.hours ?? '—'} hours{subject.year_level == null ? '' : ` · Year ${subject.year_level}`}</p>
                    </div>
                    <Button type="button" size="sm" variant="outline" disabled={added} onClick={() => addExistingSubject(subject)}>
                      <Plus className="mr-1.5 h-3.5 w-3.5" />{added ? 'Added' : 'Add'}
                    </Button>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 pt-5">
          <p className="text-sm text-slate-500">{subjects.length} subject{subjects.length === 1 ? '' : 's'} in this draft</p>
          <Button type="button" variant="outline" onClick={addSubject}><Plus className="mr-2 h-4 w-4" /> Add subject manually</Button>
        </div>

        {subjects.length > 0 && (
          <>
            <div className="space-y-4">
              {subjects.map((subject, index) => (
                <div key={`${index}-${subject.code}`} className="rounded-xl border border-slate-200 p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <p className="text-sm font-semibold text-slate-800">Subject {index + 1}</p>
                    <Button type="button" variant="ghost" size="icon" aria-label={`Remove subject ${index + 1}`} onClick={() => setSubjects((current) => current.filter((_, currentIndex) => currentIndex !== index))}>
                      <Trash2 className="h-4 w-4 text-red-600" />
                    </Button>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    <Field index={index} label="Subject code" value={subject.code} onChange={(value) => updateSubject(index, 'code', value)} />
                    <Field index={index} label="Subject name" value={subject.name} onChange={(value) => updateSubject(index, 'name', value)} />
                    <NumberField index={index} label="Units" value={subject.units} onChange={(value) => updateSubject(index, 'units', value)} />
                    <NumberField index={index} label="Lecture units" value={subject.lectureUnits} onChange={(value) => updateSubject(index, 'lectureUnits', value)} />
                    <NumberField index={index} label="Lab units" value={subject.labUnits} onChange={(value) => updateSubject(index, 'labUnits', value)} />
                    <NumberField index={index} label="Hours" value={subject.hours} onChange={(value) => updateSubject(index, 'hours', value)} />
                    <div className="space-y-1.5">
                      <Label htmlFor={`year-${index}`}>Year level</Label>
                      <select id={`year-${index}`} value={subject.yearLevel} onChange={(event) => updateSubject(index, 'yearLevel', Number(event.target.value))} className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm">
                        {[1, 2, 3, 4, 5, 6].map((year) => <option key={year} value={year}>Year {year}</option>)}
                      </select>
                    </div>
                    <div className="space-y-1.5">
                      <Label htmlFor={`semester-${index}`}>Semester</Label>
                      <select id={`semester-${index}`} value={subject.semester} onChange={(event) => updateSubject(index, 'semester', event.target.value as CurriculumSubjectDraft['semester'])} className="h-10 w-full rounded-xl border border-slate-300 bg-white px-3 text-sm">
                        <option value="1st">1st Semester</option>
                        <option value="2nd">2nd Semester</option>
                        <option value="summer">Summer</option>
                      </select>
                    </div>
                  </div>
                </div>
              ))}
            </div>
            <div className="flex justify-end border-t border-slate-200 pt-5">
              <Button type="button" onClick={saveCurriculum} disabled={isSaving || isScanning || !academicYear}>
                {isSaving ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Save className="mr-2 h-4 w-4" />}
                {isSaving ? 'Saving curriculum…' : `Save AY ${academicYear || '—'} curriculum`}
              </Button>
            </div>
          </>
        )}
      </section>

      <section className="surface-panel rounded-[12px] p-6 md:p-8">
        <div className="mb-4 flex items-center gap-2">
          <BookOpen className="h-5 w-5 text-[#D4A017]" />
          <h2 className="font-semibold text-slate-900">Saved {departmentName} Curricula</h2>
          <span className="text-sm text-slate-500">({curricula.length})</span>
        </div>
        {isLoading ? <p className="text-sm text-slate-500">Loading curricula…</p> : curricula.length === 0 ? <p className="text-sm text-slate-500">No curricula have been saved for this program yet.</p> : (
          <div className="divide-y divide-slate-200 border-y border-slate-200">
            {curricula.map((curriculum) => (
              <div key={curriculum.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
                <span className="font-medium text-slate-900">AY {curriculum.academic_year}</span>
                <span className="text-sm text-slate-500">{curriculum.subjects.length} subjects · Saved {new Date(curriculum.created_at).toLocaleDateString()}</span>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function Field({ index, label, value, onChange }: { index: number; label: string; value: string; onChange: (value: string) => void }) {
  const id = `subject-${index}-${label.toLowerCase().replaceAll(' ', '-')}`;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} value={value} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
}

function NumberField({ index, label, value, onChange }: { index: number; label: string; value: number; onChange: (value: number) => void }) {
  const id = `subject-${index}-${label.toLowerCase().replaceAll(' ', '-')}`;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input id={id} type="number" min="0" step="0.5" value={value} onChange={(event) => onChange(event.target.value === '' ? 0 : Number(event.target.value))} />
    </div>
  );
}

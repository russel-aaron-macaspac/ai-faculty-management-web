import type { ActivationResult, AcademicTerm, RolloverPreview } from '@/types/academicTerm';

async function readJson<T>(res: Response, fallbackMessage: string): Promise<T> {
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(body?.error ?? fallbackMessage) as Error & { status?: number; code?: string };
    error.status = res.status;
    error.code = body?.code;
    throw error;
  }
  return body as T;
}

export const academicTermService = {
  async list(): Promise<{ terms: AcademicTerm[]; activeTermId: string | null }> {
    const body = await readJson<{ data: AcademicTerm[]; activeTermId: string | null }>(
      await fetch('/api/academic-terms', { cache: 'no-store' }),
      'Could not load the semesters.',
    );
    return { terms: body.data ?? [], activeTermId: body.activeTermId ?? null };
  },

  async getActive(): Promise<AcademicTerm | null> {
    const body = await readJson<{ data: AcademicTerm | null }>(
      await fetch('/api/academic-terms/active', { cache: 'no-store' }),
      'Could not load the active semester.',
    );
    return body.data ?? null;
  },

  async create(values: { academicYear: string; semester: string; startsOn?: string | null; endsOn?: string | null }): Promise<AcademicTerm> {
    const body = await readJson<{ data: AcademicTerm }>(
      await fetch('/api/academic-terms', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      }),
      'Could not add the semester.',
    );
    return body.data;
  },

  async remove(termId: string): Promise<void> {
    await readJson(await fetch(`/api/academic-terms/${termId}`, { method: 'DELETE' }), 'Could not delete the semester.');
  },

  async getRolloverPreview(): Promise<RolloverPreview> {
    const body = await readJson<{ data: RolloverPreview }>(
      await fetch('/api/academic-terms/rollover', { cache: 'no-store' }),
      'Could not prepare the rollover.',
    );
    return body.data;
  },

  async rollover(values: {
    academicYear: string;
    semester: string;
    startsOn?: string | null;
    endsOn?: string | null;
    confirmLabel: string;
    expectedCurrentTermId: string | null;
  }): Promise<ActivationResult> {
    const body = await readJson<{ data: ActivationResult }>(
      await fetch('/api/academic-terms/rollover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      }),
      'The rollover failed.',
    );
    return body.data;
  },

  async activate(termId: string, values: {
    expectedCurrentTermId: string | null;
    outgoingStatus: 'archived' | 'upcoming';
    confirmLabel?: string;
  }): Promise<ActivationResult> {
    const body = await readJson<{ data: ActivationResult }>(
      await fetch(`/api/academic-terms/${termId}/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      }),
      'Could not activate the semester.',
    );
    return body.data;
  },
};

'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { academicTermService } from '@/services/academicTermService';
import { getSelectedTermId, setSelectedTermId, subscribeToTermSelection } from '@/lib/termSelection';
import type { AcademicTerm } from '@/types/academicTerm';

// One shared copy of the term list per browser tab; refreshAcademicTerms() reloads it everywhere
// (e.g. after a rollover on the Academic Terms page).
const TERMS_CHANGED_EVENT = 'academic-terms-changed';
let termsCache: Promise<AcademicTerm[]> | null = null;

function loadTerms(force = false): Promise<AcademicTerm[]> {
  if (!termsCache || force) {
    termsCache = academicTermService.list().then((result) => result.terms).catch((error) => {
      termsCache = null;
      throw error;
    });
  }
  return termsCache;
}

export function refreshAcademicTerms() {
  termsCache = null;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(TERMS_CHANGED_EVENT));
}

export interface UseAcademicTermResult {
  terms: AcademicTerm[];
  activeTerm: AcademicTerm | null;
  /** The term the page shows and edits: the selected one, else the active one. */
  selectedTerm: AcademicTerm | null;
  /** selectedTerm?.id, available as soon as the terms load. */
  selectedTermId: string | null;
  /** Archived semesters are view-only. Active and upcoming ones are editable. */
  isReadOnly: boolean;
  isUpcoming: boolean;
  loading: boolean;
  error: string | null;
  setTermId: (termId: string | null) => void;
  refresh: () => void;
}

export function useAcademicTerm(): UseAcademicTermResult {
  const [terms, setTerms] = useState<AcademicTerm[]>([]);
  // Read lazily: on the server there is no selection; on the client nothing renders from it
  // until the terms have loaded, so server and client markup still match.
  const [requestedId, setRequestedId] = useState<string | null>(() => (typeof window === 'undefined' ? null : getSelectedTermId()));
  const [error, setError] = useState<string | null>(null);
  const [version, setVersion] = useState(0);
  // Loading while the term list for the current version hasn't arrived yet.
  const [loadedVersion, setLoadedVersion] = useState<number | null>(null);
  const loading = loadedVersion !== version;

  useEffect(() => {
    const unsubscribeSelection = subscribeToTermSelection(setRequestedId);
    const onTermsChanged = () => setVersion((value) => value + 1);
    window.addEventListener(TERMS_CHANGED_EVENT, onTermsChanged);
    return () => {
      unsubscribeSelection();
      window.removeEventListener(TERMS_CHANGED_EVENT, onTermsChanged);
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadTerms(version > 0)
      .then((loaded) => {
        if (cancelled) return;
        setTerms(loaded);
        setError(null);
      })
      .catch((loadError) => {
        if (cancelled) return;
        setError(loadError instanceof Error ? loadError.message : 'Could not load the semesters.');
      })
      .finally(() => {
        if (!cancelled) setLoadedVersion(version);
      });
    return () => {
      cancelled = true;
    };
  }, [version]);

  const activeTerm = useMemo(() => terms.find((term) => term.status === 'active') ?? null, [terms]);
  const requestedTerm = useMemo(
    () => (requestedId ? terms.find((term) => term.id === requestedId) ?? null : null),
    [terms, requestedId],
  );
  const selectedTerm = requestedTerm ?? activeTerm;

  // A stored or linked id that no longer exists falls back to the active term.
  useEffect(() => {
    if (!loading && requestedId && terms.length > 0 && !requestedTerm) setSelectedTermId(null);
  }, [loading, requestedId, requestedTerm, terms.length]);

  const setTermId = useCallback((termId: string | null) => setSelectedTermId(termId), []);

  const refresh = useCallback(() => refreshAcademicTerms(), []);

  return {
    terms,
    activeTerm,
    selectedTerm,
    selectedTermId: selectedTerm?.id ?? null,
    isReadOnly: selectedTerm?.status === 'archived',
    isUpcoming: selectedTerm?.status === 'upcoming',
    loading,
    error,
    setTermId,
    refresh,
  };
}

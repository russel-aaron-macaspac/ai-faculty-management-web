'use client';

// The semester the user is working in, shared by every scheduling page in the browser tab.
//
// Precedence: `?termId=` in the URL (a shared link wins) > sessionStorage for this user >
// none (= the active term, resolved by useAcademicTerm and by the API's own default).
// Changing it updates sessionStorage and the URL, and notifies subscribers (the hook, the
// sidebar links, scheduleService).

const STORAGE_PREFIX = 'selectedTermId:';
const CHANGE_EVENT = 'academic-term-selection-change';

let currentTermId: string | null = null;
let initialized = false;

function storageKey(): string {
  if (typeof window === 'undefined') return `${STORAGE_PREFIX}anonymous`;
  try {
    const user = JSON.parse(window.localStorage.getItem('user') || 'null') as { id?: string | number } | null;
    return `${STORAGE_PREFIX}${user?.id ?? 'anonymous'}`;
  } catch {
    return `${STORAGE_PREFIX}anonymous`;
  }
}

function isTermId(value: unknown): value is string {
  return typeof value === 'string' && /^\d+$/.test(value);
}

function readFromUrl(): string | null {
  if (typeof window === 'undefined') return null;
  const value = new URLSearchParams(window.location.search).get('termId');
  return isTermId(value) ? value : null;
}

function ensureInitialized() {
  if (initialized || typeof window === 'undefined') return;
  initialized = true;
  const fromUrl = readFromUrl();
  if (fromUrl) {
    currentTermId = fromUrl;
    window.sessionStorage.setItem(storageKey(), fromUrl);
    return;
  }
  const stored = window.sessionStorage.getItem(storageKey());
  currentTermId = isTermId(stored) ? stored : null;
}

/** The selected term id, or null for "the active term". Re-reads the URL so a pasted link wins. */
export function getSelectedTermId(): string | null {
  ensureInitialized();
  const fromUrl = readFromUrl();
  if (fromUrl && fromUrl !== currentTermId) {
    currentTermId = fromUrl;
    window.sessionStorage.setItem(storageKey(), fromUrl);
  }
  return currentTermId;
}

/** Selects a term (null = follow the active term) and writes it to sessionStorage and the URL. */
export function setSelectedTermId(termId: string | null) {
  if (typeof window === 'undefined') return;
  ensureInitialized();
  const next = isTermId(termId) ? termId : null;
  currentTermId = next;
  if (next) window.sessionStorage.setItem(storageKey(), next);
  else window.sessionStorage.removeItem(storageKey());

  const url = new URL(window.location.href);
  if (next) url.searchParams.set('termId', next);
  else url.searchParams.delete('termId');
  window.history.replaceState(window.history.state, '', url.toString());

  window.dispatchEvent(new CustomEvent(CHANGE_EVENT, { detail: next }));
}

export function subscribeToTermSelection(listener: (termId: string | null) => void): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = (event: Event) => listener((event as CustomEvent<string | null>).detail ?? null);
  window.addEventListener(CHANGE_EVENT, handler);
  return () => window.removeEventListener(CHANGE_EVENT, handler);
}

/** Appends ?termId= (the given one, else the selected one) to an API or page URL. */
export function withTermParam(url: string, termId: string | null = getSelectedTermId()): string {
  if (!termId) return url;
  const [path, query = ''] = url.split('?');
  const params = new URLSearchParams(query);
  params.set('termId', termId);
  return `${path}?${params.toString()}`;
}

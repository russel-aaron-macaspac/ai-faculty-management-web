// Pure helpers for persisting the AI schedule generator's working state in localStorage.
// No imports, so it runs under `node --experimental-strip-types --test`.
// Callers own the actual localStorage access (and its try/catch).

export const AI_SCHEDULE_STORAGE_PREFIXES = {
  lastGeneration: "ai-schedule:last-generation:",
  selections: "ai-schedule:selections:",
  preview: "ai-schedule:last-preview:",
} as const;

export type AiScheduleStorageKind = keyof typeof AI_SCHEDULE_STORAGE_PREFIXES;

/** Bump a kind's version whenever its stored shape changes; old data is then ignored. */
export const AI_SCHEDULE_STORAGE_VERSIONS: Record<AiScheduleStorageKind, number> = {
  lastGeneration: 1,
  selections: 1,
  preview: 1,
};

export function aiScheduleStorageKey(kind: AiScheduleStorageKind, userId: string | number): string {
  return `${AI_SCHEDULE_STORAGE_PREFIXES[kind]}${userId}`;
}

export function isAiScheduleStorageKey(key: string | null | undefined): boolean {
  if (!key) return false;
  return Object.values(AI_SCHEDULE_STORAGE_PREFIXES).some((prefix) => key.startsWith(prefix));
}

// ---------- Version envelope ----------

export function wrapVersioned(version: number, data: unknown): string {
  return JSON.stringify({ v: version, data });
}

/** Returns the stored data, or null if missing, unparsable, not an envelope, or a different version. */
export function unwrapVersioned(raw: string | null | undefined, version: number): unknown | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const envelope = parsed as { v?: unknown; data?: unknown };
    if (envelope.v !== version || envelope.data === undefined) return null;
    return envelope.data;
  } catch {
    return null;
  }
}

// ---------- Selections ----------

export type DeliveryMode = "on-campus" | "online";
type YearLevel = string | number | null | undefined;

export interface StoredSubject { subjectId: string; deliveryMode: DeliveryMode; sectionIds: string[] }
export interface StoredSelections { selectedFacultyIds: string[]; activeFacultyId: string; subjects: Record<string, StoredSubject[]> }

export function hasMatchingYearLevel(subject: { year_level?: YearLevel }, section: { year_level?: YearLevel }): boolean {
  return subject.year_level != null
    && section.year_level != null
    && String(subject.year_level).trim().toLowerCase() === String(section.year_level).trim().toLowerCase();
}

export function toStoredSelections(
  selectedFacultyIds: readonly string[],
  activeFacultyId: string,
  subjectsByFaculty: Readonly<Record<string, ReadonlyArray<{ id: string; deliveryMode: DeliveryMode; sectionIds: readonly string[] }>>>,
): StoredSelections {
  const subjects: Record<string, StoredSubject[]> = {};
  for (const facultyId of selectedFacultyIds) {
    subjects[facultyId] = (subjectsByFaculty[facultyId] || []).map((assignment) => ({
      subjectId: String(assignment.id),
      deliveryMode: assignment.deliveryMode,
      sectionIds: [...assignment.sectionIds].map(String),
    }));
  }
  return { selectedFacultyIds: [...selectedFacultyIds], activeFacultyId, subjects };
}

const isStringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every((item) => typeof item === "string");

export interface RestoredSelections<S> {
  selectedFacultyIds: string[];
  activeFacultyId: string;
  subjectsByFaculty: Record<string, Array<S & { deliveryMode: DeliveryMode; sectionIds: string[] }>>;
  dropped: number;
}

/**
 * Rebuild selections from storage against current (department-scoped) meta.
 * Anything no longer in meta is dropped and counted. Returns null for malformed input.
 */
export function restoreSelections<S extends { id: string; year_level?: YearLevel }>(
  stored: unknown,
  meta: { faculties: ReadonlyArray<{ id: string }>; subjects: readonly S[]; sections: ReadonlyArray<{ id: string; year_level?: YearLevel }> },
): RestoredSelections<S> | null {
  if (!stored || typeof stored !== "object") return null;
  const value = stored as Partial<StoredSelections>;
  if (!isStringArray(value.selectedFacultyIds) || typeof value.activeFacultyId !== "string" || !value.subjects || typeof value.subjects !== "object") return null;

  const facultyIds = new Set(meta.faculties.map((faculty) => String(faculty.id)));
  const subjectById = new Map(meta.subjects.map((subject) => [String(subject.id), subject]));
  const sectionById = new Map(meta.sections.map((section) => [String(section.id), section]));
  let dropped = 0;

  const selectedFacultyIds: string[] = [];
  for (const facultyId of value.selectedFacultyIds) {
    if (!facultyIds.has(facultyId) || selectedFacultyIds.includes(facultyId)) { dropped += 1; continue; }
    selectedFacultyIds.push(facultyId);
  }
  // Subjects stored under faculty that are no longer selectable are dropped too.
  for (const [facultyId, list] of Object.entries(value.subjects)) {
    if (!selectedFacultyIds.includes(facultyId) && Array.isArray(list)) dropped += list.length;
  }

  const subjectsByFaculty: RestoredSelections<S>["subjectsByFaculty"] = {};
  for (const facultyId of selectedFacultyIds) {
    const rawList = (value.subjects as Record<string, unknown>)[facultyId];
    const list = Array.isArray(rawList) ? rawList : [];
    const seen = new Set<string>();
    subjectsByFaculty[facultyId] = [];
    for (const raw of list) {
      const entry = raw as Partial<StoredSubject> | null;
      const subject = entry && typeof entry.subjectId === "string" ? subjectById.get(entry.subjectId) : undefined;
      if (!entry || !subject || seen.has(String(subject.id))) { dropped += 1; continue; }
      seen.add(String(subject.id));
      const rawSections = isStringArray(entry.sectionIds) ? entry.sectionIds : [];
      const sectionIds = [...new Set(rawSections)].filter((sectionId) => {
        const section = sectionById.get(sectionId);
        return Boolean(section && hasMatchingYearLevel(subject, section));
      });
      dropped += rawSections.length - sectionIds.length;
      subjectsByFaculty[facultyId].push({
        ...subject,
        deliveryMode: entry.deliveryMode === "online" ? "online" : "on-campus",
        sectionIds,
      });
    }
  }

  const activeFacultyId = selectedFacultyIds.includes(value.activeFacultyId) ? value.activeFacultyId : selectedFacultyIds[0] || "";
  return { selectedFacultyIds, activeFacultyId, subjectsByFaculty, dropped };
}

// ---------- Preview of the last failed (422) generation ----------

export interface PreviewRow { facultyId: string; [key: string]: unknown }
export interface PreviewRecommendation {
  id: string;
  generated: PreviewRow[];
  onlineGenerated: PreviewRow[];
  summary: { conflicts: number; scheduled: number; total: number; workload: string; notes: string };
}
export interface StoredPreview { generatedAt: string; recommendations: PreviewRecommendation[] }

/** Keep only what the read-only preview needs; `unplaced` diagnostics are large and not shown there. */
export function toStoredPreview(
  generatedAt: string,
  recommendations: ReadonlyArray<{ id: string; generated: readonly PreviewRow[]; onlineGenerated?: readonly PreviewRow[]; summary: PreviewRecommendation["summary"] }>,
): StoredPreview {
  return {
    generatedAt,
    recommendations: recommendations.map((recommendation) => ({
      id: recommendation.id,
      generated: [...recommendation.generated],
      onlineGenerated: [...(recommendation.onlineGenerated || [])],
      summary: {
        conflicts: Number(recommendation.summary.conflicts) || 0,
        scheduled: Number(recommendation.summary.scheduled) || 0,
        total: Number(recommendation.summary.total) || 0,
        workload: String(recommendation.summary.workload ?? ""),
        notes: String(recommendation.summary.notes ?? ""),
      },
    })),
  };
}

const isRowArray = (value: unknown): value is PreviewRow[] => Array.isArray(value)
  && value.every((row) => row && typeof row === "object" && typeof (row as PreviewRow).facultyId === "string");

/**
 * Restore the stored preview on its own (independent of "Needs attention", which can be dismissed separately).
 * Rows for faculty no longer in meta are dropped, and recommendations left empty are dropped.
 * Returns null when the shape is invalid or nothing is left.
 */
export function restorePreview(stored: unknown, facultyIds: ReadonlySet<string>): StoredPreview | null {
  if (!stored || typeof stored !== "object") return null;
  const value = stored as Partial<StoredPreview>;
  if (typeof value.generatedAt !== "string" || !value.generatedAt || !Array.isArray(value.recommendations)) return null;
  const restored: PreviewRecommendation[] = [];
  for (const raw of value.recommendations) {
    const recommendation = raw as Partial<PreviewRecommendation> | null;
    if (!recommendation || typeof recommendation.id !== "string" || !isRowArray(recommendation.generated) || !recommendation.summary || typeof recommendation.summary !== "object") continue;
    const onlineGenerated = isRowArray(recommendation.onlineGenerated) ? recommendation.onlineGenerated : [];
    const generated = recommendation.generated.filter((row) => facultyIds.has(row.facultyId));
    const online = onlineGenerated.filter((row) => facultyIds.has(row.facultyId));
    if (generated.length + online.length === 0) continue;
    const removed = recommendation.generated.length + onlineGenerated.length - generated.length - online.length;
    const summary = recommendation.summary;
    restored.push({
      id: recommendation.id,
      generated,
      onlineGenerated: online,
      summary: {
        conflicts: Number(summary.conflicts) || 0,
        scheduled: Math.max(0, (Number(summary.scheduled) || 0) - removed),
        total: Number(summary.total) || 0,
        workload: String(summary.workload ?? ""),
        notes: String(summary.notes ?? ""),
      },
    });
  }
  return restored.length > 0 ? { generatedAt: value.generatedAt, recommendations: restored } : null;
}

// ---------- Stale "Needs attention" entries ----------

/**
 * Drop entries that now have a saved (non-rejected) schedule for the same subject and section,
 * and, when facultyIds is given, entries whose faculty is no longer in meta.
 */
export function filterUnscheduled<T extends { subjectId: string | null; code: string; section: string; facultyId: string }>(
  items: readonly T[],
  savedRows: ReadonlyArray<{ subjectId: string | null; code: string; section: string }>,
  facultyIds?: ReadonlySet<string>,
): T[] {
  return items.filter((item) => {
    if (facultyIds && !facultyIds.has(item.facultyId)) return false;
    const section = item.section.trim().toLowerCase();
    return !savedRows.some((row) => (
      (item.subjectId ? String(row.subjectId ?? "") === item.subjectId : row.code === item.code)
      && String(row.section || "").split(",").map((value) => value.trim().toLowerCase()).includes(section)
    ));
  });
}

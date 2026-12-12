// Pure helpers for the room waiting list: classes the generator could not place
// only because every suitable room was full. Entries wait (in first-come order)
// until they are scheduled or removed.
//
// Keep this file free of imports so it runs under `node --experimental-strip-types`.

export type WaitlistStatus = "waiting" | "scheduled" | "removed" | "expired";

/** A class the generator reported as unplaced (summarizeUnplaced / preflightUnplacedItems output). */
export interface WaitlistSourceItem {
  subjectId?: string | number | null;
  facultyId?: string | number | null;
  code?: string | null;
  name?: string | null;
  section?: string | null;
  cause?: string | null;
  message?: string | null;
  durationMinutes?: number | null;
  requiredEquipmentType?: string | null;
  diagnostics?: { rooms?: { eligibleCount?: number } } | null;
  [key: string]: unknown;
}

export interface WaitlistCandidate {
  subjectId: string;
  facultyId: string;
  code: string;
  name: string;
  section: string;
  reason: string;
  durationMinutes: number | null;
  requiredEquipmentType: string | null;
}

export interface WaitlistEntry {
  id: string;
  subjectId: string;
  facultyId: string;
  facultyName: string;
  code: string;
  name: string;
  section: string;
  reason: string;
  durationMinutes: number | null;
  requiredEquipmentType: string | null;
  departmentId: string | null;
  attempts: number;
  createdAt: string;
  lastAttemptAt: string;
}

export function waitlistKey(item: { subjectId?: unknown; section?: unknown; facultyId?: unknown }): string {
  return `${String(item.subjectId ?? "")}::${String(item.section ?? "").trim().toLowerCase()}::${String(item.facultyId ?? "")}`;
}

/** Key for "this subject + section is on the schedule", regardless of faculty. */
export function subjectSectionKey(subjectId: unknown, section: unknown): string {
  return `${String(subjectId ?? "")}::${String(section ?? "").trim().toLowerCase()}`;
}

/**
 * True when the class failed because the suitable rooms were full. Classes no
 * room can ever hold (too small, wrong equipment) are not "full" and never wait:
 * waiting would not help them.
 */
export function isRoomFullItem(item: WaitlistSourceItem): boolean {
  if (item.cause !== "rooms_busy") return false;
  const eligible = item.diagnostics?.rooms?.eligibleCount;
  return !(typeof eligible === "number" && eligible <= 0);
}

/** Pick the unplaced classes that belong on the waiting list, one per subject + section + faculty. */
export function selectWaitlistCandidates(items: readonly WaitlistSourceItem[]): WaitlistCandidate[] {
  const seen = new Set<string>();
  const candidates: WaitlistCandidate[] = [];
  for (const item of items) {
    if (!isRoomFullItem(item)) continue;
    const subjectId = item.subjectId == null ? "" : String(item.subjectId).trim();
    const facultyId = item.facultyId == null ? "" : String(item.facultyId).trim();
    const section = String(item.section ?? "").trim();
    const code = String(item.code ?? "").trim();
    if (!subjectId || !facultyId || !section || !code) continue;
    const key = waitlistKey({ subjectId, section, facultyId });
    if (seen.has(key)) continue;
    seen.add(key);
    const duration = Number(item.durationMinutes);
    candidates.push({
      subjectId,
      facultyId,
      code,
      name: String(item.name ?? "").trim(),
      section,
      reason: String(item.message ?? "").trim() || "Every suitable room was full.",
      durationMinutes: Number.isFinite(duration) && duration > 0 ? duration : null,
      requiredEquipmentType: item.requiredEquipmentType ? String(item.requiredEquipmentType) : null,
    });
  }
  return candidates;
}

/** Split candidates into new entries and refreshes of entries already waiting. */
export function planWaitlistUpsert<T extends { id: string | number; subject_id: unknown; section: unknown; faculty_id: unknown; attempts?: number | null }>(
  candidates: readonly WaitlistCandidate[],
  existingWaiting: readonly T[],
): { inserts: WaitlistCandidate[]; updates: Array<{ id: string; attempts: number; candidate: WaitlistCandidate }> } {
  const existingByKey = new Map(existingWaiting.map((row) => [waitlistKey({ subjectId: row.subject_id, section: row.section, facultyId: row.faculty_id }), row]));
  const inserts: WaitlistCandidate[] = [];
  const updates: Array<{ id: string; attempts: number; candidate: WaitlistCandidate }> = [];
  for (const candidate of candidates) {
    const existing = existingByKey.get(waitlistKey(candidate));
    if (existing) updates.push({ id: String(existing.id), attempts: (Number(existing.attempts) || 1) + 1, candidate });
    else inserts.push(candidate);
  }
  return { inserts, updates };
}

/** Split a schedules.section value ("BSIT 1A, BSIT 1B") into its sections. */
export function scheduleSectionNames(section: unknown): string[] {
  return String(section ?? "").split(",").map((value) => value.trim()).filter(Boolean);
}

/** Ids of waiting entries whose subject + section is now on the schedule (by anyone). */
export function findResolvedEntryIds(
  entries: ReadonlyArray<{ id: string | number; subject_id: unknown; section: unknown }>,
  schedules: ReadonlyArray<{ subject_id: unknown; section: unknown }>,
): string[] {
  const scheduled = new Set(schedules.flatMap((schedule) => scheduleSectionNames(schedule.section).map((section) => subjectSectionKey(schedule.subject_id, section))));
  return entries.filter((entry) => scheduled.has(subjectSectionKey(entry.subject_id, entry.section))).map((entry) => String(entry.id));
}

/** Oldest first: the order classes get another try. */
export function sortWaitlist<T extends { createdAt: string; id: string }>(entries: readonly T[]): T[] {
  return [...entries].sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id));
}

/**
 * Turn waiting entries into generator selections (faculty -> subject -> section ids).
 * Entries whose subject, section, or faculty is not available to the user are skipped.
 */
export function waitlistToSelections(
  entries: ReadonlyArray<Pick<WaitlistEntry, "facultyId" | "subjectId" | "section">>,
  options: {
    facultyIds: ReadonlySet<string>;
    subjectIds: ReadonlySet<string>;
    sections: ReadonlyArray<{ id: string; name: string }>;
  },
): { selections: Record<string, Array<{ subjectId: string; sectionIds: string[] }>>; skipped: number } {
  const sectionIdByName = new Map(options.sections.map((section) => [section.name.trim().toLowerCase(), String(section.id)]));
  const selections: Record<string, Array<{ subjectId: string; sectionIds: string[] }>> = {};
  let skipped = 0;
  for (const entry of entries) {
    const sectionId = sectionIdByName.get(entry.section.trim().toLowerCase());
    if (!options.facultyIds.has(entry.facultyId) || !options.subjectIds.has(entry.subjectId) || !sectionId) {
      skipped += 1;
      continue;
    }
    const subjects = selections[entry.facultyId] || (selections[entry.facultyId] = []);
    const subject = subjects.find((item) => item.subjectId === entry.subjectId);
    if (!subject) subjects.push({ subjectId: entry.subjectId, sectionIds: [sectionId] });
    else if (!subject.sectionIds.includes(sectionId)) subject.sectionIds.push(sectionId);
  }
  return { selections, skipped };
}

/** Validate an untrusted API payload into WaitlistEntry[]; invalid entries are dropped. */
export function parseWaitlistEntries(value: unknown): WaitlistEntry[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    if (!raw || typeof raw !== "object") return [];
    const item = raw as Record<string, unknown>;
    if (item.id == null || item.subjectId == null || item.facultyId == null || typeof item.code !== "string" || typeof item.section !== "string") return [];
    const duration = Number(item.durationMinutes);
    return [{
      id: String(item.id),
      subjectId: String(item.subjectId),
      facultyId: String(item.facultyId),
      facultyName: String(item.facultyName ?? ""),
      code: item.code,
      name: String(item.name ?? ""),
      section: item.section,
      reason: String(item.reason ?? ""),
      durationMinutes: Number.isFinite(duration) && duration > 0 ? duration : null,
      requiredEquipmentType: item.requiredEquipmentType ? String(item.requiredEquipmentType) : null,
      departmentId: item.departmentId == null ? null : String(item.departmentId),
      attempts: Number(item.attempts) > 0 ? Number(item.attempts) : 1,
      createdAt: String(item.createdAt ?? ""),
      lastAttemptAt: String(item.lastAttemptAt ?? item.createdAt ?? ""),
    }];
  });
}

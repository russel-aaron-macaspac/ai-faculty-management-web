// Pure helpers for summarising classes the AI scheduler could not place.
// Shared by the ai-generate route, the generator UI, and node:test.
// Keep this file free of imports so it runs under `node --experimental-strip-types`.

export type UnplacedCause = "section_full" | "faculty_conflict" | "rooms_busy" | "availability_gap";

export const UNPLACED_CAUSE_LABELS: Record<UnplacedCause, string> = {
  section_full: "Section full",
  faculty_conflict: "Faculty conflict",
  rooms_busy: "Rooms busy",
  availability_gap: "Availability gap",
};

export interface BlockedSlotCounts {
  facultyConflict?: number;
  sectionConflict?: number;
  allEligibleRoomsBusy?: number;
}

export interface UnplacedDiagnostics {
  classInfo?: { durationMinutes?: number; requiredEquipmentType?: string | null; requestedClassSize?: number | null };
  availability?: { totalAvailableMinutes?: number; windowsTooShort?: string[] };
  rooms?: { eligibleCount?: number; largestCapacity?: number };
  blockedSlots?: { counts?: BlockedSlotCounts };
  nearMisses?: unknown[];
  availabilityGaps?: unknown[];
}

export interface UnplacedItem {
  subjectId?: string | number | null;
  facultyId?: string | number | null;
  facultyName?: string | null;
  code: string;
  name?: string | null;
  section?: string | null;
  durationMinutes?: number;
  howToFix?: string[];
  explanationSource?: string;
  diagnostics?: UnplacedDiagnostics;
  [key: string]: unknown;
}

export type SummarizedUnplacedItem = UnplacedItem & { cause: UnplacedCause; message: string };

function count(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

function classLabel(item: UnplacedItem): string {
  const section = String(item.section || "").trim();
  const faculty = String(item.facultyName || "").trim() || "the assigned faculty";
  return `${item.code}${section ? ` (${section})` : ""} with ${faculty}`;
}

export function classifyUnplaced(item: UnplacedItem): { cause: UnplacedCause; message: string } {
  const diagnostics = item.diagnostics || {};
  const faculty = String(item.facultyName || "").trim() || "the assigned faculty";
  const section = String(item.section || "").trim() || "this section";
  const duration = count(diagnostics.classInfo?.durationMinutes ?? item.durationMinutes);
  const prefix = `${classLabel(item)} could not be placed`;

  // No room can ever hold this class (capacity or equipment). Rooms are the cause by definition.
  if (diagnostics.rooms && count(diagnostics.rooms.eligibleCount) === 0) {
    const size = diagnostics.classInfo?.requestedClassSize;
    const equipment = diagnostics.classInfo?.requiredEquipmentType;
    const needs = [size ? `${size} seats` : "", equipment ? `${equipment} equipment` : ""].filter(Boolean).join(" and ");
    return { cause: "rooms_busy", message: `${prefix}: no room meets the class requirements${needs ? ` (${needs})` : ""}.` };
  }

  if (diagnostics.availability && count(diagnostics.availability.totalAvailableMinutes) === 0) {
    return { cause: "availability_gap", message: `${prefix}: ${faculty} has no saved on-campus availability.` };
  }

  const counts = diagnostics.blockedSlots?.counts || {};
  const sectionCount = count(counts.sectionConflict);
  const facultyCount = count(counts.facultyConflict);
  const roomsCount = count(counts.allEligibleRoomsBusy);
  const total = sectionCount + facultyCount + roomsCount;
  const max = Math.max(sectionCount, facultyCount, roomsCount);

  if (max === 0) {
    const tooShort = diagnostics.availability?.windowsTooShort?.length ?? 0;
    return {
      cause: "availability_gap",
      message: tooShort > 0 && duration > 0
        ? `${prefix}: none of ${faculty}'s available windows is long enough for a ${duration}-minute class.`
        : `${prefix}: no time in ${faculty}'s availability fits this class.`,
    };
  }

  // Ties resolve section > faculty > rooms, so rooms are named only when they strictly dominate.
  if (sectionCount === max) {
    return { cause: "section_full", message: `${prefix}: section ${section} already has classes in ${sectionCount} of ${total} time slots when ${faculty} is available.` };
  }
  if (facultyCount === max) {
    return { cause: "faculty_conflict", message: `${prefix}: ${faculty} already has other classes in ${facultyCount} of ${total} available time slots.` };
  }
  return { cause: "rooms_busy", message: `${prefix}: every suitable room is booked in ${roomsCount} of ${total} time slots when ${faculty} is available.` };
}

export function unplacedKey(item: UnplacedItem): string {
  const subject = item.subjectId != null && String(item.subjectId) !== "" ? `id:${item.subjectId}` : `code:${String(item.code || "").trim().toLowerCase()}`;
  return `${subject}::${String(item.section || "").trim().toLowerCase()}::${String(item.facultyId ?? "")}`;
}

function informativeness(item: UnplacedItem): [number, number, number] {
  const diagnostics = item.diagnostics || {};
  return [
    item.explanationSource === "ai" ? 1 : 0,
    (diagnostics.nearMisses?.length ?? 0) + (diagnostics.availabilityGaps?.length ?? 0),
    item.howToFix?.length ?? 0,
  ];
}

function isMoreInformative(candidate: UnplacedItem, current: UnplacedItem): boolean {
  const left = informativeness(candidate);
  const right = informativeness(current);
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return left[index] > right[index];
  }
  return false;
}

/** De-duplicate by subject + section + faculty, keeping first-seen order and the most informative entry. */
export function dedupeUnplaced<T extends UnplacedItem>(items: readonly T[]): T[] {
  const byKey = new Map<string, T>();
  for (const item of items) {
    const key = unplacedKey(item);
    const current = byKey.get(key);
    if (!current || isMoreInformative(item, current)) byKey.set(key, item);
  }
  return [...byKey.values()];
}

export function summarizeUnplaced<T extends UnplacedItem>(items: readonly T[]): Array<T & { cause: UnplacedCause; message: string }> {
  return dedupeUnplaced(items).map((item) => ({ ...item, ...classifyUnplaced(item) }));
}

/** Trimmed, display-ready shape kept by the generator UI (and in localStorage). */
export interface NeedsAttentionItem {
  key: string;
  subjectId: string | null;
  facultyId: string;
  facultyName: string;
  code: string;
  name: string;
  section: string;
  cause: UnplacedCause;
  message: string;
  howToFix: string[];
}

/** Validate untrusted input (a response body or localStorage) into NeedsAttentionItem[]; invalid entries are dropped. */
export function parseNeedsAttentionItems(value: unknown): NeedsAttentionItem[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    if (!raw || typeof raw !== "object") return [];
    const item = raw as Record<string, unknown>;
    const cause = item.cause;
    if (typeof item.code !== "string" || typeof item.message !== "string" || typeof cause !== "string" || !Object.hasOwn(UNPLACED_CAUSE_LABELS, cause)) return [];
    const base = { subjectId: item.subjectId == null ? null : String(item.subjectId), facultyId: String(item.facultyId ?? ""), code: item.code, section: String(item.section ?? "") };
    return [{
      ...base,
      key: typeof item.key === "string" ? item.key : unplacedKey(base),
      facultyName: String(item.facultyName ?? ""),
      name: String(item.name ?? ""),
      cause: cause as UnplacedCause,
      message: item.message,
      howToFix: Array.isArray(item.howToFix) ? item.howToFix.filter((fix): fix is string => typeof fix === "string") : [],
    }];
  });
}

/** Same wording as before, but counted on de-duplicated classes and summing blocked slots across them. */
export function buildUnplacedErrorMessage(items: readonly UnplacedItem[]): string {
  const unique = dedupeUnplaced(items);
  const totals = new Map<string, number>();
  for (const item of unique) {
    for (const [cause, value] of Object.entries(item.diagnostics?.blockedSlots?.counts || {})) {
      totals.set(cause, (totals.get(cause) || 0) + count(value));
    }
  }
  const mainCause = [...totals.entries()].sort((left, right) => right[1] - left[1])[0];
  const noun = `${unique.length} class${unique.length === 1 ? "" : "es"}`;
  return mainCause && mainCause[1] > 0
    ? `${noun} could not be placed. Main cause: ${mainCause[0]} (${mainCause[1]} blocked slot${mainCause[1] === 1 ? "" : "s"}).`
    : `${noun} could not be placed. Main cause: no legal placement matched the faculty availability, room, and section constraints.`;
}

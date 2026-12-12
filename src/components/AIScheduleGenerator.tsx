'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronUp, Loader2, RotateCcw, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { scheduleService } from '@/services/scheduleService';
import { toast } from '@/lib/toast';
import { formatTimeToTwelveHour } from '@/lib/timeUtils';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { parseNeedsAttentionItems, UNPLACED_CAUSE_LABELS, type NeedsAttentionItem, type UnplacedCause } from '@/lib/scheduling/unplacedSummary';
import { parseWaitlistEntries, waitlistToSelections, type WaitlistEntry } from '@/lib/scheduling/waitlist';
import { withTermParam } from '@/lib/termSelection';
import { SemesterChangedError } from '@/services/scheduleService';
import { buildProgramColorMap, colorForProgram, type ProgramColor } from '@/lib/scheduling/programColors';
import {
  AI_SCHEDULE_STORAGE_VERSIONS,
  aiScheduleStorageKey,
  filterUnscheduled,
  hasMatchingYearLevel,
  restorePreview,
  restoreSelections,
  toStoredPreview,
  toStoredSelections,
  unwrapVersioned,
  wrapVersioned,
  type AiScheduleStorageKind,
} from '@/lib/scheduling/generatorPersistence';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const isPhysicalRoom = (name?: string | null) => !/\b(tba|tbd|online|virtual|remote)\b/i.test(name || '');
type LoadType = 'regular' | 'overload';
type RowStatus = 'idle' | 'saving' | 'saved' | 'conflict' | 'error';
type Subject = { id: string; code: string; name: string; year_level?: string | number | null; hours?: number | null; lecture_units?: number | null; lab_units?: number | null; required_equipment_type?: string | null };
type DeliveryMode = 'on-campus' | 'online';
type SubjectAssignment = Subject & { deliveryMode: DeliveryMode; sectionIds: string[] };
type Room = { id: string; name: string; capacity: number; equipment_type?: string | null };
type Faculty = { id: string; name: string; role: string; statusOfAppointment?: string | null };
type Section = { id: string; name: string; year_level?: string | number | null };
type GeneratedRow = { localId: string; subjectId: string | null; facultyId: string; facultyName: string; code: string; name: string; day: string; startTime: string; endTime: string; section: string; roomId: string; roomName: string; units: string; lectureContactHours: string; labContactHours: string; classSize: string; loadType: LoadType; status: RowStatus; statusMessage?: string; isSaved?: boolean; deliveryMode?: DeliveryMode; isOtherProgram?: boolean; otherSection?: string };

type OtherProgramBooking = { roomId: string; roomName: string; day: string; startTime: string; endTime: string; mine: boolean; programName: string | null; subjectCode?: string | null; subjectName?: string | null; section?: string | null };

// Other programs' saved classes, redacted to room + time + program name by /api/scheduling/room-occupancy.
async function loadOtherProgramBookings(termId: string | null): Promise<OtherProgramBooking[]> {
  try {
    const response = await fetch(withTermParam('/api/scheduling/room-occupancy', termId), { cache: 'no-store' });
    if (!response.ok) return [];
    const payload = await response.json();
    const bookings: OtherProgramBooking[] = Array.isArray(payload?.data?.bookings) ? payload.data.bookings : [];
    return bookings.filter((booking) => !booking.mine);
  } catch {
    return [];
  }
}

function toOtherProgramRows(bookings: OtherProgramBooking[], ownRows: GeneratedRow[]): GeneratedRow[] {
  const ownSlots = new Set(ownRows.map((row) => `${row.roomId}|${row.day}|${row.startTime.slice(0, 5)}|${row.endTime.slice(0, 5)}`));
  return bookings
    .filter((booking) => !ownSlots.has(`${booking.roomId}|${booking.day}|${booking.startTime}|${booking.endTime}`))
    .map((booking, index) => ({
      localId: `other-${booking.roomId}-${booking.day}-${booking.startTime}-${index}`,
      subjectId: null,
      // Unique placeholder so other programs' rows never look like a faculty double-booking.
      facultyId: `other-program-${index}`,
      facultyName: booking.programName || 'Another program',
      code: booking.subjectCode || '',
      name: booking.subjectName || 'Booked by another program',
      day: booking.day,
      startTime: booking.startTime,
      endTime: booking.endTime,
      // Kept out of `section` so another program's section never reads as a section clash.
      section: '',
      otherSection: booking.section || '',
      roomId: booking.roomId,
      roomName: booking.roomName,
      units: '',
      lectureContactHours: '',
      labContactHours: '',
      classSize: '',
      loadType: 'regular',
      status: 'saved',
      isSaved: true,
      isOtherProgram: true,
      deliveryMode: 'on-campus',
    }));
}
type AISuggestedPlacement = Omit<GeneratedRow, 'localId' | 'status'>;
type Recommendation = { id: string; generated: Array<Omit<GeneratedRow, 'localId' | 'status'>>; onlineGenerated?: Array<Omit<GeneratedRow, 'localId' | 'status'>>; unplaced: Array<{ code: string; name: string; reason: string; section?: string; facultyId?: string; suggestion?: string }>; summary: { conflicts: number; scheduled: number; total: number; workload: string; notes: string } };
type LastGeneration = { generatedAt: string; placedCount: number; totalCount: number; items: NeedsAttentionItem[] };

const CAUSE_BADGE_CLASSES: Record<UnplacedCause, string> = {
  section_full: 'border-violet-300 bg-violet-50 text-violet-800',
  faculty_conflict: 'border-orange-300 bg-orange-50 text-orange-800',
  rooms_busy: 'border-sky-300 bg-sky-50 text-sky-800',
  availability_gap: 'border-amber-300 bg-amber-50 text-amber-900',
};

// localStorage access for the generator's per-user state. Every call is guarded: storage can be
// blocked (private mode, quota) and the page must keep working without it.
function readStored(kind: AiScheduleStorageKind, userId: string): unknown | null {
  if (!userId) return null;
  try {
    const key = aiScheduleStorageKey(kind, userId);
    const raw = window.localStorage.getItem(key);
    const data = unwrapVersioned(raw, AI_SCHEDULE_STORAGE_VERSIONS[kind]);
    // Unreadable or other-version data is dropped once so it can't linger.
    if (raw && data === null) window.localStorage.removeItem(key);
    return data;
  } catch {
    return null;
  }
}

function writeStored(kind: AiScheduleStorageKind, userId: string, data: unknown | null) {
  if (!userId) return;
  try {
    const key = aiScheduleStorageKey(kind, userId);
    if (data == null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, wrapVersioned(AI_SCHEDULE_STORAGE_VERSIONS[kind], data));
  } catch {
    // Ignore; the in-memory state still works for this session.
  }
}

function parseLastGeneration(value: unknown): LastGeneration | null {
  if (!value || typeof value !== 'object') return null;
  const parsed = value as Partial<LastGeneration>;
  const items = parseNeedsAttentionItems(parsed.items);
  if (items.length === 0 || typeof parsed.generatedAt !== 'string') return null;
  return { generatedAt: parsed.generatedAt, placedCount: Number(parsed.placedCount) || 0, totalCount: Number(parsed.totalCount) || 0, items };
}

function buildOnlinePlacements(assignments: Array<SubjectAssignment & { facultyId: string; facultyName: string }>, sections: Section[], availability: Record<string, Array<{ day: string; startTime: string; endTime: string; deliveryMode: DeliveryMode }>>, existingRows: GeneratedRow[], onlineRoom: Room | undefined) {
  const generated: Array<Omit<GeneratedRow, 'localId' | 'status'>> = [];
  const unplaced: Recommendation['unplaced'] = [];
  if (!onlineRoom) return { generated, unplaced };

  const occupied = existingRows.filter((row) => !isPhysicalRoom(row.roomName));
  assignments.forEach((assignment) => {
    const duration = Number(assignment.hours) > 0 ? Number(assignment.hours) * 60 : 90;
    assignment.sectionIds.forEach((sectionId) => {
      const sectionName = sections.find((item) => item.id === sectionId)?.name || sectionId;
      const windows = (availability[assignment.facultyId] || []).filter((window) => window.deliveryMode === 'online');
      let placement: { day: string; startTime: string; endTime: string } | null = null;
      for (const window of windows) {
        const windowStart = boardMinutes(window.startTime);
        const windowEnd = boardMinutes(window.endTime);
        for (let start = windowStart; start + duration <= windowEnd; start += 30) {
          const end = start + duration;
          const blocked = [...occupied, ...generated].some((row) => row.day === window.day
            && overlaps(start, end, boardMinutes(row.startTime), boardMinutes(row.endTime))
            && (row.facultyId === assignment.facultyId || (row.section && row.section === sectionName)));
          if (!blocked) {
            placement = { day: window.day, startTime: `${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`, endTime: `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}` };
            break;
          }
        }
        if (placement) break;
      }
      if (!placement) {
        unplaced.push({ code: assignment.code, name: assignment.name, section: sectionName, facultyId: assignment.facultyId, reason: 'No non-overlapping online timeslot was found within this faculty member\'s online availability.' });
        return;
      }
      generated.push({ subjectId: assignment.id, facultyId: assignment.facultyId, facultyName: assignment.facultyName, code: assignment.code, name: assignment.name, ...placement, section: sectionName, roomId: onlineRoom.id, roomName: onlineRoom.name, units: '', lectureContactHours: '', labContactHours: '', classSize: '', loadType: 'regular', deliveryMode: 'online' });
    });
  });
  return { generated, unplaced };
}

interface AIScheduleGeneratorProps {
  faculties: Faculty[];
  subjects: Subject[];
  rooms: Room[];
  sections: Section[];
  createdBy: string;
  creatorRole: string;
  onSaved?: () => void | Promise<void>;
  /** Semester to generate for and save into (null = the active one). */
  termId?: string | null;
  termLabel?: string | null;
}

const makeId = () => typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `generated_${Date.now()}`;

function RowStatusBadge({ status, message }: Readonly<{ status: RowStatus; message?: string }>) {
  if (status === 'saving') return <span className="inline-flex items-center gap-1 text-xs text-slate-500"><Loader2 className="h-3 w-3 animate-spin" /> Saving</span>;
  if (status === 'saved') return <span className="inline-flex items-center gap-1 text-xs text-emerald-600"><CheckCircle2 className="h-3 w-3" /> Saved</span>;
  if (status === 'conflict' || status === 'error') return <span className="inline-flex items-center gap-1 text-xs font-medium text-rose-600" title={message}><AlertTriangle className="h-3 w-3 shrink-0" /> {message || (status === 'conflict' ? 'Conflict' : 'Error')}</span>;
  return <span className="text-xs text-slate-400">-</span>;
}

function conflictMessage(conflictType: string) {
  if (conflictType === 'availability') return 'Faculty availability does not include this day and time.';
  if (conflictType === 'faculty') return 'Faculty already has an overlapping schedule.';
  if (conflictType === 'room') return 'This physical room is already occupied during this time.';
  return 'Schedule conflict detected.';
}

function isValidTimeRange(row: GeneratedRow) {
  return Boolean(row.startTime && row.endTime && row.startTime < row.endTime);
}

const BOARD_START = 7 * 60;
const BOARD_END = 20 * 60;
const BOARD_SLOTS = Array.from({ length: (BOARD_END - BOARD_START) / 30 }, (_, index) => BOARD_START + index * 30);

function formatBoardTime(minutes: number) {
  const hours = Math.floor(minutes / 60);
  const suffix = hours >= 12 ? 'PM' : 'AM';
  const displayHour = hours % 12 || 12;
  return `${displayHour}:${String(minutes % 60).padStart(2, '0')} ${suffix}`;
}

function formatBoardSlot(minutes: number) {
  return `${formatBoardTime(minutes)} - ${formatBoardTime(minutes + 30)}`;
}

function boardMinutes(value: string) {
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

function overlaps(start: number, end: number, otherStart: number, otherEnd: number) {
  return start < otherEnd && end > otherStart;
}

function conflictTypes(row: GeneratedRow, rows: GeneratedRow[]) {
  const types = new Set<string>();
  rows.forEach((other) => {
    if (row.localId === other.localId || row.day !== other.day || !overlaps(boardMinutes(row.startTime), boardMinutes(row.endTime), boardMinutes(other.startTime), boardMinutes(other.endTime))) return;
    if (row.facultyId === other.facultyId) types.add('Faculty');
    if (row.roomId === other.roomId) types.add('Room');
    if (row.section && row.section === other.section) types.add('Section');
  });
  return [...types];
}

type SuggestedSlot = { day: string; startTime: string; endTime: string; label: string };

function findSuggestedSlot(row: GeneratedRow, rows: GeneratedRow[], availability: Array<{ day: string; startTime: string; endTime: string }>): SuggestedSlot | null {
  const duration = boardMinutes(row.endTime) - boardMinutes(row.startTime);
  for (const window of availability) {
    const windowStart = boardMinutes(window.startTime);
    const windowEnd = boardMinutes(window.endTime);
    for (let start = windowStart; start + duration <= windowEnd; start += 30) {
      const end = start + duration;
      const hasConflict = rows.some((other) => other.localId !== row.localId
        && other.day === window.day
        && overlaps(start, end, boardMinutes(other.startTime), boardMinutes(other.endTime))
        && (other.facultyId === row.facultyId || other.roomId === row.roomId || (row.section && row.section === other.section)));
      if (!hasConflict) return { day: window.day, startTime: `${String(Math.floor(start / 60)).padStart(2, '0')}:${String(start % 60).padStart(2, '0')}`, endTime: `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`, label: `${window.day} ${formatBoardTime(start)} - ${formatBoardTime(end)}` };
    }
  }
  return null;
}

function ScheduleRoomBoard({ rows, allRows, onUpdate, onDelete, color, savedColor, readOnly, facultyAvailability, programColors }: Readonly<{ rows: GeneratedRow[]; allRows: GeneratedRow[]; programColors: Map<string, ProgramColor>; onUpdate: (localId: string, field: keyof GeneratedRow, value: string) => void; onDelete: (localId: string) => void; color: string; savedColor: string; readOnly: boolean; facultyAvailability: Record<string, Array<{ day: string; startTime: string; endTime: string }>> }>) {
  const conflictingRows = rows.filter((row) => allRows.some((other) => (
    row.localId !== other.localId
      // Saved classes are already settled; only flag another program's booking against new rows.
      && !((row.isOtherProgram || other.isOtherProgram) && row.isSaved && other.isSaved)
      && row.day === other.day
      && overlaps(boardMinutes(row.startTime), boardMinutes(row.endTime), boardMinutes(other.startTime), boardMinutes(other.endTime))
      && (row.facultyId === other.facultyId || row.roomId === other.roomId || (row.section && row.section === other.section))
  )));

  return (
    <div className="overflow-x-auto rounded-lg border border-slate-300 bg-white shadow-sm">
        {conflictingRows.length > 0 && <div className="border-b border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800"><div className="font-semibold">Conflict preview</div>{[...new Map(conflictingRows.filter((row) => !row.isOtherProgram).map((row) => [row.localId, row])).values()].map((row) => { const suggestion = findSuggestedSlot(row, allRows, facultyAvailability[row.facultyId] || []); const types = conflictTypes(row, allRows); return <div key={row.localId} className="py-0.5">{row.code}{row.section ? ` (${row.section})` : ''} on {row.day} {formatBoardTime(boardMinutes(row.startTime))}-{formatBoardTime(boardMinutes(row.endTime))}. <span className="font-semibold">Conflict type:</span> {types.join(', ') || 'Schedule'}{types.length > 0 && '. '}<span className="font-semibold">Suggested open slot:</span> {suggestion ? suggestion.label : 'No open slot found in this faculty availability.'}{suggestion && !readOnly && <Button type="button" size="sm" variant="outline" className="ml-2 h-6 px-2 text-[11px]" onClick={() => { onUpdate(row.localId, 'day', suggestion.day); onUpdate(row.localId, 'startTime', suggestion.startTime); onUpdate(row.localId, 'endTime', suggestion.endTime); }}>Apply slot</Button>}</div>; })}</div>}
      <table className="w-full min-w-260 table-fixed border-collapse text-xs">
        <thead>
          <tr className="bg-slate-100 text-slate-800">
            <th className="w-40 whitespace-nowrap border border-slate-300 px-2 py-3 text-center font-bold uppercase">Time</th>
            {DAYS.slice(0, 6).map((day) => <th key={day} className="border border-slate-300 px-2 py-3 text-center font-bold uppercase">{day}</th>)}
        </tr>
        </thead>
        <tbody>
          {BOARD_SLOTS.map((slot) => (
            <tr key={slot} className="h-10">
              <th className="border border-slate-300 bg-slate-50 px-2 text-center font-semibold text-slate-600">{formatBoardSlot(slot)}</th>
              {DAYS.slice(0, 6).map((day) => {
                const row = rows
                  .filter((candidate) => candidate.day === day && boardMinutes(candidate.startTime) === slot)
                  .sort((left, right) => Number(Boolean(left.isSaved)) - Number(Boolean(right.isSaved)))[0];
                const active = rows.some((candidate) => candidate.day === day && boardMinutes(candidate.startTime) < slot && boardMinutes(candidate.endTime) > slot);
                if (active && !row) return null;
                if (!row) return <td key={`${day}-${slot}`} className="border border-slate-300 bg-white" />;
                const span = Math.max(1, Math.ceil((boardMinutes(row.endTime) - boardMinutes(row.startTime)) / 30));
                const slotHeight = 40;
                const hasConflict = conflictingRows.some((candidate) => candidate.localId === row.localId);
                if (row.isOtherProgram) {
                  const programColor = colorForProgram(programColors, row.facultyName);
                  return <td key={`${day}-${slot}`} rowSpan={span} style={{ height: `${span * slotHeight}px` }} className={`border border-slate-300 px-2 py-0 align-top ${hasConflict ? 'bg-rose-100' : 'bg-slate-50'}`}>
                    <div style={{ minHeight: `${span * slotHeight}px`, color: programColor.text, borderColor: hasConflict ? undefined : programColor.border, backgroundColor: hasConflict ? '#fca5a5' : programColor.background, backgroundImage: hasConflict ? undefined : 'repeating-linear-gradient(135deg, transparent 0 8px, rgba(255,255,255,0.35) 8px 16px)' }} className={`flex h-full flex-col gap-1 rounded-lg border border-dashed p-2.5 text-left ${hasConflict ? 'border-rose-700 ring-2 ring-rose-400' : ''}`} title={`${row.facultyName} already booked this room`}>
                      <div className="text-[10px] font-semibold uppercase tracking-wide">{row.facultyName}</div>
                      <div className="font-semibold leading-tight">{row.name}</div>
                      {(row.code || row.otherSection) && <div className="text-[11px]">{[row.code, row.otherSection].filter(Boolean).join(' · ')}</div>}
                      <div className="text-[11px] opacity-80">{formatBoardTime(boardMinutes(row.startTime))} - {formatBoardTime(boardMinutes(row.endTime))}</div>
                    </div>
                  </td>;
                }
                return <td key={`${day}-${slot}`} rowSpan={span} style={{ height: `${span * slotHeight}px` }} className={`border border-slate-300 px-2 py-0 align-top text-slate-900 ${hasConflict ? 'bg-rose-100' : 'bg-slate-50'}`}>
                  <div style={{ minHeight: `${span * slotHeight}px`, backgroundColor: hasConflict ? '#fca5a5' : row.isSaved ? savedColor : color }} className={`flex h-full flex-col gap-2 rounded-lg border p-2.5 text-left shadow-sm ${hasConflict ? 'border-rose-700 ring-2 ring-rose-400' : 'border-slate-700/40'}`}>
                    <div className="flex items-start justify-between gap-1">
                      <div className="min-w-0 font-semibold leading-tight"><div className="text-[10px] font-medium uppercase tracking-wide">{row.facultyName}</div>{row.name}<div className="font-normal">{row.code}{row.section ? ` · ${row.section}` : ''}</div></div>
                      {!row.isSaved && !readOnly && <button type="button" onClick={() => onDelete(row.localId)} className="shrink-0 p-1 text-slate-700 hover:text-rose-700" title="Delete generated row"><Trash2 className="h-3.5 w-3.5" /></button>}
                    </div>
                    <Select value={row.day} onValueChange={(value) => onUpdate(row.localId, 'day', value || 'Monday')} disabled={row.isSaved || readOnly}>
                      <SelectTrigger className="h-7 rounded border-slate-700 bg-white/70 px-1.5 text-[11px]"><SelectValue /></SelectTrigger>
                      <SelectContent>{DAYS.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}</SelectContent>
                    </Select>
                    <div className="grid grid-cols-2 gap-1">
                      <Input className="h-7 rounded border-slate-700 bg-white/70 px-1 text-[11px]" type="time" step="1800" value={row.startTime} onChange={(event) => onUpdate(row.localId, 'startTime', event.target.value)} disabled={row.isSaved || readOnly} />
                      <Input className="h-7 rounded border-slate-700 bg-white/70 px-1 text-[11px]" type="time" step="1800" value={row.endTime} onChange={(event) => onUpdate(row.localId, 'endTime', event.target.value)} disabled={row.isSaved || readOnly} />
                    </div>
                    <Input className="h-7 rounded border-slate-700 bg-white/70 px-1.5 text-[11px]" value={row.section} onChange={(event) => onUpdate(row.localId, 'section', event.target.value)} placeholder="Section" disabled={row.isSaved || readOnly} />
                  </div>
                </td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function ExpandableGeneratorCard({ isMinimized, onExpand, children }: Readonly<{ isMinimized: boolean; onExpand: () => void; children: ReactNode }>) {
  return <Card className={isMinimized ? 'cursor-pointer' : undefined} onClick={isMinimized ? onExpand : undefined}>{children}</Card>;
}

export function AIScheduleGenerator({ faculties, subjects, rooms, sections, createdBy, creatorRole, onSaved, termId = null, termLabel = null }: Readonly<AIScheduleGeneratorProps>) {
  // The preview and last generation are kept per semester, so one semester's preview is never
  // restored (and saved) into another. Selections are shared across semesters.
  const termStorageId = createdBy && termId ? `${createdBy}:term-${termId}` : createdBy;
  // The semester the current preview was generated for (returned by ai-generate); saving sends it
  // back so a rollover in between is refused instead of saving into the wrong semester.
  const [generatedTermId, setGeneratedTermId] = useState<string | null>(null);
  const [rows, setRows] = useState<GeneratedRow[]>([]);
  const [savedRows, setSavedRows] = useState<GeneratedRow[]>([]);
  const [unplaced, setUnplaced] = useState<Array<{ code: string; name: string; reason: string; section?: string; facultyId?: string; suggestion?: string }>>([]);
  const [aiSuggestionsAvailable, setAiSuggestionsAvailable] = useState(true);
  const [aiSuggestedPlacements, setAiSuggestedPlacements] = useState<AISuggestedPlacement[]>([]);
  const [unavailable, setUnavailable] = useState<Array<{ code: string; name: string; section?: string; reason: string; assignedFacultyName?: string; roomName?: string; hasPhysicalRoom?: boolean; roomId?: string; day?: string; startTime?: string; endTime?: string }>>([]);
  const [generationMessage, setGenerationMessage] = useState('');
  const [suggestions, setSuggestions] = useState<Array<{ label: string; value: string }>>([]);
  const [generating, setGenerating] = useState(false);
  const [saving, setSaving] = useState(false);
  const [roomScheduleRefresh, setRoomScheduleRefresh] = useState(0);
  const [selectedFacultyIds, setSelectedFacultyIds] = useState<string[]>([]);
  const [subjectsByFaculty, setSubjectsByFaculty] = useState<Record<string, SubjectAssignment[]>>({});
  const [activeFacultyId, setActiveFacultyId] = useState('');
  const [selectedSubjectId, setSelectedSubjectId] = useState('');
  const [subjectSelectOpen, setSubjectSelectOpen] = useState(false);
  const keepSubjectSelectOpen = useRef(false);
  const [isMinimized, setIsMinimized] = useState(true);
  const [activeFacultyAvailability, setActiveFacultyAvailability] = useState<Array<{ day: string; startTime: string; endTime: string; deliveryMode: DeliveryMode }>>([]);
  const [availabilityLoading, setAvailabilityLoading] = useState(false);
  const [facultyAvailability, setFacultyAvailability] = useState<Record<string, Array<{ day: string; startTime: string; endTime: string }>>>({});
  const [onlineFacultyAvailability, setOnlineFacultyAvailability] = useState<Record<string, Array<{ day: string; startTime: string; endTime: string; deliveryMode: DeliveryMode }>>>({});
  const [recommendations, setRecommendations] = useState<Recommendation[]>([]);
  const [selectedRecommendationId, setSelectedRecommendationId] = useState<string | null>(null);
  const [activeRecommendationId, setActiveRecommendationId] = useState<string | null>(null);
  const [originalRows, setOriginalRows] = useState<GeneratedRow[]>([]);
  const [validationMessages, setValidationMessages] = useState<string[]>([]);
  const [finalizationOpen, setFinalizationOpen] = useState(false);
  const [previewOnly, setPreviewOnly] = useState(false);
  const [lastGeneration, setLastGeneration] = useState<LastGeneration | null>(null);
  const [waitlist, setWaitlist] = useState<WaitlistEntry[]>([]);
  const [waitlistNotice, setWaitlistNotice] = useState('');
  const [removingWaitlistId, setRemovingWaitlistId] = useState<string | null>(null);
  // The user whose saved state has been restored in this mount. State (not a ref) so the save
  // effect below never runs with the empty defaults in the same commit as the restore.
  const [restoredUserId, setRestoredUserId] = useState<string | null>(null);

  const recommendationColors = ['#ffc000', '#7dd3fc', '#86efac'];
  const metaFacultyIds = new Set(faculties.map((faculty) => String(faculty.id)));

  // Restore once per user per mount, as soon as the department-scoped meta has loaded.
  // Later meta refreshes (e.g. after saving) never run this again, so they can't overwrite current picks.
  useEffect(() => {
    if (!createdBy || restoredUserId === createdBy || faculties.length === 0) return;
    const restored = restoreSelections(readStored('selections', createdBy), { faculties, subjects, sections });
    if (restored) {
      setSelectedFacultyIds(restored.selectedFacultyIds);
      setSubjectsByFaculty(restored.subjectsByFaculty);
      setActiveFacultyId(restored.activeFacultyId);
      if (restored.dropped > 0) toast({ title: 'Saved selections updated', description: `${restored.dropped} saved selection${restored.dropped === 1 ? ' is' : 's are'} no longer available and ${restored.dropped === 1 ? 'was' : 'were'} removed.`, type: 'info' });
    }
    setLastGeneration(parseLastGeneration(readStored('lastGeneration', termStorageId)));
    // The preview restores on its own, even if "Needs attention" was dismissed.
    const facultyIds = new Set(faculties.map((faculty) => String(faculty.id)));
    const preview = restorePreview(readStored('preview', termStorageId), facultyIds);
    if (preview) {
      setRecommendations(preview.recommendations.map((recommendation) => ({ ...recommendation, unplaced: [] }) as unknown as Recommendation));
      setActiveRecommendationId(preview.recommendations[0].id);
      setSelectedRecommendationId(null);
      setPreviewOnly(true);
      setGenerationMessage(`Showing the preview from the generation on ${new Date(preview.generatedAt).toLocaleString()}. It is not saved and may be out of date. Generate again to see current results.`);
    }
    setRestoredUserId(createdBy);
  }, [createdBy, restoredUserId, faculties, subjects, sections, termStorageId]);

  // Persist the working selections per user once restore has happened.
  useEffect(() => {
    if (!createdBy || restoredUserId !== createdBy) return;
    writeStored('selections', createdBy, selectedFacultyIds.length > 0 ? toStoredSelections(selectedFacultyIds, activeFacultyId, subjectsByFaculty) : null);
  }, [restoredUserId, createdBy, selectedFacultyIds, activeFacultyId, subjectsByFaculty]);

  // Room waiting list: classes that could not get a room because every suitable room was full.
  const loadWaitlist = async () => {
    try {
      const response = await fetch(withTermParam('/api/scheduling/waitlist', termId), { cache: 'no-store' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not load the waiting list.');
      setWaitlist(parseWaitlistEntries(body.data));
      setWaitlistNotice(body.setupRequired && typeof body.error === 'string' ? body.error : '');
    } catch (error) {
      setWaitlistNotice(error instanceof Error ? error.message : 'Could not load the waiting list.');
    }
  };

  useEffect(() => {
    if (createdBy) void loadWaitlist();
  }, [createdBy]);

  const removeFromWaitlist = async (entry: WaitlistEntry) => {
    setRemovingWaitlistId(entry.id);
    try {
      const response = await fetch(`/api/scheduling/waitlist?id=${encodeURIComponent(entry.id)}`, { method: 'DELETE' });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not remove the class from the waiting list.');
      setWaitlist((current) => current.filter((item) => item.id !== entry.id));
    } catch (error) {
      toast({ title: 'Waiting list not updated', description: error instanceof Error ? error.message : 'Please try again.', type: 'error' });
    } finally {
      setRemovingWaitlistId(null);
    }
  };

  // Adds the waiting classes to the current picks so the next "Generate" tries them again.
  const loadWaitlistIntoGenerator = () => {
    const { selections, skipped } = waitlistToSelections(waitlist, {
      facultyIds: new Set(faculties.map((faculty) => String(faculty.id))),
      subjectIds: new Set(subjects.map((subject) => String(subject.id))),
      sections,
    });
    const facultyIds = Object.keys(selections);
    if (facultyIds.length === 0) {
      toast({ title: 'Nothing to load', description: 'None of the waiting classes match the faculty, subjects, and sections available to you.', type: 'warning' });
      return;
    }
    setSelectedFacultyIds((current) => [...current, ...facultyIds.filter((id) => !current.includes(id))]);
    setSubjectsByFaculty((current) => {
      const next = { ...current };
      for (const facultyId of facultyIds) {
        const assignments = [...(next[facultyId] || [])];
        for (const { subjectId, sectionIds } of selections[facultyId]) {
          const index = assignments.findIndex((assignment) => String(assignment.id) === subjectId);
          if (index >= 0) {
            assignments[index] = { ...assignments[index], deliveryMode: 'on-campus', sectionIds: [...new Set([...assignments[index].sectionIds, ...sectionIds])] };
          } else {
            const subject = subjects.find((item) => String(item.id) === subjectId);
            if (subject) assignments.push({ ...subject, deliveryMode: 'on-campus', sectionIds });
          }
        }
        next[facultyId] = assignments;
      }
      return next;
    });
    setActiveFacultyId(facultyIds[0]);
    setIsMinimized(false);
    toast({
      title: 'Waiting classes loaded',
      description: `Press "Generate All-Room Schedule" to try them again.${skipped > 0 ? ` ${skipped} class${skipped === 1 ? ' was' : 'es were'} skipped because ${skipped === 1 ? 'it is' : 'they are'} not available to you.` : ''}`,
      type: 'info',
    });
  };

  // Hides only the "Needs attention" list. The preview and the picks are left alone.
  const dismissLastGeneration = () => {
    setLastGeneration(null);
    writeStored('lastGeneration', termStorageId, null);
  };

  // Clears only the read-only preview. "Needs attention" and the picks are left alone.
  const clearPreview = () => {
    setRecommendations([]);
    setActiveRecommendationId(null);
    setPreviewOnly(false);
    setGenerationMessage('');
    writeStored('preview', termStorageId, null);
  };

  // Hide entries that have since been scheduled (e.g. placed manually) or whose faculty left meta.
  const needsAttentionItems = filterUnscheduled(lastGeneration?.items || [], savedRows.filter((row) => !row.isOtherProgram), metaFacultyIds);

  const onlineAssignments = selectedFacultyIds.flatMap((facultyId) => {
    const faculty = faculties.find((item) => item.id === facultyId);
    return (subjectsByFaculty[facultyId] || [])
      .filter((assignment) => assignment.deliveryMode === 'online')
      .map((assignment) => ({ ...assignment, facultyId, facultyName: faculty?.name || facultyId }));
  });

  useEffect(() => {
    let cancelled = false;
    const loadRoomSchedules = async () => {
      try {
        const [schedules, otherProgramBookings] = await Promise.all([
          scheduleService.getSchedules(undefined, createdBy ? { id: createdBy, role: creatorRole } : undefined, termId),
          loadOtherProgramBookings(termId),
        ]);
        if (cancelled) return;
        const ownRows: GeneratedRow[] = schedules.filter((schedule) => schedule.status !== 'rejected').map((schedule) => ({
          localId: `saved-${schedule.id}`,
          subjectId: schedule.subjectId,
          facultyId: schedule.facultyId,
          facultyName: schedule.facultyName,
          code: schedule.subject?.code || 'Subject',
          name: schedule.subject?.name || 'Saved schedule',
          day: schedule.day,
          startTime: schedule.startTime,
          endTime: schedule.endTime,
          section: schedule.section || '',
          roomId: schedule.roomId,
          roomName: schedule.room?.name || 'Assigned room',
          units: String(schedule.units ?? ''),
          lectureContactHours: String(schedule.lectureContactHours ?? ''),
          labContactHours: String(schedule.labContactHours ?? ''),
          classSize: String(schedule.classSize ?? ''),
          loadType: schedule.loadType || 'regular',
          status: 'saved',
          isSaved: true,
          deliveryMode: isPhysicalRoom(schedule.room?.name) ? 'on-campus' : 'online',
        }));
        setSavedRows([...ownRows, ...toOtherProgramRows(otherProgramBookings, ownRows)]);
      } catch {
        if (!cancelled) setSavedRows([]);
      }
    };

    void loadRoomSchedules();
    return () => { cancelled = true; };
  }, [createdBy, creatorRole, roomScheduleRefresh, termId]);

  useEffect(() => {
    if (!activeFacultyId) {
      setActiveFacultyAvailability([]);
      return;
    }

    let cancelled = false;
    const loadAvailability = async () => {
      setAvailabilityLoading(true);
      try {
        const entries = await scheduleService.getFacultyAvailability(activeFacultyId);
        if (!cancelled) {
          const sortedAvailability = entries
            .map((entry) => ({ day: entry.day, startTime: entry.startTime, endTime: entry.endTime, deliveryMode: entry.deliveryMode }))
            .sort((left, right) => {
              const dayDifference = DAYS.indexOf(left.day) - DAYS.indexOf(right.day);
              return dayDifference || left.startTime.localeCompare(right.startTime);
            });
          setActiveFacultyAvailability(sortedAvailability);
        }
      } catch {
        if (!cancelled) setActiveFacultyAvailability([]);
      } finally {
        if (!cancelled) setAvailabilityLoading(false);
      }
    };

    void loadAvailability();
    return () => {
      cancelled = true;
    };
  }, [activeFacultyId]);

  useEffect(() => {
    let cancelled = false;
    if (selectedFacultyIds.length === 0) {
      setFacultyAvailability({});
      setOnlineFacultyAvailability({});
      return () => { cancelled = true; };
    }
    void Promise.all(selectedFacultyIds.map(async (facultyId) => {
      try {
        const entries = await scheduleService.getFacultyAvailability(facultyId);
        return [facultyId, entries.map((entry) => ({ day: entry.day, startTime: entry.startTime, endTime: entry.endTime, deliveryMode: entry.deliveryMode }))] as const;
      } catch {
        return [facultyId, []] as const;
      }
    })).then((entries) => {
      if (!cancelled) {
        setFacultyAvailability(Object.fromEntries(entries.map(([facultyId, rows]) => [facultyId, rows.filter((entry) => entry.deliveryMode !== 'online').map(({ day, startTime, endTime }) => ({ day, startTime, endTime }))])));
        setOnlineFacultyAvailability(Object.fromEntries(entries));
      }
    });
    return () => { cancelled = true; };
  }, [selectedFacultyIds]);

  const toggleMinimized = (event: React.MouseEvent<HTMLElement>) => {
    event.stopPropagation();
    setIsMinimized((current) => !current);
  };

  const validateRows = (candidateRows: GeneratedRow[]) => {
    const messages: string[] = [];
    const rowsToCheck = [...savedRows, ...candidateRows];
    rowsToCheck.forEach((row, index) => {
      if (!isValidTimeRange(row)) messages.push(`${row.code} has an invalid time range.`);
      const rowStart = boardMinutes(row.startTime);
      const rowEnd = boardMinutes(row.endTime);
      rowsToCheck.slice(index + 1).forEach((other) => {
        if (row.isSaved && other.isSaved) return;
        if (row.day !== other.day || !overlaps(rowStart, rowEnd, boardMinutes(other.startTime), boardMinutes(other.endTime))) return;
        if (row.facultyId === other.facultyId) messages.push(`${row.facultyName} is double-booked on ${row.day}.`);
        if (isPhysicalRoom(row.roomName) && isPhysicalRoom(other.roomName) && row.roomId === other.roomId) messages.push(`${row.roomName} is double-booked on ${row.day}.`);
        if (row.section && row.section === other.section) messages.push(`Section ${row.section} has overlapping classes on ${row.day}.`);
      });
      const availability = isPhysicalRoom(row.roomName)
        ? facultyAvailability[row.facultyId] || []
        : (onlineFacultyAvailability[row.facultyId] || []).map(({ day, startTime, endTime }) => ({ day, startTime, endTime }));
      if (availability.length > 0 && !availability.some((window) => window.day === row.day && row.startTime >= window.startTime && row.endTime <= window.endTime)) {
        messages.push(`${row.code} is outside ${row.facultyName}'s availability.`);
      }
    });
    return [...new Set(messages)];
  };

  const updateRow = (localId: string, field: keyof GeneratedRow, value: string) => setRows((current) => {
    const next = current.map((row) => row.localId === localId ? { ...row, [field]: value, status: 'idle' as RowStatus, statusMessage: undefined } : row);
    setValidationMessages(validateRows(next));
    return next;
  });

  const deleteRow = (localId: string) => setRows((current) => {
    const next = current.filter((item) => item.localId !== localId);
    setValidationMessages(validateRows(next));
    return next;
  });

  const toggleFaculty = (facultyId: string) => {
    setSelectedFacultyIds((current) => current.includes(facultyId) ? current.filter((id) => id !== facultyId) : [...current, facultyId]);
    setActiveFacultyId(facultyId);
    setSelectedSubjectId('');
  };

  const toggleSubject = (facultyId: string, subject: Subject) => setSubjectsByFaculty((current) => {
    const selected = current[facultyId] || [];
    return { ...current, [facultyId]: selected.some((item) => item.id === subject.id) ? selected.filter((item) => item.id !== subject.id) : [...selected, { ...subject, deliveryMode: 'on-campus', sectionIds: [] }] };
  });

  const changeSubjectDeliveryMode = (facultyId: string, subjectId: string, deliveryMode: DeliveryMode | null) => {
    if (!deliveryMode) return;
    setSubjectsByFaculty((current) => ({
      ...current,
      [facultyId]: (current[facultyId] || []).map((assignment) => assignment.id === subjectId ? { ...assignment, deliveryMode } : assignment),
    }));
  };

  const toggleSubjectSection = (facultyId: string, subjectId: string, sectionId: string) => {
    setSubjectsByFaculty((current) => ({
      ...current,
      [facultyId]: (current[facultyId] || []).map((assignment) => {
        if (assignment.id !== subjectId) return assignment;
        const sectionIds = assignment.sectionIds.includes(sectionId)
          ? assignment.sectionIds.filter((id) => id !== sectionId)
          : [...assignment.sectionIds, sectionId];
        return { ...assignment, sectionIds };
      }),
    }));
  };

  const generate = async () => {
    const selectedAssignments = selectedFacultyIds.map((facultyId) => ({ facultyId, subjects: subjectsByFaculty[facultyId] || [] }));
    const hasMissingSections = selectedAssignments.some((assignment) => assignment.subjects.some((subject) => subject.sectionIds.length === 0));
    const onlineRoom = rooms.find((room) => !isPhysicalRoom(room.name)) || { id: 'online', name: 'Online', capacity: 0 };
    const onlinePlacement = buildOnlinePlacements(onlineAssignments, sections, onlineFacultyAvailability, savedRows, onlineRoom);
    if (onlinePlacement.unplaced.length > 0) {
      setUnplaced(onlinePlacement.unplaced);
      setRecommendations([]);
      setSelectedRecommendationId(null);
      setGenerationMessage('No complete conflict-free schedule was generated. Nothing was placed because one or more online classes do not fit the saved faculty availability.');
      toast({ title: 'Schedule needs more availability', description: 'Add a valid online availability window for every unplaced class, then generate again.', type: 'warning' });
      return;
    }
    const assignments = selectedAssignments.map(({ facultyId, subjects: facultySubjects }) => ({ facultyId, subjects: facultySubjects.filter((subject) => subject.deliveryMode === 'on-campus').map((subject) => ({ subjectId: subject.id, code: subject.code, name: subject.name, requiredEquipmentType: subject.required_equipment_type || null, sections: subject.sectionIds.map((sectionId) => sections.find((section) => section.id === sectionId)?.name || sectionId), classType: (subject.lab_units ?? 0) > 0 && (subject.lecture_units ?? 0) === 0 ? 'lab' : 'lecture', durationMinutes: Number(subject.hours) > 0 ? Number(subject.hours) * 60 : undefined })) })).filter((assignment) => assignment.subjects.length > 0);
    if (hasMissingSections || selectedAssignments.some((assignment) => assignment.subjects.length === 0)) {
      toast({ title: 'A few details are missing', description: 'Select at least one section for every subject and assign at least one subject to each faculty member.', type: 'warning' });
      return;
    }
    if (assignments.length === 0) {
      setPreviewOnly(false);
      const onlineRecommendation: Recommendation = { id: 'online-schedule', generated: [], onlineGenerated: onlinePlacement.generated, unplaced: onlinePlacement.unplaced, summary: { conflicts: 0, scheduled: onlinePlacement.generated.length, total: onlinePlacement.generated.length + onlinePlacement.unplaced.length, workload: 'Online classes use no physical room capacity.', notes: 'Online classes were placed within online faculty availability.' } };
      setRecommendations(onlinePlacement.generated.length > 0 ? [onlineRecommendation] : []);
      setSelectedRecommendationId(onlinePlacement.generated.length > 0 ? onlineRecommendation.id : null);
      const nextRows = onlinePlacement.generated.map((row) => ({ ...row, localId: makeId(), status: 'idle' as RowStatus }));
      setRows(nextRows);
      setOriginalRows(nextRows.map((row) => ({ ...row })));
      setUnplaced(onlinePlacement.unplaced);
      setUnavailable([]);
      setSuggestions([]);
      setGenerationMessage(onlinePlacement.generated.length > 0 ? 'Online subjects were placed in the online matrix.' : 'No online subjects could be placed within the saved online availability.');
      toast({ title: 'Online matrix ready', description: `${onlinePlacement.generated.length} online class${onlinePlacement.generated.length === 1 ? '' : 'es'} placed.`, type: onlinePlacement.generated.length > 0 ? 'success' : 'warning' });
      return;
    }
    setGenerating(true);
    setGenerationMessage('The AI is preparing your schedule. This may take a moment while it checks availability, rooms, and existing classes.');
    setSuggestions([]);
    try {
      const response = await fetch('/api/scheduling/ai-generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          assignments,
          termId,
        }),
      });
      const data = await response.json();
      if (response.status === 409 && data?.code === 'SEMESTER_CHANGED') throw new SemesterChangedError(data.error);
      setGeneratedTermId(typeof data?.termId === 'string' ? data.termId : termId);
      const withOnline = (list: Recommendation[]): Recommendation[] => list.map((recommendation) => ({
        ...recommendation,
        generated: recommendation.generated.filter((row) => isPhysicalRoom(row.roomName)),
        onlineGenerated: onlinePlacement.generated,
        unplaced: [...recommendation.unplaced, ...onlinePlacement.unplaced],
        summary: { ...recommendation.summary, scheduled: recommendation.summary.scheduled + onlinePlacement.generated.length, total: recommendation.summary.total + onlinePlacement.generated.length + onlinePlacement.unplaced.length },
      }));
      const failedItems = response.status === 422 ? parseNeedsAttentionItems(data.unplaced) : [];
      if (failedItems.length > 0) {
        // Some classes could not be placed: show the reasons and a read-only preview. Nothing is saved.
        const previewRecommendations = withOnline(Array.isArray(data.recommendations) ? data.recommendations : [])
          .filter((recommendation) => recommendation.summary.scheduled > 0)
          .sort((left, right) => right.summary.scheduled - left.summary.scheduled);
        const best = previewRecommendations[0];
        const nextLastGeneration: LastGeneration = {
          generatedAt: new Date().toISOString(),
          placedCount: best?.summary.scheduled || 0,
          totalCount: best?.summary.total || failedItems.length,
          items: failedItems,
        };
        setLastGeneration(nextLastGeneration);
        writeStored('lastGeneration', termStorageId, nextLastGeneration);
        // Separate key: if the preview is too large for the quota, "Needs attention" still persists.
        writeStored('preview', termStorageId, previewRecommendations.length > 0 ? toStoredPreview(nextLastGeneration.generatedAt, previewRecommendations) : null);
        // Selections (selectedFacultyIds, subjectsByFaculty, activeFacultyId) are intentionally untouched.
        setRecommendations(previewRecommendations);
        setActiveRecommendationId(best?.id || null);
        setSelectedRecommendationId(null);
        setPreviewOnly(true);
        setRows([]);
        setUnplaced([]);
        setAiSuggestedPlacements([]);
        setUnavailable([]);
        const preflightMessage = typeof data.preflight?.message === 'string' ? data.preflight.message : '';
        setGenerationMessage(preflightMessage
          ? `${preflightMessage} Review the classes that need attention, adjust, and generate again.`
          : best
          ? `${failedItems.length} class${failedItems.length === 1 ? '' : 'es'} could not be placed. The preview below shows what could be placed, but it cannot be saved yet. Review the classes that need attention, adjust, and generate again.`
          : `None of the classes could be placed. Review the classes that need attention below, adjust, and generate again.`);
        const waitlisted = Number(data.waitlisted) || 0;
        const waitlistNote = waitlisted > 0 ? ` ${waitlisted} class${waitlisted === 1 ? ' was' : 'es were'} added to the room waiting list.` : '';
        toast(preflightMessage
          ? { title: 'Rooms are full', description: `${preflightMessage}${waitlistNote}`, type: 'warning' }
          : { title: 'Some classes need attention', description: `${failedItems.length} class${failedItems.length === 1 ? '' : 'es'} could not be placed. See "Needs attention" for the reasons.${waitlistNote}`, type: 'warning' });
        return;
      }
      if (!response.ok) throw new Error(data.error || 'Could not generate schedule.');
      const nextRecommendations = withOnline(data.recommendations || []);
      // A complete run supersedes the stored 422 preview. "Needs attention" stays until dismissed.
      writeStored('preview', termStorageId, null);
      setPreviewOnly(false);
      setRecommendations(nextRecommendations);
      setActiveRecommendationId(nextRecommendations[0]?.id || null);
      setSelectedRecommendationId(null);
      setRows([]);
      setUnplaced([]);
      setAiSuggestionsAvailable(false);
      setAiSuggestedPlacements([]);
      setUnavailable(data.unavailable || []);
      const generatedCount = nextRecommendations[0]?.summary.scheduled || 0;
      setGenerationMessage(nextRecommendations.length > 0
        ? `The AI prepared ${nextRecommendations.length} complete schedule recommendations for review. Choose one to edit before finalizing.`
        : `The AI could not place any classes this time. Review the details below, adjust the room or availability, and try again.`);
      toast({ title: 'AI recommendations are ready', description: `${nextRecommendations.length} complete schedule${nextRecommendations.length === 1 ? '' : 's'} are ready for review${onlineAssignments.length > 0 ? `. ${onlineAssignments.length} online subject${onlineAssignments.length === 1 ? '' : 's'} were left out of the room schedule` : ''}.`, type: generatedCount > 0 ? 'success' : 'warning' });
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      const isServiceError = /MISTRAL|AI schedule generation|temporarily unavailable|failed \(/i.test(message);
      const userMessage = isServiceError
        ? 'The AI service is temporarily unavailable. Please try again in a moment.'
        : message || 'Please review the selected faculty, subjects, sections, and room data, then try again.';
      // Do not leave a previous run's recommendations on screen under a new error.
      setRecommendations([]);
      setActiveRecommendationId(null);
      setSelectedRecommendationId(null);
      setPreviewOnly(false);
      setRows([]);
      setGenerationMessage(`We could not finish the schedule. ${userMessage}`);
      toast({ title: 'Schedule could not be prepared', description: userMessage, type: 'error' });
    } finally {
      setGenerating(false);
      void loadWaitlist();
    }
  };

  const chooseRecommendation = (recommendation: Recommendation) => {
    const chosenRows = [...recommendation.generated, ...(recommendation.onlineGenerated || [])].map((row) => ({
      ...row,
      localId: makeId(),
      units: String(row.units ?? ''),
      lectureContactHours: String(row.lectureContactHours ?? ''),
      labContactHours: String(row.labContactHours ?? ''),
      classSize: String(row.classSize ?? ''),
      status: 'idle' as RowStatus,
    }));
    setSelectedRecommendationId(recommendation.id);
    setRows(chosenRows);
    setOriginalRows(chosenRows.map((row) => ({ ...row })));
    setUnplaced(recommendation.unplaced);
    setValidationMessages(validateRows(chosenRows));
    toast({ title: `${recommendation.id.replace('-', ' ')} selected`, description: 'The schedule is now editable. Review any warnings before finalizing.', type: 'success' });
  };

  const resetRows = () => {
    const reset = originalRows.map((row) => ({ ...row, status: 'idle' as RowStatus, statusMessage: undefined }));
    setRows(reset);
    setValidationMessages(validateRows(reset));
    toast({ title: 'Changes reset', description: 'The selected recommendation has been restored.', type: 'success' });
  };

  const returnToRecommendations = () => {
    setSelectedRecommendationId(null);
    setRows([]);
    setOriginalRows([]);
    setUnplaced([]);
    setValidationMessages([]);
  };

  const applyAISuggestions = () => {
    if (aiSuggestedPlacements.length === 0) return;
    const suggestedRows = aiSuggestedPlacements.map((row) => ({
      ...row,
      localId: makeId(),
      units: String(row.units ?? ''),
      lectureContactHours: String(row.lectureContactHours ?? ''),
      labContactHours: String(row.labContactHours ?? ''),
      classSize: String(row.classSize ?? ''),
      status: 'idle' as RowStatus,
    }));
    setRows((current) => [...current, ...suggestedRows]);
    setUnplaced((current) => current.filter((item) => !aiSuggestedPlacements.some((placement) => placement.code === item.code && placement.section === item.section && placement.facultyId === item.facultyId)));
    setAiSuggestedPlacements([]);
    toast({ title: 'AI suggestions applied', description: `${suggestedRows.length} alternative class${suggestedRows.length === 1 ? '' : 'es'} added to the matrix for review.`, type: 'success' });
  };

  const saveRow = async (row: GeneratedRow) => {
    setRows((current) => current.map((item) => item.localId === row.localId ? { ...item, status: 'saving', statusMessage: undefined } : item));
    try {
      if (!isValidTimeRange(row)) throw new Error('End time must be after start time.');
      const room = rooms.find((item) => item.id === row.roomId);
      if (!room) throw new Error(`Room "${row.roomName}" not found.`);
      let subjectId = row.subjectId;
      if (!subjectId) subjectId = (await scheduleService.createSubject({ code: row.code.trim(), name: row.name.trim() })).data?.id;
      if (!subjectId) throw new Error('Could not resolve subject.');
      const result = await scheduleService.createSchedule({ facultyId: row.facultyId, subjectId, roomId: room.id, section: row.section.trim(), day: row.day, startTime: row.startTime, endTime: row.endTime, units: row.units === '' ? undefined : Number(row.units), lectureContactHours: row.lectureContactHours === '' ? undefined : Number(row.lectureContactHours), labContactHours: row.labContactHours === '' ? undefined : Number(row.labContactHours), classSize: row.classSize === '' ? undefined : Number(row.classSize), loadType: row.loadType, createdBy: createdBy || creatorRole, creatorRole, termId: generatedTermId ?? termId });
      if (!result.success) {
        const message = conflictMessage(result.conflict.conflict_type);
        setSuggestions((current) => [...current, ...(result.conflict.suggestions?.suggested_time_slots || []).map((slot) => ({ label: 'Alternative time', value: `${slot.day}, ${slot.start_time}-${slot.end_time}` })), ...(result.conflict.suggestions?.suggested_rooms || []).map((room) => ({ label: 'Alternative room', value: room.name }))]);
        setRows((current) => current.map((item) => item.localId === row.localId ? { ...item, status: 'conflict', statusMessage: message } : item));
        return false;
      }
      setRows((current) => current.map((item) => item.localId === row.localId ? { ...item, status: 'saved' } : item));
      return true;
    } catch (error) {
      if (error instanceof SemesterChangedError) throw error;
      setRows((current) => current.map((item) => item.localId === row.localId ? { ...item, status: 'error', statusMessage: error instanceof Error ? error.message : 'Could not save this row.' } : item));
      return false;
    }
  };

  const saveAll = () => {
    if (rows.length === 0) return;
    if (validationMessages.length > 0) {
      toast({ title: 'Resolve schedule warnings first', description: 'The selected schedule has conflicts or availability issues.', type: 'warning' });
      return;
    }
    if (unplaced.length > 0) {
      toast({ title: 'Schedule is incomplete', description: 'Resolve the classes needing attention before finalizing.', type: 'warning' });
      return;
    }
    setFinalizationOpen(true);
  };

  const finalizeSchedule = async () => {
    setFinalizationOpen(false);
    setSaving(true);
    let savedCount = 0;
    try {
      for (const row of rows) if (await saveRow(row)) savedCount += 1;
    } catch (error) {
      if (!(error instanceof SemesterChangedError)) throw error;
      // The semester was archived (rolled over) since generation: stop, nothing more is saved.
      setRows((current) => current.map((item) => item.status === 'saving' ? { ...item, status: 'error', statusMessage: error.message } : item));
      toast({ title: 'Semester changed', description: `${error.message}${savedCount > 0 ? ` ${savedCount} class${savedCount === 1 ? ' was' : 'es were'} saved before the change.` : ''}`, type: 'error' });
    }
    setRows((current) => current.filter((row) => row.status !== 'saved'));
    setSaving(false);
    if (savedCount > 0) {
      toast({ title: 'Schedule saved', description: `${savedCount} class${savedCount === 1 ? '' : 'es'} saved.`, type: 'success' });
      setRoomScheduleRefresh((current) => current + 1);
      void loadWaitlist();
      await onSaved?.();
    } else toast({ title: 'Save failed', description: 'No classes were saved. Check the row errors below.', type: 'error' });
  };

  return <><ExpandableGeneratorCard isMinimized={isMinimized} onExpand={() => setIsMinimized(false)}><CardHeader className="flex cursor-pointer flex-row items-center justify-between gap-3" onClick={toggleMinimized}><CardTitle>Automatic Schedule Generator</CardTitle><Button type="button" size="icon-sm" variant="ghost" onClick={toggleMinimized} aria-label={isMinimized ? 'Restore automatic schedule generator' : 'Minimize automatic schedule generator'} title={isMinimized ? 'Restore automatic schedule generator' : 'Minimize automatic schedule generator'}>{isMinimized ? <ChevronDown /> : <ChevronUp />}</Button></CardHeader>{!isMinimized && <CardContent className="space-y-5">
    {termLabel && <p className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-sm text-slate-700">Generating for <strong>{termLabel}</strong>. Classes are checked against this semester only and saved into it.</p>}
    <p className="text-sm text-slate-500">Select the faculty members and assign their subjects and sections. The AI will distribute classes across all available rooms, schedule part-time faculty first, and reserve computer laboratories for computer-dependent subjects.</p>
    <div className="space-y-2">
      <div className="text-sm font-medium text-slate-700">1. Faculty members</div>
      <div className="grid gap-2 md:grid-cols-2">{faculties.map((faculty) => <button key={faculty.id} type="button" onClick={() => toggleFaculty(faculty.id)} className={`rounded-lg border px-3 py-2 text-left text-sm ${selectedFacultyIds.includes(faculty.id) ? 'border-red-300 bg-red-50 text-red-900' : 'border-slate-200 hover:bg-slate-50'}`}><span className="font-medium">{faculty.name}</span><span className="block text-xs text-slate-500">{(subjectsByFaculty[faculty.id] || []).length} subject(s) assigned</span></button>)}</div>
    </div>
    {selectedFacultyIds.length > 0 && <div className="space-y-3">
      <div className="text-sm font-medium text-slate-700">2. Assign subjects by faculty</div>
      <div className="flex flex-wrap gap-2">{selectedFacultyIds.map((facultyId) => { const faculty = faculties.find((item) => item.id === facultyId); return <Button key={facultyId} type="button" size="sm" variant={activeFacultyId === facultyId ? 'default' : 'outline'} onClick={() => { setActiveFacultyId(facultyId); setSelectedSubjectId(''); }}>{faculty?.name || facultyId}</Button>; })}</div>
      {activeFacultyId && <div className="grid gap-3 md:grid-cols-2">
        <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-3 md:col-span-2">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-medium text-amber-950">Availability for {faculties.find((item) => item.id === activeFacultyId)?.name}</div>
            {availabilityLoading && <Loader2 className="h-4 w-4 animate-spin text-amber-700" aria-label="Loading availability" />}
          </div>
          {availabilityLoading ? <div className="text-xs text-amber-800">Loading saved availability...</div> : activeFacultyAvailability.length === 0 ? <div className="text-xs text-amber-800">No saved on-campus availability. The generator may flag placements outside this faculty member&apos;s available hours.</div> : <div className="flex flex-wrap gap-2">{activeFacultyAvailability.map((entry, index) => <span key={`${entry.day}-${entry.startTime}-${entry.endTime}-${index}`} className="rounded-md border border-amber-300 bg-white px-2 py-1 text-xs text-amber-950"><span className="font-semibold">{entry.day}</span> {formatTimeToTwelveHour(entry.startTime)} - {formatTimeToTwelveHour(entry.endTime)}</span>)}</div>}
        </div>
        <div className="space-y-2">
          <label htmlFor="ai-subject-code" className="text-sm font-medium text-slate-700">Subject code</label>
          <Select
            open={subjectSelectOpen}
            onOpenChange={(open) => {
              if (!open && keepSubjectSelectOpen.current) {
                keepSubjectSelectOpen.current = false;
                setSubjectSelectOpen(true);
                return;
              }
              setSubjectSelectOpen(open);
            }}
            value={selectedSubjectId}
            onValueChange={(value) => {
              const subject = subjects.find((item) => item.id === value);
              if (subject) toggleSubject(activeFacultyId, subject);
              setSelectedSubjectId('');
              keepSubjectSelectOpen.current = true;
            }}
          >
            <SelectTrigger id="ai-subject-code" className="h-10">
              <SelectValue placeholder="Select a subject code" />
            </SelectTrigger>
            <SelectContent>
              {subjects.length === 0
                ? <SelectItem value="no-subjects" disabled>No saved subjects available</SelectItem>
                : subjects.map((subject) => <SelectItem key={subject.id} value={subject.id}><span className="font-medium">{subject.code}</span><span className="text-slate-500">{subject.name}</span></SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="space-y-2">
          <div className="text-sm font-medium text-slate-700">Assigned to {faculties.find((item) => item.id === activeFacultyId)?.name}</div>
          <div className="space-y-2 rounded-lg border border-slate-200 p-2">
            {(subjectsByFaculty[activeFacultyId] || []).length === 0 ? <span className="text-sm text-slate-400">No subjects assigned yet.</span> : (subjectsByFaculty[activeFacultyId] || []).map((assignment) => <div key={assignment.id} className="rounded-md bg-slate-50 p-2">
              <div className="flex items-center gap-2">
                <div className="min-w-0 flex-1 text-xs"><span className="font-medium text-slate-900">{assignment.code}</span><span className="ml-2 text-slate-500">{assignment.name}</span></div>
                <Select value={assignment.deliveryMode} onValueChange={(value) => changeSubjectDeliveryMode(activeFacultyId, assignment.id, value as DeliveryMode)}><SelectTrigger className="h-8 w-32 rounded-md px-2 text-xs"><SelectValue /></SelectTrigger><SelectContent><SelectItem value="on-campus">On campus</SelectItem><SelectItem value="online">Online</SelectItem></SelectContent></Select>
                <button type="button" className="px-1 text-xs font-medium text-slate-500 hover:text-rose-700" onClick={() => toggleSubject(activeFacultyId, assignment)} aria-label={`Remove ${assignment.code}`}>x</button>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1"><span className="mr-1 text-[10px] font-medium uppercase text-slate-500">Sections</span>{sections.filter((section) => hasMatchingYearLevel(assignment, section)).map((section) => <button key={section.id} type="button" onClick={() => toggleSubjectSection(activeFacultyId, assignment.id, section.id)} className={`rounded border px-1.5 py-0.5 text-[10px] ${assignment.sectionIds.includes(section.id) ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-300 bg-white text-slate-600'}`}>{section.name}</button>)}</div>
            </div>)}
          </div>
        </div>
      </div>}
    </div>}
    {onlineAssignments.length > 0 && <div className="space-y-1 rounded-lg border border-sky-200 bg-sky-50 p-3 text-sm text-sky-900"><div className="font-semibold">Online subjects will use the online matrix</div>{onlineAssignments.map((assignment) => <div key={`${assignment.facultyName}-${assignment.id}`}>{assignment.code} - {assignment.name} ({assignment.facultyName}) will be placed using online availability and will not use a physical room.</div>)}</div>}
    <Button type="button" onClick={generate} disabled={generating || saving || selectedFacultyIds.length === 0}>{generating && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Generate All-Room Schedule</Button>
    {generationMessage && <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900"><div className="font-semibold">Generation result</div><p className="mt-1">{generationMessage}</p></div>}
    {lastGeneration && needsAttentionItems.length > 0 && <div className="space-y-3 rounded-lg border border-rose-200 bg-rose-50 p-4" aria-live="polite">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="text-sm font-semibold text-rose-900">Needs attention ({needsAttentionItems.length})</div>
          <p className="text-xs text-rose-800">From the last generation on {new Date(lastGeneration.generatedAt).toLocaleString()}{lastGeneration.totalCount > 0 ? ` · ${lastGeneration.placedCount} of ${lastGeneration.totalCount} classes could be placed` : ''}. These classes are not scheduled yet.</p>
        </div>
        <Button type="button" size="sm" variant="outline" onClick={dismissLastGeneration}>Dismiss</Button>
      </div>
      <ul className="space-y-2">
        {needsAttentionItems.map((item) => <li key={item.key} className="rounded-md border border-rose-200 bg-white px-3 py-2 text-sm text-slate-800">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`rounded border px-1.5 py-0.5 text-[11px] font-semibold ${CAUSE_BADGE_CLASSES[item.cause]}`}>{UNPLACED_CAUSE_LABELS[item.cause]}</span>
            <span className="font-semibold">{item.code}{item.name ? ` - ${item.name}` : ''}</span>
            {item.section && <span className="text-xs text-slate-500">{item.section}</span>}
            {item.facultyName && <span className="text-xs text-slate-500">· {item.facultyName}</span>}
          </div>
          <p className="mt-1">{item.message}</p>
          {item.howToFix.length > 0 && <details className="mt-1 text-xs text-slate-600"><summary className="cursor-pointer select-none font-medium text-slate-700">How to fix</summary><ol className="mt-1 list-decimal space-y-0.5 pl-5">{item.howToFix.map((fix) => <li key={fix}>{fix}</li>)}</ol></details>}
        </li>)}
      </ul>
    </div>}
    {(waitlist.length > 0 || waitlistNotice) && <div className="space-y-3 rounded-lg border border-sky-200 bg-sky-50 p-4" aria-live="polite">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="text-sm font-semibold text-sky-900">Room waiting list ({waitlist.length})</div>
          <p className="text-xs text-sky-800">These classes could not get a room because every suitable room was full. They stay here, oldest first, until they are scheduled or removed.</p>
        </div>
        {waitlist.length > 0 && <Button type="button" size="sm" onClick={loadWaitlistIntoGenerator} disabled={generating || saving}>Load into generator</Button>}
      </div>
      {waitlistNotice && <p className="text-xs text-sky-900">{waitlistNotice}</p>}
      {waitlist.length > 0 && <ol className="space-y-2">
        {waitlist.map((entry, index) => <li key={entry.id} className="flex items-start gap-3 rounded-md border border-sky-200 bg-white px-3 py-2 text-sm text-slate-800">
          <span className="mt-0.5 w-6 shrink-0 text-right text-xs font-semibold text-sky-700">#{index + 1}</span>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{entry.code}{entry.name ? ` - ${entry.name}` : ''}</span>
              <span className="text-xs text-slate-500">{entry.section}</span>
              {entry.facultyName && <span className="text-xs text-slate-500">· {entry.facultyName}</span>}
            </div>
            {entry.reason && <p className="mt-1 text-xs text-slate-600">{entry.reason}</p>}
            <p className="mt-1 text-[11px] text-slate-500">Waiting since {entry.createdAt ? new Date(entry.createdAt).toLocaleString() : 'unknown'} · tried {entry.attempts} time{entry.attempts === 1 ? '' : 's'}</p>
          </div>
          <Button type="button" size="icon-sm" variant="ghost" onClick={() => removeFromWaitlist(entry)} disabled={removingWaitlistId === entry.id} aria-label={`Remove ${entry.code} ${entry.section} from the waiting list`} title="Remove from waiting list">{removingWaitlistId === entry.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}</Button>
        </li>)}
      </ol>}
    </div>}
    {unplaced.length > 0 && <div className="space-y-2 rounded-lg border border-amber-200 bg-amber-50 p-4"><div className="text-sm font-semibold text-amber-900">Classes needing attention</div><p className="text-xs text-amber-800">These classes were not added because the AI could not find a conflict-free placement.</p>{unplaced.map((item, index) => <div key={`unplaced-${item.facultyId || 'faculty'}-${item.code}-${item.section || 'section'}-${index}`} className="flex gap-2 text-sm text-amber-900"><AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" /><span><strong>{item.code} - {item.name}:</strong> {item.reason}</span></div>)}</div>}
    {unplaced.length > 0 && <div className="space-y-3 rounded-lg border border-blue-200 bg-blue-50 p-4"><div className="text-sm font-semibold text-blue-900">AI help</div>{aiSuggestionsAvailable && unplaced.some((item) => item.suggestion) && unplaced.filter((item) => item.suggestion).map((item, index) => <div key={`suggestion-${item.facultyId || 'faculty'}-${item.code}-${item.section || 'section'}-${index}`} className="flex gap-2 text-sm text-blue-900"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /><span><strong>{item.code} - {item.name}:</strong> {item.suggestion}</span></div>)}{aiSuggestedPlacements.length > 0 ? <><p className="text-sm text-blue-800">The AI found alternative rooms and times that you can review before saving.</p><Button type="button" onClick={applyAISuggestions}>Apply AI alternatives ({aiSuggestedPlacements.length})</Button></> : !aiSuggestionsAvailable && <p className="text-sm text-blue-800">AI help is unavailable right now. Please try generating again later.</p>}</div>}
    {unavailable.length > 0 && <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-4"><div className="text-sm font-semibold text-slate-700">Existing assignments</div><p className="text-xs text-slate-500">These classes are already on the master schedule and are shown here even when they use another room.</p>{unavailable.map((item) => <div key={`${item.code}-${item.name}-${item.section || 'subject'}-${item.assignedFacultyName || 'faculty'}`} className="rounded-md border border-slate-200 bg-white px-3 py-2 text-sm text-slate-600"><div><strong>{item.code} - {item.name}{item.section ? ` (${item.section})` : ''}</strong> is assigned to {item.assignedFacultyName || 'another faculty member'}.</div><div className="mt-1 text-xs text-slate-500">{item.day} {item.startTime && item.endTime ? `${item.startTime} - ${item.endTime}` : ''} · {item.hasPhysicalRoom ? item.roomName : 'No physical room assigned'}{item.roomId ? ` · Room ID: ${item.roomId}` : ''}</div></div>)}</div>}
    {suggestions.length > 0 && <div className="space-y-2 rounded-lg border border-blue-200 bg-blue-50 p-4"><div className="text-sm font-semibold text-blue-900">Conflict suggestions</div>{suggestions.map((suggestion, index) => <div key={`${suggestion.label}-${suggestion.value}-${index}`} className="text-sm text-blue-900"><strong>{suggestion.label}:</strong> {suggestion.value}</div>)}</div>}
    {recommendations.length > 0 && !selectedRecommendationId && (() => {
      const activeRecommendation = recommendations.find((recommendation) => recommendation.id === activeRecommendationId) || recommendations[0];
      const activeIndex = recommendations.findIndex((recommendation) => recommendation.id === activeRecommendation.id);
      return <div className="space-y-4 rounded-lg border border-slate-200 bg-slate-50 p-4">
        <div>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="text-lg font-semibold text-slate-900">{previewOnly ? 'Placed (preview only)' : 'AI Schedule Recommendations'}</div>
            {previewOnly && <Button type="button" size="sm" variant="outline" onClick={clearPreview}>Clear preview</Button>}
          </div>
          <p className="mt-1 text-sm text-slate-600">{previewOnly ? 'These are the classes the generator could place. They are not saved and cannot be finalized until every class is placed. Classes that could not be placed are listed under "Needs attention" until you dismiss them.' : 'Based on the selected faculty, subjects, and scheduling constraints, here are possible schedule arrangements.'}</p>
          <div className="mt-2 flex flex-wrap gap-3 text-xs text-slate-600"><span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded-sm border border-slate-400 bg-slate-300" /> Saved schedules</span><span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded-sm border border-rose-500 bg-rose-400" /> Conflicts</span><span>Recommendation colors show proposed schedules.</span></div>
        </div>
        <div role="tablist" aria-label="AI schedule recommendations" className="grid grid-cols-3 gap-2 rounded-lg bg-white p-1">
          {recommendations.map((recommendation, index) => <button
            key={recommendation.id}
            type="button"
            role="tab"
            aria-selected={recommendation.id === activeRecommendation.id}
            aria-controls={`${recommendation.id}-panel`}
            onClick={() => setActiveRecommendationId(recommendation.id)}
            className={`rounded-md px-3 py-2 text-left text-sm transition-colors ${recommendation.id === activeRecommendation.id ? 'bg-slate-900 text-white shadow-sm' : 'text-slate-600 hover:bg-slate-100'}`}
          >
            <span className="block font-semibold">Recommendation {index + 1}</span>
            <span className={`mt-0.5 block text-xs ${recommendation.id === activeRecommendation.id ? 'text-slate-300' : 'text-slate-500'}`}>{recommendation.summary.scheduled}/{recommendation.summary.total} scheduled</span>
          </button>)}
        </div>
        <div id={`${activeRecommendation.id}-panel`} role="tabpanel" aria-label={`Recommendation ${activeIndex + 1}`} className="space-y-3 rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div><div className="text-base font-semibold text-slate-900">Recommendation {activeIndex + 1}</div><p className="text-sm text-slate-600">{activeRecommendation.summary.notes}</p></div>
            <div className="flex gap-3 text-xs text-slate-600"><span>{activeRecommendation.summary.scheduled}/{activeRecommendation.summary.total} subjects scheduled</span><span>{activeRecommendation.summary.conflicts} conflicts</span></div>
          </div>
          <div className="rounded-md bg-slate-50 px-3 py-2 text-xs text-slate-600"><span className="font-semibold text-slate-700">Faculty workload:</span> {activeRecommendation.summary.workload}</div>
          <ScheduleBoard rows={[...savedRows, ...activeRecommendation.generated.filter((row) => isPhysicalRoom(row.roomName)).map((row) => ({ ...row, localId: `${activeRecommendation.id}-${row.code}-${row.section}`, status: 'idle' as RowStatus, isSaved: false }))]} onUpdate={() => undefined} onDelete={() => undefined} color={recommendationColors[activeIndex % recommendationColors.length]} readOnly facultyAvailability={facultyAvailability} />
          {!previewOnly && <Button type="button" onClick={() => chooseRecommendation(activeRecommendation)}>Choose This Schedule</Button>}
        </div>
      </div>;
    })()}
    {selectedRecommendationId && <div className="flex flex-wrap gap-2"><Button type="button" variant="outline" onClick={returnToRecommendations}>Try Another Recommendation</Button><Button type="button" variant="outline" onClick={resetRows} disabled={rows.length === 0}><RotateCcw className="mr-2 h-4 w-4" />Reset Changes</Button></div>}
    {selectedRecommendationId && <div className="space-y-2"><div className="flex flex-wrap items-center justify-between gap-2"><div><div className="text-sm font-semibold uppercase tracking-wide text-slate-500">Edit Schedule: {selectedRecommendationId.replace('-', ' ')}</div><p className="text-xs text-slate-500">The selected recommendation is editable and is not finalized until you confirm the finalization action.</p><div className="mt-2 text-xs text-slate-600"><span className="mr-1 inline-block h-3 w-3 rounded-sm border border-slate-400 bg-slate-300 align-[-1px]" /> Saved schedules are shown in gray.</div></div></div>{validationMessages.length > 0 && <div className="space-y-1 rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-800"><div className="font-semibold">Schedule validation warnings</div>{validationMessages.map((message) => <div key={message}>{message}</div>)}</div>}{savedRows.length > 0 && <div className="text-xs text-slate-500">Showing {savedRows.length} existing schedule{savedRows.length === 1 ? '' : 's'} across all rooms.</div>}<ScheduleBoard rows={[...savedRows, ...rows]} onUpdate={updateRow} onDelete={deleteRow} color={recommendationColors[Math.max(0, recommendations.findIndex((item) => item.id === selectedRecommendationId)) % recommendationColors.length]} facultyAvailability={facultyAvailability} />{rows.length > 0 && <div className="flex flex-wrap items-center gap-3"><Button type="button" onClick={saveAll} disabled={saving || validationMessages.length > 0}>{saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />} Finalize Schedule</Button><div className="flex items-center gap-3 text-xs text-slate-500">{rows.map((row) => <RowStatusBadge key={row.localId} status={row.status} message={row.statusMessage} />)}</div></div>}</div>}
  </CardContent>}</ExpandableGeneratorCard><Dialog open={finalizationOpen} onOpenChange={setFinalizationOpen}><DialogContent><DialogHeader><DialogTitle>Review Final Schedule</DialogTitle><DialogDescription>Confirm that this schedule is ready to submit to the existing approval workflow.</DialogDescription></DialogHeader><div className="space-y-3 text-sm text-slate-700"><div className="grid grid-cols-2 gap-2"><div className="rounded-md bg-slate-50 p-3"><div className="text-xs text-slate-500">Classes</div><div className="font-semibold">{rows.length}</div></div><div className={`rounded-md p-3 ${validationMessages.length > 0 ? 'bg-rose-50 text-rose-800' : 'bg-emerald-50 text-emerald-800'}`}><div className="text-xs">Warnings</div><div className="font-semibold">{validationMessages.length}</div></div></div><div><span className="font-semibold">Faculty workload:</span> {selectedRecommendationId ? recommendations.find((item) => item.id === selectedRecommendationId)?.summary.workload : 'Not selected'}</div><p className="text-xs text-slate-500">Finalizing will save these classes and submit them to the current schedule approval workflow. You can no longer review other AI recommendations from this selection.</p></div><DialogFooter><DialogClose render={<Button type="button" variant="outline" />} >Cancel</DialogClose><Button type="button" onClick={finalizeSchedule} disabled={saving || validationMessages.length > 0}>{saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Confirm Finalization</Button></DialogFooter></DialogContent></Dialog></>;
}

function ScheduleOnlineBoard({ rows, onUpdate, onDelete, color, readOnly }: Readonly<{ rows: GeneratedRow[]; onUpdate: (localId: string, field: keyof GeneratedRow, value: string) => void; onDelete: (localId: string) => void; color: string; readOnly: boolean }>) {
  const conflictingRows = rows.filter((row) => rows.some((other) => row.localId !== other.localId && row.day === other.day && overlaps(boardMinutes(row.startTime), boardMinutes(row.endTime), boardMinutes(other.startTime), boardMinutes(other.endTime)) && (row.facultyId === other.facultyId || (row.section && row.section === other.section))));
  return <div className="overflow-x-auto rounded-lg border border-sky-300 bg-white shadow-sm">
    <div className="border-b border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900">Online classes may share a cell, but the same faculty member or section cannot overlap.</div>
    <table className="w-full min-w-260 table-fixed border-collapse text-xs">
      <thead><tr className="bg-sky-100 text-slate-800"><th className="w-40 whitespace-nowrap border border-slate-300 px-2 py-3 text-center font-bold uppercase">Time</th>{DAYS.slice(0, 6).map((day) => <th key={day} className="border border-slate-300 px-2 py-3 text-center font-bold uppercase">{day}</th>)}</tr></thead>
      <tbody>{BOARD_SLOTS.map((slot) => <tr key={slot} className="min-h-10">
        <th className="w-40 whitespace-nowrap border border-slate-300 bg-slate-50 px-2 text-center font-semibold text-slate-600">{formatBoardSlot(slot)}</th>
        {DAYS.slice(0, 6).map((day) => {
          const cellRows = rows.filter((row) => row.day === day && boardMinutes(row.startTime) === slot);
          const active = rows.some((row) => row.day === day && boardMinutes(row.startTime) < slot && boardMinutes(row.endTime) > slot);
          if (active && cellRows.length === 0) return null;
          if (cellRows.length === 0) return <td key={`${day}-${slot}`} className="border border-slate-300 bg-white" />;
          const span = Math.max(...cellRows.map((row) => Math.max(1, Math.ceil((boardMinutes(row.endTime) - boardMinutes(row.startTime)) / 30))));
          return <td key={`${day}-${slot}`} rowSpan={span} style={{ height: `${span * 40}px` }} className="border border-slate-300 p-1 align-top">
            <div className="space-y-1">
              {cellRows.map((row) => {
                const hasConflict = conflictingRows.some((candidate) => candidate.localId === row.localId);
                return <div key={row.localId} style={{ minHeight: `${span * 40 - 8}px`, backgroundColor: hasConflict ? '#fecaca' : row.isSaved ? '#cbd5e1' : color }} className={`rounded border p-2 text-left ${hasConflict ? 'border-rose-700 bg-rose-200 ring-1 ring-rose-400' : 'border-sky-700/40'}`}>
                  <div className="flex items-start justify-between gap-1"><div className="min-w-0 font-semibold leading-tight"><div className="text-[10px] font-medium uppercase tracking-wide">{row.facultyName}</div>{row.name}<div className="font-normal">{row.code}{row.section ? ` · ${row.section}` : ''}</div></div>{!row.isSaved && !readOnly && <button type="button" onClick={() => onDelete(row.localId)} className="shrink-0 p-1 text-slate-700 hover:text-rose-700" title="Delete generated row"><Trash2 className="h-3.5 w-3.5" /></button>}</div>
                  <div className="mt-1 grid grid-cols-2 gap-1"><Select value={row.day} onValueChange={(value) => onUpdate(row.localId, 'day', value || 'Monday')} disabled={row.isSaved || readOnly}><SelectTrigger className="h-7 rounded border-slate-700 bg-white/70 px-1.5 text-[11px]"><SelectValue /></SelectTrigger><SelectContent>{DAYS.map((option) => <SelectItem key={option} value={option}>{option}</SelectItem>)}</SelectContent></Select><Input className="h-7 rounded border-slate-700 bg-white/70 px-1 text-[11px]" type="time" step="1800" value={row.startTime} onChange={(event) => onUpdate(row.localId, 'startTime', event.target.value)} disabled={row.isSaved || readOnly} /></div>
                  <div className="mt-1 grid grid-cols-2 gap-1"><Input className="h-7 rounded border-slate-700 bg-white/70 px-1 text-[11px]" type="time" step="1800" value={row.endTime} onChange={(event) => onUpdate(row.localId, 'endTime', event.target.value)} disabled={row.isSaved || readOnly} /><Input className="h-7 rounded border-slate-700 bg-white/70 px-1.5 text-[11px]" value={row.section} onChange={(event) => onUpdate(row.localId, 'section', event.target.value)} placeholder="Section" disabled={row.isSaved || readOnly} /></div>
                </div>;
              })}
            </div>
          </td>;
        })}
      </tr>)}</tbody>
    </table>
  </div>;
}

function ScheduleBoard({ rows, onUpdate, onDelete, color, readOnly = false, facultyAvailability }: Readonly<{ rows: GeneratedRow[]; onUpdate: (localId: string, field: keyof GeneratedRow, value: string) => void; onDelete: (localId: string) => void; color: string; readOnly?: boolean; facultyAvailability: Record<string, Array<{ day: string; startTime: string; endTime: string }>> }>) {
  const physicalRows = rows.filter((row) => isPhysicalRoom(row.roomName));
  const onlineRows = rows.filter((row) => !isPhysicalRoom(row.roomName));
  const [collapsedRooms, setCollapsedRooms] = useState<Set<string>>(new Set());
  const [onlineCollapsed, setOnlineCollapsed] = useState(false);
  const programColors = buildProgramColorMap(physicalRows.filter((row) => row.isOtherProgram).map((row) => row.facultyName));
  const roomGroups = [...new Set(physicalRows.map((row) => `${row.roomId}::${row.roomName}`))].map((group) => {
    const separator = group.indexOf('::');
    const roomId = group.slice(0, separator);
    const roomName = group.slice(separator + 2);
    return { roomId, roomName, rows: physicalRows.filter((row) => `${row.roomId}::${row.roomName}` === group) };
  });

  const toggleRoom = (roomKey: string) => setCollapsedRooms((current) => {
    const next = new Set(current);
    if (next.has(roomKey)) next.delete(roomKey);
    else next.add(roomKey);
    return next;
  });

  return <div className="space-y-4">{(physicalRows.length > 0) && <ScheduleColorLegend color={color} hasSaved={physicalRows.some((row) => row.isSaved && !row.isOtherProgram)} programColors={programColors} />}{onlineRows.length > 0 && <div className="rounded-lg border border-sky-200 bg-sky-50 p-2"><button type="button" onClick={() => setOnlineCollapsed((current) => !current)} className="flex w-full items-center justify-between rounded-md px-2 py-2 text-left text-sm font-semibold text-sky-900 hover:bg-white/70" aria-expanded={!onlineCollapsed}><span>Online Matrix <span className="ml-1 text-xs font-normal text-sky-700">({onlineRows.length} schedule{onlineRows.length === 1 ? '' : 's'})</span></span>{onlineCollapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}</button>{!onlineCollapsed && <div className="mt-1"><ScheduleOnlineBoard rows={onlineRows} onUpdate={onUpdate} onDelete={onDelete} color={color} readOnly={readOnly} /></div>}</div>}{roomGroups.map((group) => {
    const roomKey = group.roomId || group.roomName;
    const collapsed = collapsedRooms.has(roomKey);
    return <div key={roomKey} className="rounded-lg border border-slate-200 bg-slate-50 p-2">
      <button type="button" onClick={() => toggleRoom(roomKey)} className="flex w-full items-center justify-between rounded-md px-2 py-2 text-left text-sm font-semibold text-slate-700 hover:bg-white" aria-expanded={!collapsed}>
        <span>{group.roomName} <span className="ml-1 text-xs font-normal text-slate-500">({group.rows.length} schedule{group.rows.length === 1 ? '' : 's'})</span></span>
        {collapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
      </button>
          {!collapsed && <div className="mt-2"><ScheduleRoomBoard rows={group.rows} allRows={physicalRows} onUpdate={onUpdate} onDelete={onDelete} color={color} savedColor="#cbd5e1" readOnly={readOnly} facultyAvailability={facultyAvailability} programColors={programColors} /></div>}
    </div>;
  })}</div>;
}

function ScheduleColorLegend({ color, hasSaved, programColors }: Readonly<{ color: string; hasSaved: boolean; programColors: Map<string, ProgramColor> }>) {
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs text-slate-600" aria-label="Schedule color legend">
    <span className="font-semibold uppercase tracking-wide text-slate-500">Legend</span>
    <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm border border-slate-700/40" style={{ backgroundColor: color }} /> This schedule</span>
    {hasSaved && <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm border border-slate-400 bg-slate-300" /> Your program (saved)</span>}
    {[...programColors.entries()].map(([name, programColor]) => <span key={name} className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm border border-dashed" style={{ backgroundColor: programColor.background, borderColor: programColor.border }} /> {name}</span>)}
    {programColors.size > 0 && <span className="text-slate-400">Striped = booked by another program</span>}
  </div>;
}

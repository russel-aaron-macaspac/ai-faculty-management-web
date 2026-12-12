'use client';

import { useEffect, useMemo, useState } from 'react';
import { RouteGuard } from '@/components/RouteGuard';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Download, Loader2 } from 'lucide-react';
import { scheduleService } from '@/services/scheduleService';
import { Schedule } from '@/types/schedule';
import { formatTimeToTwelveHour } from '@/lib/timeUtils';
import { getScheduleStatusClasses, getScheduleStatusLabel } from '@/lib/scheduleStatus';
import { exportScheduleMatrix } from '@/lib/scheduleExport';
import { getProgramForDepartment } from '@/lib/programCodes';
import { AllProgramsRoomSchedule } from '@/components/AllProgramsRoomSchedule';
import { useAcademicTerm } from '@/hooks/useAcademicTerm';
import { TermBadge, TermSelector } from '@/components/TermSelector';
import { semesterLabel } from '@/lib/academicTermRules';

const DAY_ABBREVIATIONS: Record<string, string> = {
  Monday: 'M',
  Tuesday: 'T',
  Wednesday: 'W',
  Thursday: 'Th',
  Friday: 'F',
  Saturday: 'S',
  Sunday: 'Su',
};
const ROOM_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ROOM_BOARD_START = 7 * 60;
const ROOM_BOARD_END = 21 * 60;
const ROOM_BOARD_SLOTS = Array.from({ length: (ROOM_BOARD_END - ROOM_BOARD_START) / 30 }, (_, index) => ROOM_BOARD_START + index * 30);

type LocalUser = { id: string; role: string; department?: string | null };

type MatrixRow = {
  subjectId: string;
  code: string;
  name: string;
  units: number | string;
  meetings: Schedule[];
};

const getRoomDisplayName = (roomName?: string | null) => {
  if (/\b(tbd|tba)\b/i.test(roomName || '')) return 'TBA';
  return /\b(online|virtual|remote)\b/i.test(roomName || '') ? 'Online' : roomName || 'TBA';
};

const formatMeetingTime = (meeting: Schedule) =>
  `${formatTimeToTwelveHour(meeting.startTime)} - ${formatTimeToTwelveHour(meeting.endTime)}`;

const boardMinutes = (value: string) => {
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
};

const formatBoardTime = (minutes: number) => {
  const hours = Math.floor(minutes / 60);
  const start = `${hours % 12 || 12}:${String(minutes % 60).padStart(2, '0')} ${hours >= 12 ? 'PM' : 'AM'}`;
  const endMinutes = minutes + 30;
  const endHours = Math.floor(endMinutes / 60);
  const end = `${endHours % 12 || 12}:${String(endMinutes % 60).padStart(2, '0')} ${endHours >= 12 ? 'PM' : 'AM'}`;
  return `${start} - ${end}`;
};

function RoomScheduleBoard({ schedules }: Readonly<{ schedules: Schedule[] }>) {
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-300 bg-white shadow-sm">
      <table className="w-full min-w-[960px] table-fixed border-collapse text-xs">
        <thead>
          <tr className="bg-slate-100 text-slate-800">
            <th className="w-40 min-w-[10rem] whitespace-nowrap border border-slate-300 px-2 py-3 text-center font-bold uppercase">Time</th>
            {ROOM_DAYS.map((day) => <th key={day} className="border border-slate-300 px-2 py-3 text-center font-bold uppercase">{day}</th>)}
          </tr>
        </thead>
        <tbody>
          {ROOM_BOARD_SLOTS.map((slot) => (
            <tr key={slot} className="h-10">
              <th className="whitespace-nowrap border border-slate-300 bg-slate-50 px-2 text-center font-semibold text-slate-600">{formatBoardTime(slot)}</th>
              {ROOM_DAYS.map((day) => {
                const schedule = schedules.find((candidate) => candidate.day === day && boardMinutes(candidate.startTime) === slot);
                const active = schedules.some((candidate) => candidate.day === day && boardMinutes(candidate.startTime) < slot && boardMinutes(candidate.endTime) > slot);
                if (active && !schedule) return null;
                if (!schedule) return <td key={`${day}-${slot}`} className="border border-slate-300 bg-white" />;

                const span = Math.max(1, Math.ceil((boardMinutes(schedule.endTime) - boardMinutes(schedule.startTime)) / 30));
                return (
                  <td key={`${day}-${slot}`} rowSpan={span} style={{ height: `${span * 40}px` }} className="border border-slate-300 px-2 py-0 align-top text-slate-900">
                    <div style={{ minHeight: `${span * 40}px` }} className={`flex h-full flex-col gap-1 rounded-lg border p-2.5 text-left shadow-sm ${getScheduleStatusClasses(schedule.status)}`}>
                      <div className="font-semibold leading-tight">{schedule.subject.code}</div>
                      <div className="leading-tight">{schedule.subject.name}</div>
                      <div className="font-medium">{schedule.section || 'No section'}</div>
                      <div className="text-[10px] text-slate-600">{schedule.facultyName || 'Unassigned faculty'}</div>
                      <div className="text-[10px] font-semibold uppercase tracking-wide">{getScheduleStatusLabel(schedule.status)}</div>
                    </div>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function SectionMatrixContent() {
  const academicTerm = useAcademicTerm();
  const termId = academicTerm.selectedTermId;
  const selectedTerm = academicTerm.selectedTerm;
  const schoolYear = selectedTerm?.academicYear ?? '';
  const semester = selectedTerm ? semesterLabel(selectedTerm.semester) : '';
  const termSubtitle = selectedTerm ? `Class Schedule | ${selectedTerm.label}` : undefined;
  const [user, setUser] = useState<LocalUser | null>(null);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [selectedSection, setSelectedSection] = useState('');
  const [course, setCourse] = useState('');
  const [yearLevel, setYearLevel] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [roomView, setRoomView] = useState<'program' | 'all'>('program');

  useEffect(() => {
    if (academicTerm.loading) return;
    const rawUser = localStorage.getItem('user');
    const parsedUser = rawUser ? (JSON.parse(rawUser) as LocalUser) : null;
    setUser(parsedUser);
    let cancelled = false;

    const loadSchedules = async () => {
      setLoading(true);
      setError('');
      try {
        const actor = parsedUser ? { id: String(parsedUser.id), role: parsedUser.role } : undefined;
        const rows = await scheduleService.getSchedules(undefined, actor, termId);
        if (!cancelled) setSchedules(rows);
      } catch (loadError) {
        if (!cancelled) {
          setSchedules([]);
          setError(loadError instanceof Error ? loadError.message : 'Could not load saved subjects.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void loadSchedules();
    return () => { cancelled = true; };
  }, [termId, academicTerm.loading]);

  const sections = useMemo(
    () => Array.from(new Set(schedules.map((schedule) => schedule.section?.trim()).filter(Boolean))).sort((left, right) => String(left).localeCompare(String(right))),
    [schedules]
  );

  useEffect(() => {
    // A different semester can have different sections: fall back to the first one.
    if (sections.length > 0 && !sections.includes(selectedSection)) {
      setSelectedSection(String(sections[0]));
    }
  }, [sections, selectedSection]);

  const program = getProgramForDepartment(user?.department);

  useEffect(() => {
    // Year level: prefer a trailing "<year><block>" like "1A" / "2-B"; otherwise the first digit 1-4.
    const trailing = /([1-4])\s*-?\s*[A-Z]?\s*$/i.exec(selectedSection);
    const yearIndex = trailing ? trailing.index : selectedSection.search(/[1-4]/);
    const sectionYear = trailing?.[1] ?? (yearIndex >= 0 ? selectedSection[yearIndex] : undefined);
    const yearSuffixes: Record<string, string> = { '1': 'st', '2': 'nd', '3': 'rd', '4': 'th' };
    setYearLevel(sectionYear ? `${sectionYear}${yearSuffixes[sectionYear]} Year` : '');

    // Course: the signed-in user's program; fall back to the section's name prefix (e.g. registrar).
    const sectionPrefix = (yearIndex >= 0 ? selectedSection.slice(0, yearIndex) : selectedSection)
      .replace(/^[\s\-_.]+|[\s\-_.]+$/g, '')
      .toUpperCase();
    setCourse(program?.code ?? sectionPrefix);
  }, [selectedSection, program]);

  const sectionSchedules = useMemo(
    () => schedules.filter((schedule) => schedule.section?.trim() === selectedSection),
    [schedules, selectedSection]
  );

  const matrixRows = useMemo<MatrixRow[]>(() => {
    const grouped = new Map<string, MatrixRow>();

    sectionSchedules.forEach((schedule) => {
      const key = schedule.subjectId || schedule.subject.code || '';
      const existing = grouped.get(key);
      if (existing) {
        existing.meetings.push(schedule);
        return;
      }

      grouped.set(key, {
        subjectId: key,
        code: schedule.subject.code || '',
        name: schedule.subject.name || '',
        units: schedule.units ?? '-',
        meetings: [schedule],
      });
    });

    return Array.from(grouped.values()).sort((left, right) => left.code.localeCompare(right.code));
  }, [sectionSchedules]);

  const roomSchedules = useMemo(
    () => schedules.filter((schedule) => schedule.status !== 'rejected' && !/\b(tba|tbd|online|virtual|remote)\b/i.test(schedule.room?.name || '')),
    [schedules]
  );

  const emptySectionMessage = sections.length === 0
    ? 'No saved subjects are assigned to a section yet.'
    : !selectedSection
      ? 'Choose a section to generate its matrix.'
      : 'No subjects found for this section.';
  const emptyRoomMessage = 'No saved physical-room schedules are available.';
  const compiledLabel = user
    ? `${matrixRows.length} subject${matrixRows.length === 1 ? '' : 's'} compiled`
    : 'Sign in to view saved subjects.';

  return (
    <div className="space-y-6 print:space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-4 print:hidden">
        <div className="space-y-2">
          <p className="text-xs font-semibold uppercase tracking-[0.24em] text-[#D4A017]">Scheduling</p>
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="text-3xl font-semibold tracking-tight text-slate-900">
              Section Schedule
            </h1>
            <TermBadge term={selectedTerm} loading={academicTerm.loading} />
          </div>
          <p className="text-slate-500">
            Compiled subjects and class meetings from saved schedules.
          </p>
          <TermSelector academicTerm={academicTerm} />
        </div>
        <Button type="button" variant="outline" onClick={() => exportScheduleMatrix(sectionSchedules, { filename: `section-${selectedSection || 'schedule'}-matrix.xls`, section: selectedSection || 'All Sections', subtitle: termSubtitle, ...(program ? { title: program.title } : {}) })} disabled={matrixRows.length === 0}>
          Export Matrix
        </Button>
      </div>

      {(user?.role === 'program_chair' || user?.role === 'registrar') && (
      <Card className="section-matrix-card print:border-0 print:shadow-none">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3 print:hidden">
          <CardTitle>Saved subjects by section</CardTitle>
          <div className="grid w-full gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <label className="text-sm font-medium text-slate-700">
              <span className="block">School Year</span>
              <input className="mt-1 h-9 w-full rounded-md border border-slate-200 bg-slate-50 px-3 text-sm font-normal text-slate-700" value={schoolYear} readOnly aria-label="School Year" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              <span className="block">Course</span>
              <input className="mt-1 h-9 w-full rounded-md border border-slate-200 bg-slate-50 px-3 text-sm font-normal text-slate-700" value={course} readOnly aria-label="Course" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              <span className="block">Year Level</span>
              <input className="mt-1 h-9 w-full rounded-md border border-slate-200 bg-slate-50 px-3 text-sm font-normal text-slate-700" value={yearLevel} readOnly aria-label="Year Level" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              <span className="block">Semester</span>
              <input className="mt-1 h-9 w-full rounded-md border border-slate-200 bg-slate-50 px-3 text-sm font-normal text-slate-700" value={semester} readOnly aria-label="Semester" />
            </label>
            <label className="text-sm font-medium text-slate-700">
              <span className="block">Section</span>
              <Select value={selectedSection} onValueChange={(value) => setSelectedSection(value || '')}>
                <SelectTrigger className="mt-1 w-full" aria-label="Choose section">
                  <SelectValue placeholder="Choose section" />
                </SelectTrigger>
                <SelectContent>
                  {sections.map((section) => (
                    <SelectItem key={section} value={section as string}>
                      {section}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          </div>
        </CardHeader>
        <CardContent className="print:p-0">
          <div className="mb-4 hidden print:block">
            <h1 className="text-xl font-semibold text-slate-900">Section Matrix</h1>
            <div className="mt-2 grid grid-cols-5 gap-3 text-sm text-slate-700">
              <span><strong>School Year:</strong> {schoolYear}</span>
              <span><strong>Course:</strong> {course || '-'}</span>
              <span><strong>Year Level:</strong> {yearLevel || '-'}</span>
              <span><strong>Semester:</strong> {semester}</span>
              <span><strong>Section:</strong> {selectedSection || '-'}</span>
            </div>
          </div>
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-slate-500">
              <Loader2 className="h-5 w-5 animate-spin" /> Loading saved subjects...
            </div>
          ) : error ? (
            <p className="py-8 text-center text-sm text-rose-600">{error}</p>
          ) : matrixRows.length === 0 ? (
            <p className="py-8 text-center text-slate-500">{emptySectionMessage}</p>
          ) : (
            <div className="overflow-x-auto print:overflow-visible">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Course Code</TableHead>
                    <TableHead>Course</TableHead>
                    <TableHead>Units</TableHead>
                    <TableHead>Day</TableHead>
                    <TableHead>Time</TableHead>
                    <TableHead>Room</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {matrixRows.map((row) => (
                    <TableRow key={row.subjectId}>
                      <TableCell className="font-medium text-slate-900">{row.code}</TableCell>
                      <TableCell className="min-w-[180px]">{row.name}</TableCell>
                      <TableCell>{row.units}</TableCell>
                      <TableCell>{row.meetings.map((meeting) => DAY_ABBREVIATIONS[meeting.day] || meeting.day).join(' , ')}</TableCell>
                      <TableCell className="whitespace-nowrap">{row.meetings.map(formatMeetingTime).join(' , ')}</TableCell>
                      <TableCell>{row.meetings.map((meeting) => getRoomDisplayName(meeting.room?.name)).join(' , ')}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </CardContent>
      </Card>
      )}
      {user?.role !== 'registrar' && <Card className="room-matrix-card print:hidden">
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle>{user?.role === 'registrar' ? 'Room Schedule Matrices' : 'Saved room matrix'}</CardTitle>
          {user?.role === 'program_chair' && (
            <div role="tablist" aria-label="Room matrix view" className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-1 text-xs">
              {([['program', 'My program'], ['all', 'All programs (by room)']] as const).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  role="tab"
                  aria-selected={roomView === value}
                  onClick={() => setRoomView(value)}
                  className={`rounded-md px-3 py-1.5 font-medium transition-colors ${roomView === value ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'}`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </CardHeader>
        <CardContent className="print:p-0">
          {roomView === 'all' && user?.role === 'program_chair' ? (
            <AllProgramsRoomSchedule refreshKey={schedules} termId={termId} />
          ) : loading ? (
            <div className="flex items-center justify-center gap-2 py-12 text-slate-500">
              <Loader2 className="h-5 w-5 animate-spin" /> Loading saved room schedules...
            </div>
          ) : error ? (
            <p className="py-8 text-center text-sm text-rose-600">{error}</p>
          ) : roomSchedules.length === 0 ? (
            <p className="py-8 text-center text-slate-500">{emptyRoomMessage}</p>
          ) : (
            <div className="space-y-4">
              {[...new Set(roomSchedules.map((schedule) => schedule.room?.id || schedule.room?.name || 'room'))].map((roomKey) => {
                const roomRows = roomSchedules.filter((schedule) => (schedule.room?.id || schedule.room?.name || 'room') === roomKey);
                const roomName = getRoomDisplayName(roomRows[0]?.room?.name);
                return (
                  <div key={roomKey} className="rounded-lg border border-slate-200 bg-slate-50 p-2">
                    <div className="flex items-center justify-between gap-2 px-2 py-2">
                      <div className="text-sm font-semibold text-slate-700">{roomName} <span className="ml-1 text-xs font-normal text-slate-500">({roomRows.length} schedule{roomRows.length === 1 ? '' : 's'})</span></div>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => exportScheduleMatrix(roomRows, {
                          filename: `${roomName.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'room'}-schedule-matrix.xls`,
                          title: `${roomName} Schedule Matrix`,
                          subtitle: termSubtitle,
                        })}
                      >
                        <Download className="mr-1 h-3.5 w-3.5" /> Export
                      </Button>
                    </div>
                    <div className="mt-2"><RoomScheduleBoard schedules={roomRows} /></div>
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>}
      <p className="text-xs text-slate-500 print:hidden">{compiledLabel}</p>
    </div>
  );
}

export default function SectionMatrixPage() {
  return (
    <RouteGuard requiredRoles={['program_chair', 'registrar']} fallbackPath="/login">
      <SectionMatrixContent />
    </RouteGuard>
  );
}

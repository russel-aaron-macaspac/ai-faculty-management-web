'use client';

import { useEffect, useMemo, useState } from 'react';
import { RouteGuard } from '@/components/RouteGuard';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { CalendarDays, Download, Loader2 } from 'lucide-react';
import { scheduleService } from '@/services/scheduleService';
import { Schedule } from '@/types/schedule';
import { formatTimeToTwelveHour, parseTimeToMinutes } from '@/lib/timeUtils';

const getRoomDisplayName = (roomName?: string | null) => {
  if (/\b(tbd|tba)\b/i.test(roomName || '')) return 'TBA';
  return /\b(online|virtual|remote)\b/i.test(roomName || '') ? 'Online' : roomName || '-';
};
import { isFacultyLikeRole } from '@/lib/roleConfig';
import { toast } from '@/lib/toast';
import { getScheduleStatusClasses, getScheduleStatusLabel } from '@/lib/scheduleStatus';
import { exportScheduleMatrix } from '@/lib/scheduleExport';
import { useAcademicTerm } from '@/hooks/useAcademicTerm';
import { TermBadge, TermSelector } from '@/components/TermSelector';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

type LocalUser = {
  id: string;
  role: string;
  full_name?: string;
  name?: string;
};
type DeliveryMode = 'on-campus' | 'online';
type AvailabilityRow = { day: string; startTime: string; endTime: string; deliveryMode: DeliveryMode };

const FACULTY_BOARD_START = 7 * 60;
const FACULTY_BOARD_END = 21 * 60;
const FACULTY_BOARD_SLOTS = Array.from(
  { length: (FACULTY_BOARD_END - FACULTY_BOARD_START) / 30 },
  (_, index) => FACULTY_BOARD_START + index * 30
);

const formatStatus = (status: Schedule['status']) =>
  status
    .split('_')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ');

const formatBoardTime = (minutes: number) => {
  const hours = Math.floor(minutes / 60);
  const start = `${hours % 12 || 12}:${String(minutes % 60).padStart(2, '0')} ${hours >= 12 ? 'PM' : 'AM'}`;
  const endMinutes = minutes + 30;
  const endHours = Math.floor(endMinutes / 60);
  const end = `${endHours % 12 || 12}:${String(endMinutes % 60).padStart(2, '0')} ${endHours >= 12 ? 'PM' : 'AM'}`;
  return `${start} - ${end}`;
};

export default function SchedulesPage() {
  return (
    <RouteGuard requiredRoles={['faculty', 'program_chair', 'dean']} fallbackPath="/login">
      <SchedulesContent />
    </RouteGuard>
  );
}

function SchedulesContent() {
  const academicTerm = useAcademicTerm();
  const termId = academicTerm.selectedTermId;
  const [user, setUser] = useState<LocalUser | null>(null);
  const [userLoaded, setUserLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [availabilityRows, setAvailabilityRows] = useState<AvailabilityRow[]>([]);
  const [generatedAvailabilityRows, setGeneratedAvailabilityRows] = useState<AvailabilityRow[]>([]);
  const [availabilityError, setAvailabilityError] = useState('');
  const [matrixInput, setMatrixInput] = useState({
    selectedDays: DAYS,
    startTime: '08:00',
    endTime: '17:00',
  });

  useEffect(() => {
    const raw = localStorage.getItem('user');
    const parsed = raw ? (JSON.parse(raw) as LocalUser) : null;
    setUser(parsed);
    setUserLoaded(true);

    // Availability windows are the same in every semester, so they load once.
    const loadAvailability = async () => {
      try {
        if (parsed?.id && (isFacultyLikeRole(parsed.role) || parsed.role === 'dean')) {
          const entries = await scheduleService.getFacultyAvailability(String(parsed.id));
          const mappedEntries = entries.map((entry) => ({ day: entry.day, startTime: entry.startTime, endTime: entry.endTime, deliveryMode: entry.deliveryMode || 'on-campus' }));
          setAvailabilityRows(mappedEntries);
          setGeneratedAvailabilityRows(mappedEntries);
        } else {
          setAvailabilityRows([]);
          setGeneratedAvailabilityRows([]);
        }
      } catch (error) {
        setAvailabilityError(error instanceof Error ? error.message : 'Could not load availability.');
      }
    };

    void loadAvailability();
  }, []);

  // Classes belong to a semester: reload whenever the selected one changes.
  useEffect(() => {
    if (!userLoaded || academicTerm.loading) return;
    let cancelled = false;
    const loadSchedules = async () => {
      setLoading(true);
      try {
        const actor = user ? { id: String(user.id), role: user.role } : undefined;
        const scheduleData = await scheduleService.getSchedules(user?.id, actor, termId);
        if (!cancelled) setSchedules(scheduleData);
      } catch (error) {
        if (!cancelled) {
          setSchedules([]);
          toast({ title: 'Could not load schedule', description: error instanceof Error ? error.message : 'Please try again.', type: 'error' });
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void loadSchedules();
    return () => { cancelled = true; };
  }, [user, userLoaded, termId, academicTerm.loading]);

  const visibleSchedules = useMemo(() => {
    if (!user || (!isFacultyLikeRole(user.role) && user.role !== 'dean')) {
      return schedules;
    }

    const currentName = (user.full_name || user.name || '').toLowerCase();
    return schedules
      .filter((row) => String(row.facultyId) === String(user.id) || (row.facultyName || '').toLowerCase() === currentName)
      .sort((first, second) => {
        const firstDayIndex = DAYS.indexOf(first.day);
        const secondDayIndex = DAYS.indexOf(second.day);
        const dayOrder = (firstDayIndex === -1 ? DAYS.length : firstDayIndex) - (secondDayIndex === -1 ? DAYS.length : secondDayIndex);

        return dayOrder || first.startTime.localeCompare(second.startTime);
      });
  }, [schedules, user]);

  let scheduleContent: React.ReactNode;
  if (loading) {
    scheduleContent = (
      <div className="flex items-center justify-center gap-2 py-8 text-slate-500">
        <Loader2 className="h-5 w-5 animate-spin" /> Loading schedule...
      </div>
    );
  } else if (visibleSchedules.length === 0) {
    scheduleContent = <div className="py-8 text-center text-slate-500">No schedules found.</div>;
  } else {
    scheduleContent = (
      <div className="overflow-x-auto rounded-lg border border-slate-300 bg-white shadow-sm">
        <table className="w-full min-w-[960px] table-fixed border-collapse text-xs">
          <thead>
            <tr className="bg-slate-100 text-slate-800">
              <th className="w-40 min-w-[10rem] whitespace-nowrap border border-slate-300 px-2 py-3 text-center font-bold uppercase">Time</th>
              {DAYS.map((day) => (
                <th key={day} className="border border-slate-300 px-2 py-3 text-center font-bold uppercase">
                  {day}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {FACULTY_BOARD_SLOTS.map((slot) => (
              <tr key={slot} className="h-10">
                <th className="whitespace-nowrap border border-slate-300 bg-slate-50 px-2 text-center font-semibold text-slate-600">
                  {formatBoardTime(slot)}
                </th>
                {DAYS.map((day) => {
                  const schedule = visibleSchedules.find(
                    (candidate) => candidate.day === day && parseTimeToMinutes(candidate.startTime) === slot
                  );
                  const active = visibleSchedules.some(
                    (candidate) =>
                      candidate.day === day &&
                      (parseTimeToMinutes(candidate.startTime) ?? 0) < slot &&
                      (parseTimeToMinutes(candidate.endTime) ?? 0) > slot
                  );

                  if (active && !schedule) return null;
                  if (!schedule) {
                    return <td key={`${day}-${slot}`} className="border border-slate-300 bg-white" />;
                  }

                  const start = parseTimeToMinutes(schedule.startTime) ?? slot;
                  const end = parseTimeToMinutes(schedule.endTime) ?? start + 30;
                  const span = Math.max(1, Math.ceil((end - start) / 30));

                  return (
                    <td
                      key={`${day}-${slot}`}
                      rowSpan={span}
                      style={{ height: `${span * 40}px` }}
                      className="border border-slate-300 px-2 py-0 align-top text-slate-900"
                    >
                      <div
                        style={{ minHeight: `${span * 40}px` }}
                        className={`flex h-full flex-col gap-1 rounded-lg border p-2.5 text-left shadow-sm ${getScheduleStatusClasses(schedule.status)}`}
                      >
                        <div className="break-words font-semibold leading-tight">{schedule.subject?.code || 'Assigned class'}</div>
                        <div className="break-words leading-tight">{schedule.subject?.name || 'Subject details unavailable'}</div>
                        <div className="break-words font-medium">{schedule.section || 'No section'}</div>
                        <div className="break-words text-[11px] text-slate-700">
                          {getRoomDisplayName(schedule.room?.name)} · {formatTimeToTwelveHour(schedule.startTime)} - {formatTimeToTwelveHour(schedule.endTime)}
                        </div>
                        <div className="text-[10px] font-semibold uppercase tracking-wide">{getScheduleStatusLabel(schedule.status)}</div>
                        <div className="break-words text-[10px] font-medium text-slate-600">{formatStatus(schedule.status)}</div>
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

  const toggleMatrixDay = (day: string) => {
    setMatrixInput((current) => {
      const selectedDays = current.selectedDays.includes(day)
        ? current.selectedDays.filter((selectedDay) => selectedDay !== day)
        : [...current.selectedDays, day];

      return { ...current, selectedDays };
    });
  };

  const generateAvailabilityMatrix = () => {
    if (!matrixInput.startTime || !matrixInput.endTime) {
      setAvailabilityError('Choose a start and end time.');
      return;
    }

    if (matrixInput.startTime >= matrixInput.endTime) {
      setAvailabilityError('End time must be after start time.');
      return;
    }

    if (matrixInput.selectedDays.length === 0) {
      setAvailabilityError('Select at least one day.');
      return;
    }

    const rows = matrixInput.selectedDays.map((day) => ({
      day,
      startTime: matrixInput.startTime,
      endTime: matrixInput.endTime,
      deliveryMode: 'on-campus' as DeliveryMode,
    }));

    setGeneratedAvailabilityRows(rows);
    setAvailabilityRows(rows);
    setAvailabilityError('');
  };

  const updateGeneratedRow = (index: number, next: Partial<AvailabilityRow>) => {
    setGeneratedAvailabilityRows((rows) => rows.map((row, rowIndex) => (rowIndex === index ? { ...row, ...next } : row)));
    setAvailabilityRows((rows) => rows.map((row, rowIndex) => (rowIndex === index ? { ...row, ...next } : row)));
  };

  const removeGeneratedRow = (index: number) => {
    const nextRows = generatedAvailabilityRows.filter((_, rowIndex) => rowIndex !== index);
    setGeneratedAvailabilityRows(nextRows);
    setAvailabilityRows(nextRows);
  };

  const handleSaveAvailability = async () => {
    if (!user?.id) {
      setAvailabilityError('Please sign in again.');
      return;
    }

    const rowsToSave = generatedAvailabilityRows.length > 0 ? generatedAvailabilityRows : availabilityRows;
    const invalidRow = rowsToSave.find((row) => !row.day || !row.startTime || !row.endTime || row.startTime >= row.endTime);
    if (invalidRow) {
      setAvailabilityError('Complete each availability row.');
      return;
    }

    setSaving(true);
    setAvailabilityError('');
    try {
      await scheduleService.saveFacultyAvailability(String(user.id), rowsToSave, { name: user.name ?? user.full_name, role: user.role });
      setAvailabilityRows(rowsToSave);
      toast({ title: 'Availability Saved', description: 'Availability saved.', type: 'success' });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not save availability.';
      setAvailabilityError(message);
      toast({ title: 'Save Failed', description: message, type: 'error' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-[0.24em] text-[#D4A017]">Schedule management</p>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-3xl font-semibold tracking-tight text-slate-900">My Schedule</h1>
          <TermBadge term={academicTerm.selectedTerm} loading={academicTerm.loading} />
        </div>
        <p className="text-slate-500">Review your assigned classes and manage availability windows.</p>
        <TermSelector academicTerm={academicTerm} />
      </div>

      <Card>
        <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-3">
          <CardTitle className="flex items-center gap-2">
            <CalendarDays className="h-5 w-5 text-[#D4A017]" />
            {isFacultyLikeRole(user?.role) ? 'Faculty Timetable' : 'Schedule Overview'}
          </CardTitle>
          <Button type="button" variant="outline" onClick={() => exportScheduleMatrix(visibleSchedules, { filename: 'faculty-schedule-matrix.xls', title: 'Faculty Class Schedule', subtitle: academicTerm.selectedTerm ? `Class Schedule | ${academicTerm.selectedTerm.label}` : undefined })} disabled={visibleSchedules.length === 0}>
            <Download className="mr-2 h-4 w-4" /> Export Matrix
          </Button>
        </CardHeader>
        <CardContent className="space-y-4">
          {scheduleContent}
        </CardContent>
      </Card>

      {(isFacultyLikeRole(user?.role) || user?.role === 'dean') && (
        <Card>
          <CardHeader>
            <CardTitle>Availability</CardTitle>
          </CardHeader>
          <CardContent className="space-y-5">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
              <div className="mb-3 text-sm font-semibold text-slate-800">Build your availability schedule</div>
              <div className="grid gap-4 md:grid-cols-2">
                <div>
                  <div className="mb-1 text-sm font-medium text-slate-700">Start time</div>
                  <Input
                    type="time"
                    value={matrixInput.startTime}
                    onChange={(event) => setMatrixInput((current) => ({ ...current, startTime: event.target.value }))}
                  />
                </div>
                <div>
                  <div className="mb-1 text-sm font-medium text-slate-700">End time</div>
                  <Input
                    type="time"
                    value={matrixInput.endTime}
                    onChange={(event) => setMatrixInput((current) => ({ ...current, endTime: event.target.value }))}
                  />
                </div>
              </div>

              <div className="mt-4">
                <div className="mb-2 text-sm font-medium text-slate-700">Available days</div>
                <div className="flex flex-wrap gap-2">
                  {DAYS.map((day) => {
                    const isSelected = matrixInput.selectedDays.includes(day);
                    return (
                      <Button
                        key={day}
                        type="button"
                        size="sm"
                        variant={isSelected ? 'default' : 'outline'}
                        onClick={() => toggleMatrixDay(day)}
                        className={
                          isSelected
                            ? 'rounded-full border-emerald-600 bg-emerald-600 text-white hover:bg-emerald-700 hover:text-white'
                            : 'rounded-full border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                        }
                      >
                        {day}
                      </Button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-4 flex flex-wrap gap-3">
                <Button type="button" onClick={generateAvailabilityMatrix}>
                  Generate Schedule
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  onClick={() => {
                    setMatrixInput({ selectedDays: DAYS, startTime: '08:00', endTime: '17:00' });
                    setGeneratedAvailabilityRows([]);
                    setAvailabilityRows([]);
                    setAvailabilityError('');
                  }}
                >
                  Clear
                </Button>
              </div>
            </div>

            {generatedAvailabilityRows.length > 0 && (
              <div className="rounded-xl border border-slate-200">
                <div className="border-b border-slate-200 px-4 py-3 text-sm font-semibold text-slate-800">Generated availability schedule</div>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Day</TableHead>
                      <TableHead>Time</TableHead>
                      <TableHead>Mode</TableHead>
                      <TableHead className="w-[120px]">Action</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {generatedAvailabilityRows.map((row, index) => (
                      <TableRow key={`${row.day}-${index}`}>
                        <TableCell>
                          <Select value={row.day} onValueChange={(value) => updateGeneratedRow(index, { day: value || 'Monday' })}>
                            <SelectTrigger className="w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {DAYS.map((day) => (
                                <SelectItem key={day} value={day}>
                                  {day}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </TableCell>
                        <TableCell>
                          <div className="flex gap-2">
                            <Input
                              type="time"
                              value={row.startTime}
                              onChange={(event) => updateGeneratedRow(index, { startTime: event.target.value })}
                            />
                            <span className="self-center text-slate-400">-</span>
                            <Input
                              type="time"
                              value={row.endTime}
                              onChange={(event) => updateGeneratedRow(index, { endTime: event.target.value })}
                            />
                          </div>
                        </TableCell>
                        <TableCell>
                          <Select value={row.deliveryMode} onValueChange={(value) => updateGeneratedRow(index, { deliveryMode: (value || 'on-campus') as DeliveryMode })}>
                            <SelectTrigger className="w-full">
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              <SelectItem value="on-campus">On campus</SelectItem>
                              <SelectItem value="online">Online</SelectItem>
                            </SelectContent>
                          </Select>
                        </TableCell>
                        <TableCell>
                          <Button type="button" variant="outline" onClick={() => removeGeneratedRow(index)}>
                            Remove
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}

            <div className="flex gap-3">
              <Button type="button" onClick={handleSaveAvailability} disabled={saving}>
                {saving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save Availability
              </Button>
            </div>
            {availabilityError && <p className="text-sm text-rose-600">{availabilityError}</p>}
          </CardContent>
        </Card>
      )}
    </div>
  );
}
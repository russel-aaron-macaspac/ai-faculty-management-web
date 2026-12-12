'use client';

import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, Loader2 } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { buildProgramColorMap, colorForProgram, OWN_PROGRAM_COLOR, type ProgramColor } from '@/lib/scheduling/programColors';
import { withTermParam } from '@/lib/termSelection';

const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const BOARD_START = 7 * 60;
const BOARD_END = 21 * 60;
const BOARD_SLOTS = Array.from({ length: (BOARD_END - BOARD_START) / 30 }, (_, index) => BOARD_START + index * 30);
const ALL_ROOMS = 'all';

export type Booking = {
  roomId: string;
  roomName: string;
  day: string;
  startTime: string;
  endTime: string;
  mine: boolean;
  programName: string | null;
  subjectCode: string | null;
  subjectName: string | null;
  section: string | null;
  facultyName: string | null;
};

const toMinutes = (value: string) => {
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
};

const formatClock = (minutes: number) => `${Math.floor(minutes / 60) % 12 || 12}:${String(minutes % 60).padStart(2, '0')} ${minutes >= 720 ? 'PM' : 'AM'}`;

export const programLabel = (booking: Booking) => (booking.mine ? 'Your program' : booking.programName || 'Another program');

const SLOT_HEIGHT = 40;

type PlacedBooking = { booking: Booking; top: number; height: number; lane: number; lanes: number; clippedStart: boolean; clippedEnd: boolean };

/**
 * Positions one day's bookings by time instead of table rowSpans, so bookings that
 * start off the board (e.g. before 7 AM) or overlap each other still render.
 * Overlapping bookings share the column side by side.
 */
export function layoutDay(bookings: Booking[]): PlacedBooking[] {
  const items = bookings
    .map((booking) => ({ booking, start: toMinutes(booking.startTime), end: toMinutes(booking.endTime) }))
    .filter((item) => item.end > BOARD_START && item.start < BOARD_END && item.end > item.start)
    .sort((left, right) => left.start - right.start || right.end - left.end);

  const placed: PlacedBooking[] = [];
  let cluster: Array<{ item: (typeof items)[number]; lane: number }> = [];
  let laneEnds: number[] = [];
  let clusterEnd = -1;

  const flush = () => {
    for (const { item, lane } of cluster) {
      const start = Math.max(item.start, BOARD_START);
      const end = Math.min(item.end, BOARD_END);
      placed.push({
        booking: item.booking,
        top: ((start - BOARD_START) / 30) * SLOT_HEIGHT,
        height: ((end - start) / 30) * SLOT_HEIGHT,
        lane,
        lanes: laneEnds.length,
        clippedStart: item.start < BOARD_START,
        clippedEnd: item.end > BOARD_END,
      });
    }
    cluster = [];
    laneEnds = [];
  };

  for (const item of items) {
    if (item.start >= clusterEnd) flush();
    let lane = laneEnds.findIndex((laneEnd) => laneEnd <= item.start);
    if (lane === -1) lane = laneEnds.push(item.end) - 1;
    else laneEnds[lane] = item.end;
    cluster.push({ item, lane });
    clusterEnd = Math.max(clusterEnd, item.end);
  }
  flush();
  return placed;
}

export function RoomWeekBoard({ bookings, colorOf }: Readonly<{ bookings: Booking[]; colorOf: (booking: Booking) => ProgramColor }>) {
  const bodyHeight = BOARD_SLOTS.length * SLOT_HEIGHT;
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-300 bg-white shadow-sm">
      <div className="min-w-[960px] text-xs">
        <div className="grid grid-cols-[10rem_repeat(6,minmax(0,1fr))] bg-slate-100 text-slate-800">
          <div className="border border-slate-300 px-2 py-3 text-center font-bold uppercase">Time</div>
          {DAYS.map((day) => <div key={day} className="border border-slate-300 px-2 py-3 text-center font-bold uppercase">{day}</div>)}
        </div>
        <div className="grid grid-cols-[10rem_repeat(6,minmax(0,1fr))]">
          <div>
            {BOARD_SLOTS.map((slot) => (
              <div key={slot} style={{ height: SLOT_HEIGHT }} className="flex items-center justify-center whitespace-nowrap border border-t-0 border-slate-300 bg-slate-50 px-2 font-semibold text-slate-600">{formatClock(slot)} - {formatClock(slot + 30)}</div>
            ))}
          </div>
          {DAYS.map((day) => (
            <div key={day} className="relative border-r border-slate-300" style={{ height: bodyHeight }}>
              {BOARD_SLOTS.map((slot) => {
                // Shade every slot some booking covers, so a blank lane next to a long booking doesn't read as free.
                const occupied = bookings.some((booking) => booking.day === day && toMinutes(booking.startTime) < slot + 30 && toMinutes(booking.endTime) > slot);
                return <div key={slot} style={{ height: SLOT_HEIGHT, backgroundImage: occupied ? 'repeating-linear-gradient(135deg, rgba(100,116,139,0.10) 0 6px, transparent 6px 12px)' : undefined }} className={`border-b border-slate-200 ${occupied ? 'bg-slate-100' : ''}`} title={occupied ? 'Occupied' : 'Free'} />;
              })}
              {layoutDay(bookings.filter((booking) => booking.day === day)).map(({ booking, top, height, lane, lanes, clippedStart, clippedEnd }, index) => {
                const color = colorOf(booking);
                return (
                  <div
                    key={`${booking.startTime}-${booking.endTime}-${index}`}
                    style={{ top: top + 2, height: height - 4, left: `calc(${(lane / lanes) * 100}% + 3px)`, width: `calc(${100 / lanes}% - 6px)`, backgroundColor: color.background, borderColor: color.border, color: color.text }}
                    className={`absolute flex flex-col gap-0.5 overflow-hidden rounded-lg border p-2 text-left shadow-sm ${booking.mine ? '' : 'border-dashed'}`}
                    title={`${programLabel(booking)} · ${[booking.subjectCode, booking.subjectName, booking.section, booking.facultyName].filter(Boolean).join(' · ')} · ${formatClock(toMinutes(booking.startTime))} - ${formatClock(toMinutes(booking.endTime))}`}
                  >
                    <div className="truncate text-[10px] font-semibold uppercase tracking-wide">{programLabel(booking)}</div>
                    <div className="break-words font-semibold leading-tight">{booking.subjectCode || 'Class'}</div>
                    {booking.subjectName && <div className="break-words leading-tight">{booking.subjectName}</div>}
                    {booking.section && <div className="break-words font-medium">{booking.section}</div>}
                    <div className="break-words font-medium italic">{booking.facultyName || 'No faculty assigned'}</div>
                    <div className="text-[11px] opacity-80">
                      {clippedStart ? '↑ ' : ''}{formatClock(toMinutes(booking.startTime))} - {formatClock(toMinutes(booking.endTime))}{clippedEnd ? ' ↓' : ''}
                    </div>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Every program's classes, grouped by room. Reads the shared room-occupancy feed. */
export function AllProgramsRoomSchedule({ refreshKey, termId }: Readonly<{ refreshKey?: unknown; termId?: string | null }>) {
  const [bookings, setBookings] = useState<Booking[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [roomFilter, setRoomFilter] = useState(ALL_ROOMS);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError('');
      try {
        const response = await fetch(withTermParam('/api/scheduling/room-occupancy', termId ?? null), { cache: 'no-store' });
        const payload = await response.json().catch(() => null);
        if (!response.ok) throw new Error(payload?.error || 'Could not load room schedules.');
        if (!cancelled) setBookings(Array.isArray(payload?.data?.bookings) ? payload.data.bookings : []);
      } catch (err) {
        if (!cancelled) {
          setBookings([]);
          setError(err instanceof Error ? err.message : 'Could not load room schedules.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    void load();
    return () => { cancelled = true; };
  }, [refreshKey, termId]);

  const programColors = useMemo(() => buildProgramColorMap(bookings.filter((booking) => !booking.mine).map(programLabel)), [bookings]);
  const hasOwn = bookings.some((booking) => booking.mine);

  const rooms = useMemo(() => {
    const byRoom = new Map<string, { roomId: string; roomName: string; bookings: Booking[] }>();
    for (const booking of bookings) {
      const group = byRoom.get(booking.roomId) ?? { roomId: booking.roomId, roomName: booking.roomName, bookings: [] };
      group.bookings.push(booking);
      byRoom.set(booking.roomId, group);
    }
    return [...byRoom.values()].sort((left, right) => left.roomName.localeCompare(right.roomName));
  }, [bookings]);

  const visibleRooms = roomFilter === ALL_ROOMS ? rooms : rooms.filter((room) => room.roomId === roomFilter);

  if (loading) {
    return <div className="py-8 text-center text-slate-500"><Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" /> Loading room schedules...</div>;
  }
  if (error) return <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div>;
  if (rooms.length === 0) return <div className="py-8 text-center text-slate-500">No room schedules found.</div>;

  const toggleRoom = (roomId: string) => setCollapsed((current) => {
    const next = new Set(current);
    if (next.has(roomId)) next.delete(roomId);
    else next.add(roomId);
    return next;
  });

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600" aria-label="Program color legend">
          {hasOwn && <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm border" style={{ backgroundColor: OWN_PROGRAM_COLOR.background, borderColor: OWN_PROGRAM_COLOR.border }} /> Your program</span>}
          {[...programColors.entries()].map(([name, color]) => (
            <span key={name} className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm border border-dashed" style={{ backgroundColor: color.background, borderColor: color.border }} /> {name}</span>
          ))}
        </div>
        <div className="w-56">
          <Select value={roomFilter} onValueChange={(value) => setRoomFilter(value || ALL_ROOMS)}>
            <SelectTrigger className="h-8 text-xs">
              <SelectValue>
                {(value: string | null) => value === ALL_ROOMS ? 'All rooms' : rooms.find((room) => room.roomId === value)?.roomName ?? 'All rooms'}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL_ROOMS}>All rooms ({rooms.length})</SelectItem>
              {rooms.map((room) => <SelectItem key={room.roomId} value={room.roomId}>{room.roomName}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
      </div>
      <p className="text-xs text-slate-500">Read-only. Each class shows its program, subject, section, and assigned faculty. Overlapping classes sit side by side; gray striped time is occupied, white is free.</p>

      {visibleRooms.map((room) => {
        const isCollapsed = collapsed.has(room.roomId);
        const ownCount = room.bookings.filter((booking) => booking.mine).length;
        return (
          <div key={room.roomId} className="rounded-lg border border-slate-200 bg-slate-50 p-2">
            <button type="button" onClick={() => toggleRoom(room.roomId)} className="flex w-full items-center justify-between rounded-md px-2 py-2 text-left text-sm font-semibold text-slate-700 hover:bg-white" aria-expanded={!isCollapsed}>
              <span>{room.roomName} <span className="ml-1 text-xs font-normal text-slate-500">({room.bookings.length} class{room.bookings.length === 1 ? '' : 'es'}{ownCount > 0 ? `, ${ownCount} yours` : ''})</span></span>
              {isCollapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
            </button>
            {!isCollapsed && <div className="mt-2"><RoomWeekBoard bookings={room.bookings} colorOf={(booking) => (booking.mine ? OWN_PROGRAM_COLOR : colorForProgram(programColors, programLabel(booking)))} /></div>}
          </div>
        );
      })}
    </div>
  );
}

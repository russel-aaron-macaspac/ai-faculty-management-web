'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ChevronDown, ChevronUp, Loader2, RefreshCw } from 'lucide-react';
import type { OccupancyBooking, OccupancyRoom } from '@/lib/scheduling/roomOccupancy';

const GRID_DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const GRID_START = 7 * 60;
const GRID_END = 20 * 60;
const GRID_SLOTS = Array.from({ length: (GRID_END - GRID_START) / 30 }, (_, index) => GRID_START + index * 30);

const EQUIPMENT_OPTIONS = [
  { value: 'all', label: 'All equipment' },
  { value: 'computer', label: 'Computer' },
  { value: 'networking_tools', label: 'Networking tools' },
  { value: 'none', label: 'No special equipment' },
];

function toMinutes(value: string): number {
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
}

function formatSlot(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  return `${hours % 12 || 12}:${String(minutes % 60).padStart(2, '0')} ${hours >= 12 ? 'PM' : 'AM'}`;
}

function startsInSlot(booking: OccupancyBooking, slot: number): boolean {
  const start = toMinutes(booking.startTime);
  return start === slot || (slot === GRID_START && start < GRID_START) || (start > slot && start < slot + 30);
}

function bookingLabel(booking: OccupancyBooking): string {
  if (booking.mine) return booking.programName ? `Your program (${booking.programName})` : 'Your program';
  return booking.programName ?? 'Another program';
}

function RoomWeekGrid({ room, bookings }: Readonly<{ room: OccupancyRoom; bookings: OccupancyBooking[] }>) {
  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2">
      <div className="flex flex-wrap items-baseline justify-between gap-2 px-2 py-2">
        <div className="text-sm font-semibold text-slate-700">{room.roomName}</div>
        <div className="text-xs text-slate-500">
          {room.capacity != null ? `Capacity ${room.capacity}` : 'Capacity not set'}
          {room.equipmentType ? ` · ${room.equipmentType.replace(/_/g, ' ')}` : ''}
        </div>
      </div>
      <div className="overflow-x-auto rounded-lg border border-slate-300 bg-white">
        <table className="w-full min-w-[820px] table-fixed border-collapse text-xs">
          <thead>
            <tr className="bg-slate-100 text-slate-800">
              <th className="w-40 min-w-[10rem] whitespace-nowrap border border-slate-300 px-2 py-2 text-center font-bold uppercase">Time</th>
              {GRID_DAYS.map((day) => <th key={day} className="border border-slate-300 px-2 py-2 text-center font-bold uppercase">{day}</th>)}
            </tr>
          </thead>
          <tbody>
            {GRID_SLOTS.map((slot) => (
              <tr key={slot} className="h-8">
                <th className="whitespace-nowrap border border-slate-300 bg-slate-50 px-2 text-center font-semibold text-slate-600">{formatSlot(slot)} - {formatSlot(slot + 30)}</th>
                {GRID_DAYS.map((day) => {
                  const covering = bookings.filter((booking) => booking.day === day && toMinutes(booking.startTime) < slot + 30 && toMinutes(booking.endTime) > slot);
                  if (covering.length === 0) return <td key={day} className="border border-slate-200 bg-white" aria-label="Free" />;
                  const hasOther = covering.some((booking) => !booking.mine);
                  const labelled = covering.filter((booking) => startsInSlot(booking, slot));
                  const tone = hasOther
                    ? 'bg-slate-300 text-slate-800 border-slate-400'
                    : 'bg-sky-100 text-sky-900 border-sky-300';
                  return (
                    <td key={day} className={`border px-1 align-top ${tone}`} title={[...new Set(covering.map(bookingLabel))].join(' / ')}>
                      {labelled.map((booking, index) => (
                        <div key={`${booking.startTime}-${index}`} className="leading-tight">
                          <span className="font-semibold">{bookingLabel(booking)}</span>
                          <span className="block text-[10px]">{booking.startTime}-{booking.endTime}</span>
                        </div>
                      ))}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function RoomAvailabilityPanel() {
  const [isMinimized, setIsMinimized] = useState(true);
  const [rooms, setRooms] = useState<OccupancyRoom[]>([]);
  const [bookings, setBookings] = useState<OccupancyBooking[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [roomFilter, setRoomFilter] = useState('all');
  const [equipmentFilter, setEquipmentFilter] = useState('all');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch('/api/scheduling/room-occupancy');
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json?.error || 'Could not load room availability.');
      setRooms(Array.isArray(json?.data?.rooms) ? json.data.rooms : []);
      setBookings(Array.isArray(json?.data?.bookings) ? json.data.bookings : []);
      setLoaded(true);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Could not load room availability.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isMinimized && !loaded && !loading) void load();
  }, [isMinimized, loaded, loading, load]);

  const visibleRooms = useMemo(() => rooms.filter((room) =>
    (roomFilter === 'all' || room.roomId === roomFilter)
    && (equipmentFilter === 'all'
      || (equipmentFilter === 'none' ? !room.equipmentType : room.equipmentType === equipmentFilter))), [rooms, roomFilter, equipmentFilter]);

  return (
    <Card className={isMinimized ? 'cursor-pointer' : undefined} onClick={isMinimized ? () => setIsMinimized(false) : undefined}>
      <CardHeader className="flex cursor-pointer flex-row items-center justify-between gap-3" onClick={() => setIsMinimized((current) => !current)}>
        <div>
          <CardTitle>Room Availability</CardTitle>
          <p className="mt-1 text-xs text-slate-500">Physical rooms only. Pending and approved bookings count as booked; rejected ones do not.</p>
        </div>
        <Button type="button" size="icon-sm" variant="ghost" aria-label={isMinimized ? 'Restore room availability' : 'Minimize room availability'}>
          {isMinimized ? <ChevronDown /> : <ChevronUp />}
        </Button>
      </CardHeader>
      {!isMinimized && (
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-end gap-3">
            <div className="w-56 space-y-1">
              <span className="text-xs font-medium text-slate-600">Room</span>
              <Select value={roomFilter} onValueChange={(value) => setRoomFilter(value ?? 'all')}>
                <SelectTrigger>
                  <SelectValue>{(value: string | null) => rooms.find((room) => room.roomId === value)?.roomName ?? 'All rooms'}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All rooms</SelectItem>
                  {rooms.map((room) => <SelectItem key={room.roomId} value={room.roomId}>{room.roomName}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="w-56 space-y-1">
              <span className="text-xs font-medium text-slate-600">Equipment</span>
              <Select value={equipmentFilter} onValueChange={(value) => setEquipmentFilter(value ?? 'all')}>
                <SelectTrigger>
                  <SelectValue>{(value: string | null) => EQUIPMENT_OPTIONS.find((option) => option.value === value)?.label ?? 'All equipment'}</SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {EQUIPMENT_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => void load()} disabled={loading}>
              <RefreshCw className="mr-1 h-3.5 w-3.5" /> Refresh
            </Button>
            <div className="flex flex-wrap gap-3 text-xs text-slate-600" aria-label="Room availability legend">
              <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded-sm border border-sky-300 bg-sky-100" /> Your program</span>
              <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded-sm border border-slate-400 bg-slate-300" /> Other programs</span>
              <span className="inline-flex items-center gap-1"><span className="h-3 w-3 rounded-sm border border-slate-200 bg-white" /> Free</span>
            </div>
          </div>

          {loading && !loaded ? (
            <div className="flex items-center justify-center gap-2 py-10 text-slate-500"><Loader2 className="h-5 w-5 animate-spin" /> Loading room availability...</div>
          ) : error ? (
            <p className="py-6 text-center text-sm text-rose-600">{error}</p>
          ) : visibleRooms.length === 0 ? (
            <p className="py-6 text-center text-sm text-slate-500">No physical rooms match these filters.</p>
          ) : (
            <div className="space-y-4">
              {visibleRooms.map((room) => (
                <RoomWeekGrid key={room.roomId} room={room} bookings={bookings.filter((booking) => booking.roomId === room.roomId)} />
              ))}
            </div>
          )}
        </CardContent>
      )}
    </Card>
  );
}

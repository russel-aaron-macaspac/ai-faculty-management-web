'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ChevronDown, ChevronUp, Loader2, RefreshCw } from 'lucide-react';
import { programLabel, RoomWeekBoard } from '@/components/AllProgramsRoomSchedule';
import { buildProgramColorMap, colorForProgram, OWN_PROGRAM_COLOR } from '@/lib/scheduling/programColors';
import type { OccupancyBooking, OccupancyRoom } from '@/lib/scheduling/roomOccupancy';
import { withTermParam } from '@/lib/termSelection';

const EQUIPMENT_OPTIONS = [
  { value: 'all', label: 'All equipment' },
  { value: 'computer', label: 'Computer' },
  { value: 'networking_tools', label: 'Networking tools' },
  { value: 'none', label: 'No special equipment' },
];

export function RoomAvailabilityPanel({ termId }: Readonly<{ termId?: string | null }> = {}) {
  const [isMinimized, setIsMinimized] = useState(true);
  const [rooms, setRooms] = useState<OccupancyRoom[]>([]);
  const [bookings, setBookings] = useState<OccupancyBooking[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [roomFilter, setRoomFilter] = useState('all');
  const [equipmentFilter, setEquipmentFilter] = useState('all');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await fetch(withTermParam('/api/scheduling/room-occupancy', termId ?? null), { cache: 'no-store' });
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
  }, [termId]);

  // A different semester means different bookings: drop what was loaded.
  useEffect(() => {
    setLoaded(false);
    setRooms([]);
    setBookings([]);
  }, [termId]);

  useEffect(() => {
    if (!isMinimized && !loaded && !loading) void load();
  }, [isMinimized, loaded, loading, load]);

  const visibleRooms = useMemo(() => rooms.filter((room) =>
    (roomFilter === 'all' || room.roomId === roomFilter)
    && (equipmentFilter === 'all'
      || (equipmentFilter === 'none' ? !room.equipmentType : room.equipmentType === equipmentFilter))), [rooms, roomFilter, equipmentFilter]);

  const programColors = useMemo(() => buildProgramColorMap(bookings.filter((booking) => !booking.mine).map(programLabel)), [bookings]);
  const hasOwn = bookings.some((booking) => booking.mine);

  const toggleRoom = (roomId: string) => setCollapsed((current) => {
    const next = new Set(current);
    if (next.has(roomId)) next.delete(roomId);
    else next.add(roomId);
    return next;
  });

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
        <CardContent className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-slate-600" aria-label="Program color legend">
              {hasOwn && <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm border" style={{ backgroundColor: OWN_PROGRAM_COLOR.background, borderColor: OWN_PROGRAM_COLOR.border }} /> Your program</span>}
              {[...programColors.entries()].map(([name, color]) => (
                <span key={name} className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm border border-dashed" style={{ backgroundColor: color.background, borderColor: color.border }} /> {name}</span>
              ))}
              <span className="inline-flex items-center gap-1.5"><span className="h-3 w-3 rounded-sm border border-slate-300 bg-white" /> Free</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="w-48">
                <Select value={roomFilter} onValueChange={(value) => setRoomFilter(value ?? 'all')}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue>{(value: string | null) => rooms.find((room) => room.roomId === value)?.roomName ?? `All rooms (${rooms.length})`}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">All rooms ({rooms.length})</SelectItem>
                    {rooms.map((room) => <SelectItem key={room.roomId} value={room.roomId}>{room.roomName}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div className="w-48">
                <Select value={equipmentFilter} onValueChange={(value) => setEquipmentFilter(value ?? 'all')}>
                  <SelectTrigger className="h-8 text-xs">
                    <SelectValue>{(value: string | null) => EQUIPMENT_OPTIONS.find((option) => option.value === value)?.label ?? 'All equipment'}</SelectValue>
                  </SelectTrigger>
                  <SelectContent>
                    {EQUIPMENT_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <Button type="button" variant="outline" size="sm" className="h-8" onClick={() => void load()} disabled={loading}>
                <RefreshCw className={`mr-1 h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
              </Button>
            </div>
          </div>
          <p className="text-xs text-slate-500">Each class shows its program, subject, section, and assigned faculty. Overlapping classes sit side by side; gray striped time is occupied, white is free.</p>

          {loading && !loaded ? (
            <div className="py-8 text-center text-slate-500"><Loader2 className="mx-auto mb-2 h-5 w-5 animate-spin" /> Loading room availability...</div>
          ) : error ? (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">{error}</div>
          ) : visibleRooms.length === 0 ? (
            <div className="py-8 text-center text-slate-500">No physical rooms match these filters.</div>
          ) : (
            visibleRooms.map((room) => {
              const roomBookings = bookings.filter((booking) => booking.roomId === room.roomId);
              const ownCount = roomBookings.filter((booking) => booking.mine).length;
              const isCollapsed = collapsed.has(room.roomId);
              const details = [
                room.capacity != null ? `capacity ${room.capacity}` : 'capacity not set',
                room.equipmentType ? room.equipmentType.replace(/_/g, ' ') : null,
                `${roomBookings.length} class${roomBookings.length === 1 ? '' : 'es'}${ownCount > 0 ? `, ${ownCount} yours` : ''}`,
              ].filter(Boolean).join(' · ');
              return (
                <div key={room.roomId} className="rounded-lg border border-slate-200 bg-slate-50 p-2">
                  <button type="button" onClick={() => toggleRoom(room.roomId)} className="flex w-full items-center justify-between rounded-md px-2 py-2 text-left text-sm font-semibold text-slate-700 hover:bg-white" aria-expanded={!isCollapsed}>
                    <span>{room.roomName} <span className="ml-1 text-xs font-normal text-slate-500">({details})</span></span>
                    {isCollapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
                  </button>
                  {!isCollapsed && (
                    <div className="mt-2">
                      <RoomWeekBoard bookings={roomBookings} colorOf={(booking) => (booking.mine ? OWN_PROGRAM_COLOR : colorForProgram(programColors, programLabel(booking)))} />
                    </div>
                  )}
                </div>
              );
            })
          )}
        </CardContent>
      )}
    </Card>
  );
}

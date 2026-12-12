'use client';

import { RouteGuard } from '@/components/RouteGuard';
import { Button } from '@/components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/lib/toast';
import { AlertTriangle, DoorOpen, Loader2, Pencil, Plus, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

type EquipmentType = '' | 'computer' | 'networking_tools';
type Room = { id: string; name: string; capacity: number; equipment_type: EquipmentType | null };
type RoomForm = { name: string; capacity: string; equipmentType: EquipmentType };

const EMPTY_FORM: RoomForm = { name: '', capacity: '', equipmentType: '' };

export default function RoomManagementPage() {
  return (
    <RouteGuard requiredRoles={['admin']} fallbackPath="/dashboard/faculty">
      <RoomManagementContent />
    </RouteGuard>
  );
}

function RoomManagementContent() {
  const [rooms, setRooms] = useState<Room[]>([]);
  const [form, setForm] = useState<RoomForm>(EMPTY_FORM);
  const [editingRoom, setEditingRoom] = useState<Room | null>(null);
  const [roomToDelete, setRoomToDelete] = useState<Room | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [deletingRoomId, setDeletingRoomId] = useState<string | null>(null);

  const loadRooms = useCallback(async () => {
    setIsLoading(true);
    try {
      const response = await fetch('/api/scheduling/rooms');
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error || 'Unable to load rooms.');
      setRooms(payload.data || []);
    } catch (error) {
      toast({ title: 'Unable to load rooms', description: error instanceof Error ? error.message : 'Please try again.', type: 'error' });
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadRooms();
  }, [loadRooms]);

  const clearForm = () => {
    setEditingRoom(null);
    setForm(EMPTY_FORM);
  };

  const startEditing = (room: Room) => {
    setEditingRoom(room);
    setForm({
      name: room.name,
      capacity: String(room.capacity),
      equipmentType: room.equipment_type || '',
    });
  };

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const name = form.name.trim();
    const capacity = Number(form.capacity);
    if (!name || !Number.isFinite(capacity) || capacity <= 0) {
      toast({ title: 'Check the room details', description: 'Enter a room name and a capacity greater than zero.', type: 'error' });
      return;
    }

    setIsSaving(true);
    try {
      const response = await fetch(editingRoom ? `/api/scheduling/rooms/${editingRoom.id}` : '/api/scheduling/rooms', {
        method: editingRoom ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name,
          capacity,
          equipmentType: form.equipmentType || null,
        }),
      });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error || `Unable to ${editingRoom ? 'update' : 'add'} the room.`);

      toast({
        title: editingRoom ? 'Room updated' : 'Room added',
        description: `${payload.data.name} is available for faculty scheduling.`,
        type: 'success',
      });
      clearForm();
      await loadRooms();
    } catch (error) {
      toast({ title: 'Room save failed', description: error instanceof Error ? error.message : 'Please try again.', type: 'error' });
    } finally {
      setIsSaving(false);
    }
  };

  const openDeleteDialog = (room: Room) => {
    setRoomToDelete(room);
    setDeleteError(null);
  };

  const handleDelete = async () => {
    if (!roomToDelete) return;
    const room = roomToDelete;
    setDeletingRoomId(room.id);
    setDeleteError(null);
    try {
      const response = await fetch(`/api/scheduling/rooms/${room.id}`, { method: 'DELETE' });
      const payload = await response.json();
      if (!response.ok) throw new Error(payload?.error || 'Unable to delete the room.');
      setRooms((currentRooms) => currentRooms.filter((currentRoom) => currentRoom.id !== room.id));
      if (editingRoom?.id === room.id) clearForm();
      toast({ title: 'Room deleted', description: `${room.name} is no longer available for scheduling.`, type: 'success' });
      setRoomToDelete(null);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : 'Unable to delete the room. Please try again.');
    } finally {
      setDeletingRoomId(null);
    }
  };

  return (
    <div className="max-w-5xl space-y-6">
      <div className="space-y-2">
        <p className="text-xs font-semibold uppercase tracking-[0.24em] text-[#D4A017]">Administration</p>
        <h1 className="text-3xl font-semibold tracking-tight text-slate-900">Room Management</h1>
        <p className="text-slate-500">Add and manage the rooms faculties can select when creating schedules.</p>
      </div>

      <section className="surface-panel rounded-[12px] p-6 md:p-8">
        <div className="mb-5 flex items-center gap-2">
          {editingRoom ? <Pencil className="h-5 w-5 text-[#D4A017]" /> : <Plus className="h-5 w-5 text-[#D4A017]" />}
          <h2 className="font-semibold text-slate-900">{editingRoom ? `Edit ${editingRoom.name}` : 'Add a room'}</h2>
        </div>
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="grid gap-5 md:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="roomName">Room name</Label>
              <Input
                id="roomName"
                value={form.name}
                onChange={(event) => setForm((current) => ({ ...current, name: event.target.value }))}
                placeholder="e.g. CL-301"
                required
                maxLength={100}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="roomCapacity">Capacity</Label>
              <Input
                id="roomCapacity"
                type="number"
                min="1"
                step="1"
                value={form.capacity}
                onChange={(event) => setForm((current) => ({ ...current, capacity: event.target.value }))}
                placeholder="e.g. 40"
                required
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="roomEquipment">Equipment</Label>
              <select
                id="roomEquipment"
                className="h-11 w-full rounded-xl border border-slate-300 bg-white px-3.5 text-sm text-slate-900 shadow-sm outline-none transition focus:border-[#D4A017] focus:ring-4 focus:ring-[#D4A017]/10"
                value={form.equipmentType}
                onChange={(event) => setForm((current) => ({ ...current, equipmentType: event.target.value as EquipmentType }))}
              >
                <option value="">No special equipment</option>
                <option value="computer">Computers</option>
                <option value="networking_tools">Networking tools</option>
              </select>
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-3 border-t border-slate-200 pt-5">
            {editingRoom && (
              <Button type="button" variant="outline" onClick={clearForm} disabled={isSaving}>
                <X className="h-4 w-4" />
                Cancel
              </Button>
            )}
            <Button type="submit" disabled={isSaving}>
              {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : editingRoom ? <Pencil className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
              {isSaving ? 'Saving room...' : editingRoom ? 'Save changes' : 'Add room'}
            </Button>
          </div>
        </form>
      </section>

      <section className="surface-panel rounded-[12px] p-6 md:p-8">
        <div className="mb-4 flex items-center gap-2">
          <DoorOpen className="h-5 w-5 text-[#D4A017]" />
          <h2 className="font-semibold text-slate-900">Available rooms</h2>
          <span className="text-sm text-slate-500">({rooms.length})</span>
        </div>
        {isLoading ? <p className="text-sm text-slate-500">Loading rooms...</p> : rooms.length === 0 ? (
          <p className="text-sm text-slate-500">No rooms have been added yet. Add a room above to make it available for scheduling.</p>
        ) : (
          <div className="divide-y divide-slate-200 border-y border-slate-200">
            {rooms.map((room) => (
              <div key={room.id} className="flex flex-col gap-3 py-4 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <p className="font-medium text-slate-900">{room.name}</p>
                  <p className="text-sm capitalize text-slate-500">
                    Capacity {room.capacity} · {room.equipment_type ? room.equipment_type.replaceAll('_', ' ') : 'No special equipment'}
                  </p>
                </div>
                <div className="flex shrink-0 gap-2">
                  <Button type="button" variant="outline" size="sm" onClick={() => startEditing(room)} disabled={isSaving || deletingRoomId !== null}>
                    <Pencil className="h-3.5 w-3.5" />
                    Edit
                  </Button>
                  <Button type="button" variant="destructive" size="sm" onClick={() => openDeleteDialog(room)} disabled={isSaving || deletingRoomId !== null}>
                    <Trash2 className="h-3.5 w-3.5" />
                    Delete
                  </Button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <Dialog
        open={roomToDelete !== null}
        onOpenChange={(open) => {
          if (!open && deletingRoomId === null) {
            setRoomToDelete(null);
            setDeleteError(null);
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <div className="mb-1 flex h-11 w-11 items-center justify-center rounded-full bg-rose-50 text-rose-600">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <DialogTitle>Delete {roomToDelete?.name}?</DialogTitle>
            <DialogDescription>
              This removes the room from faculty scheduling. Rooms assigned to schedules cannot be deleted, and their schedules will never be removed automatically.
            </DialogDescription>
          </DialogHeader>
          {deleteError ? (
            <div className="flex items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800" role="alert">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <p>{deleteError}</p>
            </div>
          ) : (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              Please confirm that you want to delete this room.
            </div>
          )}
          <DialogFooter>
            <DialogClose render={<Button type="button" variant="outline" disabled={deletingRoomId !== null} />}>
              Cancel
            </DialogClose>
            <Button type="button" variant="destructive" onClick={() => void handleDelete()} disabled={deletingRoomId !== null}>
              {deletingRoomId !== null ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
              {deletingRoomId !== null ? 'Deleting...' : 'Delete room'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

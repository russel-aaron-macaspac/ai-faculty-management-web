import { FacultyAvailability, Schedule } from '@/types/schedule';
import { getSelectedTermId } from '@/lib/termSelection';

/** Thrown when the semester being edited was archived (rolled over) in the meantime. */
export class SemesterChangedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SemesterChangedError';
  }
}

interface CreateSchedulePayload {
  facultyId: string;
  section?: string;
  subjectId: string;
  roomId: string;
  day: string;
  startTime: string;
  endTime: string;
  units?: number;
  lectureContactHours?: number;
  labContactHours?: number;
  classSize?: number;
  loadType: 'regular' | 'overload';
  createdBy: string;
  creatorRole: string;
  /** Semester the class belongs to. Default: the selected semester (else the active one). */
  termId?: string | null;
}

interface UpdateSchedulePayload {
  actorId: string;
  actorRole: string;
  facultyId: string;
  section?: string;
  subjectId: string;
  roomId: string;
  day: string;
  startTime: string;
  endTime: string;
  units?: number;
  lectureContactHours?: number;
  labContactHours?: number;
  classSize?: number;
  loadType: 'regular' | 'overload';
}

interface SubjectPayload {
  code: string;
  name: string;
  units?: number;
  lectureUnits?: number;
  labUnits?: number;
  hours?: number;
  requiredEquipmentType?: 'computer' | 'networking_tools' | null;
}

interface RoomPayload {
  name: string;
  capacity: number;
  equipmentType?: 'computer' | 'networking_tools' | null;
}

interface SectionPayload {
  name: string;
  departmentId?: number;
}

interface SchedulingConflictResponse {
  error: string;
  conflict_type: 'faculty' | 'room' | 'availability';
  conflicts: Array<{ conflict_type: string; details: Array<Record<string, unknown>> }>;
  suggestions: {
    suggested_rooms: Array<{ id: string; name: string; capacity: number }>;
    suggested_time_slots: Array<{ day: string; start_time: string; end_time: string }>;
  };
}

export const scheduleService = {
  /** Classes of one semester: termId, else the selected semester, else the active one. */
  async getSchedules(facultyId?: string, actor?: { id: string; role: string }, termId: string | null = getSelectedTermId()): Promise<Schedule[]> {
    const params = new URLSearchParams();
    if (facultyId) params.set('facultyId', facultyId);
    if (actor?.id) {
      params.set('actorId', actor.id);
      params.set('actorRole', actor.role);
    }
    if (termId) params.set('termId', termId);
    const query = params.toString() ? `?${params.toString()}` : '';
    const res = await fetch(`/api/scheduling${query}`);

    if (!res.ok) {
      console.error('[scheduleService.getSchedules]', await res.text());
      return [];
    }

    const { data } = await res.json();
    return data;
  },

  async getMetadata(actor?: { id: string; role: string }): Promise<{
    faculties: Array<{ id: string; name: string; role: string }>;
    subjects: Array<{ id: string; code: string; name: string; year_level?: string | number | null; units?: number | null; lecture_units?: number | null; lab_units?: number | null; hours?: number | null; required_equipment_type?: string | null }>;
    rooms: Array<{ id: string; name: string; capacity: number; equipment_type?: string | null }>;
    sections: Array<{ id: string; name: string; year_level?: string | number | null }>;
  }> {
    const params = new URLSearchParams();
    if (actor?.id) {
      params.set('actorId', actor.id);
      params.set('actorRole', actor.role);
    }
    const res = await fetch(`/api/scheduling/meta${params.toString() ? `?${params.toString()}` : ''}`);

    if (!res.ok) {
      const text = await res.text();
      throw new Error(text || 'Could not load scheduling data.');
    }

    return res.json();
  },

  async createSchedule(values: CreateSchedulePayload): Promise<
    | { success: true; id: string }
    | { success: false; conflict: SchedulingConflictResponse }
  > {
    const res = await fetch('/api/scheduling', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...values, termId: values.termId ?? getSelectedTermId() }),
    });

    if (res.status === 409) {
      const body = await res.json();
      // A 409 is either a scheduling conflict or "this semester was archived meanwhile".
      if (body?.code === 'SEMESTER_CHANGED' || !body?.conflict_type) {
        throw new SemesterChangedError(body?.error ?? 'The semester changed. Reload the page and try again.');
      }
      return { success: false, conflict: body as SchedulingConflictResponse };
    }

    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not create schedule.');
    }

    const data = await res.json();
    return { success: true, id: data.id as string };
  },

  async updateSchedule(scheduleId: string, values: UpdateSchedulePayload) {
    const res = await fetch(`/api/scheduling/${scheduleId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(values),
    });

    if (!res.ok) {
      const payload = await res.json();
      const updateError = new Error(payload.error ?? 'Could not update schedule.') as Error & {
        suggestions?: { suggested_rooms?: Array<{ id: string; name: string }>; suggested_time_slots?: Array<{ day: string; startTime: string; endTime: string }> };
      };
      updateError.suggestions = payload.suggestions;
      throw updateError;
    }

    return res.json();
  },

  async deleteSchedule(scheduleId: string, values: { actorId: string; actorRole: string }) {
    const res = await fetch(`/api/scheduling/${scheduleId}`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(values),
    });

    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not delete schedule.');
    }

    return res.json();
  },

  async getFacultyAvailability(facultyId: string): Promise<FacultyAvailability[]> {
    const res = await fetch(`/api/scheduling/availability?facultyId=${encodeURIComponent(facultyId)}`);

    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not load availability.');
    }

    const { data } = await res.json();
    return data;
  },

  async saveFacultyAvailability(facultyId: string, entries: Array<{ day: string; startTime: string; endTime: string; deliveryMode: 'on-campus' | 'online' }>, actor?: { name?: string; role?: string }) {
    const res = await fetch('/api/scheduling/availability', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ facultyId, entries, actorName: actor?.name, actorRole: actor?.role }),
    });

    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not save availability.');
    }

    return res.json();
  },

  /** Pending classes of the active and upcoming semesters; each row carries termId / termLabel. */
  async getPendingApprovals(role: string): Promise<Schedule[]> {
    const res = await fetch(`/api/scheduling/pending?role=${encodeURIComponent(role)}`);

    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not load approvals.');
    }

    const { data } = await res.json();
    return data;
  },

  async submitApprovalDecision(values: {
    scheduleId: string;
    role: string;
    action: 'approve' | 'reject';
    remarks?: string;
    actorId?: string;
  }) {
    const { scheduleId, ...payload } = values;
    const res = await fetch(`/api/scheduling/${scheduleId}/approval`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not process approval.');
    }

    return res.json();
  },

  async createSubject(values: SubjectPayload) {
    const res = await fetch('/api/scheduling/subjects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(values),
    });

    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not create subject.');
    }

    return res.json();
  },

  async updateSubject(id: string, values: Partial<SubjectPayload>) {
    const res = await fetch(`/api/scheduling/subjects/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(values),
    });

    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not update subject.');
    }

    return res.json();
  },

  async deleteSubject(id: string) {
    const res = await fetch(`/api/scheduling/subjects/${id}`, { method: 'DELETE' });

    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not delete subject.');
    }

    return res.json();
  },

  async createRoom(values: RoomPayload) {
    const res = await fetch('/api/scheduling/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(values),
    });

    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not create room.');
    }

    return res.json();
  },

  async updateRoom(id: string, values: Partial<RoomPayload>) {
    const res = await fetch(`/api/scheduling/rooms/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(values),
    });

    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not update room.');
    }

    return res.json();
  },

  async deleteRoom(id: string) {
    const res = await fetch(`/api/scheduling/rooms/${id}`, { method: 'DELETE' });

    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not delete room.');
    }

    return res.json();
  },

  async createSection(values: SectionPayload & { yearLevel: number }) {
    const res = await fetch('/api/scheduling/sections', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(values),
    });

    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not create section.');
    }

    return res.json();
  },

  async updateSection(id: string, values: Partial<SectionPayload>) {
    const res = await fetch(`/api/scheduling/sections/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(values),
    });

    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not update section.');
    }

    return res.json();
  },

  async deleteSection(id: string) {
    const res = await fetch(`/api/scheduling/sections/${id}`, { method: 'DELETE' });

    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not delete section.');
    }

    return res.json();
  },
};
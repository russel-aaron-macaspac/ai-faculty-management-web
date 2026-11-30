import type { ClearanceFileReviewDecision } from '@/types/clearance';

export const clearanceService = {
  isUuid(value: string) {
    return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
  },

  async getClearances(
    userId?: string,
    officeId?: string,
    options?: { actorId?: string; actorRole?: string }
  ) {
    const params = new URLSearchParams();
    if (userId) params.set('userId', userId);
    if (officeId) params.set('officeId', officeId);
    if (options?.actorId) params.set('actorId', options.actorId);
    if (options?.actorRole) params.set('actorRole', options.actorRole);

    const url = params.toString()
      ? `/api/clearances?${params.toString()}`
      : '/api/clearances';
    const res = await fetch(url);
    if (!res.ok) {
      const text = await res.text();
      console.warn('[clearanceService.getClearances] Status:', res.status, 'Response:', text);
      return [];
    }
    const json = await res.json();
    console.log('[clearanceService.getClearances] Success:', json);
    const { data } = json;
    return data || [];
  },

  async getOffices() {
    const res = await fetch('/api/offices');
    if (!res.ok) {
      const text = await res.text();
      console.warn('[clearanceService.getOffices] Status:', res.status, 'Response:', text);
      return [];
    }
    const json = await res.json();
    console.log('[clearanceService.getOffices] Success:', json);
    const { data } = json;
    return data || [];
  },

  async getCategories() {
    const res = await fetch('/api/clearances/categories');
    if (!res.ok) {
      let message = 'Could not load clearance requirements.';
      try {
        const body = await res.json();
        if (typeof body?.error === 'string') message = body.error;
      } catch {
        // Keep the user-facing fallback when the server does not return JSON.
      }
      throw new Error(message);
    }
    const { data } = await res.json();
    return data || [];
  },

  async createCategory(payload: { officeId: string; name: string; description?: string; isRequired?: boolean; sortOrder?: number }) {
    const res = await fetch('/api/clearances/categories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error ?? 'Could not save requirement.');
    return json.data;
  },

  async deleteCategory(id: string) {
    const res = await fetch(`/api/clearances/categories/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      let message = 'Could not remove requirement.';
      try {
        const body = await res.json();
        if (typeof body?.error === 'string') message = body.error;
      } catch {
        // Keep the fallback when the server does not return JSON.
      }
      throw new Error(message);
    }
  },

  async uploadDocument(
    userId: string,
    officeId: number,
    originalFilename?: string,
    filePath?: string,
    actor?: { name?: string; role?: string },
    file?: File
  ) {
    if (file) {
      const formData = new FormData();
      formData.append('user_id', userId);
      formData.append('office_id', String(officeId));
      formData.append('actor_name', actor?.name ?? '');
      formData.append('actor_role', actor?.role ?? '');
      formData.append('files', file);

      const res = await fetch('/api/clearances', {
        method: 'POST',
        body: formData,
      });

      const json = await res.json();
      const failedResult = json?.results?.find((result: { success?: boolean }) => !result.success);
      if (!res.ok || failedResult) {
        throw new Error(failedResult?.error ?? json?.error ?? `Failed to upload document (${res.status})`);
      }
      return json;
    }

    const res = await fetch('/api/clearances', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        user_id: userId,
        office_id: officeId,
        original_filename: originalFilename ?? null,
        file_path: filePath ?? null,
        actor_name: actor?.name,
        actor_role: actor?.role,
      }),
    });

    const text = await res.text();
    const json = text ? JSON.parse(text) : {};

    if (!res.ok) {
      const details = json?.details ? `: ${json.details}` : '';
      let errorMessage = `Failed to upload document (${res.status})`;
      if (json?.error) {
        errorMessage = `${json.error}${details}`;
      }
      console.warn('[clearanceService.uploadDocument] Status:', res.status, 'Response:', json);
      throw new Error(errorMessage);
    }
    return json;
  },

  async getFileUrl(path: string): Promise<string> {
    const res = await fetch(`/api/clearances/file?path=${encodeURIComponent(path)}`);
    const json = await res.json();
    if (!res.ok) throw new Error(json.error ?? 'Could not get file.');
    return json.url;
  },

  async addAttachments(clearanceId: string, files: File[], requirementId?: string) {
    const formData = new FormData();
    files.forEach((file) => formData.append('files', file));
    if (requirementId) formData.append('requirement_id', requirementId);
    const res = await fetch(`/api/clearances/${clearanceId}/attachments`, { method: 'POST', body: formData });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error ?? 'Could not upload attachments.');
    return json.data || [];
  },

  async replaceFile(clearanceId: string, fileId: string, file: File) {
    const formData = new FormData();
    formData.append('files', file);
    formData.append('replace_file_id', fileId);
    const res = await fetch(`/api/clearances/${clearanceId}/attachments`, {
      method: 'POST',
      body: formData,
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error ?? 'Could not replace the rejected file.');
    return json.data;
  },

  async addExternalLink(clearanceId: string, link: string, filename = 'External document link', requirementId?: string) {
    const res = await fetch(`/api/clearances/${clearanceId}/attachments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ link, filename, requirementId }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error ?? 'Could not add document link.');
    return json.data || [];
  },

  async deleteAttachment(clearanceId: string, attachmentId: string) {
    const res = await fetch(`/api/clearances/${clearanceId}/attachments`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ attachmentId }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error ?? 'Could not remove attachment.');
    return json;
  },

  async deletePrimaryFile(clearanceId: string) {
    const res = await fetch(`/api/clearances/${clearanceId}/attachments`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ primary: true }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error ?? 'Could not remove the file.');
    return json;
  },

  async deleteDocument(id: string) {
    const res = await fetch(`/api/clearances/${id}`, { method: 'DELETE' });
    if (!res.ok) {
      const text = await res.text();
      const json = text ? JSON.parse(text) : {};
      throw new Error(json.error ?? 'Could not delete document.');
    }
    return res.json();
  },

  async updateStatus(
    id: string,
    status: string,
    rejectionReason?: string,
    reviewedBy?: string,
    reviewedByName?: string,
    reviewedByRole?: string,
    review?: { fileDecisions: ClearanceFileReviewDecision[]; overallRemarks?: string }
  ) {
    const res = await fetch(`/api/clearances/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        status,
        rejectionReason,
        reviewedBy,
        reviewedByName,
        reviewedByRole,
        fileDecisions: review?.fileDecisions,
        overallRemarks: review?.overallRemarks,
      }),
    });
    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not update clearance.');
    }
    return res.json();
  },

  async approveClearance(
    id: string,
    fileDecisions: ClearanceFileReviewDecision[],
    remarks: string,
    reviewedBy: string,
    reviewedByName: string,
    reviewedByRole: string
  ) {
    const res = await fetch(`/api/clearances/${id}/approve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fileDecisions, remarks, overallRemarks: remarks, reviewedBy, reviewedByName, reviewedByRole }),
    });
    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not approve clearance.');
    }
    return res.json();
  },

  async rejectClearance(
    id: string,
    rejectionReason: string,
    fileDecisions: ClearanceFileReviewDecision[],
    reviewedBy: string,
    reviewedByName: string,
    reviewedByRole: string,
    overallRemarks?: string
  ) {
    const res = await fetch(`/api/clearances/${id}/reject`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ rejectionReason, fileDecisions, overallRemarks, reviewedBy, reviewedByName, reviewedByRole }),
    });
    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not reject clearance.');
    }
    return res.json();
  },

  async addClearanceNote(clearanceId: string, content: string, authorId: string, authorName: string, noteType: 'remark' | 'followup' | 'validation' = 'remark') {
    const res = await fetch(`/api/clearances/${clearanceId}/notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content, authorId, authorName, noteType }),
    });
    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not add note.');
    }
    return res.json();
  },

  async getClearanceNotes(clearanceId: string) {
    const res = await fetch(`/api/clearances/${clearanceId}/notes`);
    if (!res.ok) {
      console.error('[clearanceService.getClearanceNotes]', await res.text());
      return [];
    }
    const { notes } = await res.json();
    return notes || [];
  },

  async deleteClearanceNote(clearanceId: string, noteId: string) {
    const res = await fetch(`/api/clearances/${clearanceId}/notes`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ noteId }),
    });
    if (!res.ok) {
      const { error } = await res.json();
      throw new Error(error ?? 'Could not delete note.');
    }
    return res.json();
  },

  async getNotifications(userId: string | number, unreadOnly: boolean = false) {
    if (userId == null || !String(userId).trim()) {
      return [];
    }

    const url = `/api/notifications?userId=${userId}&unreadOnly=${unreadOnly}`;
    const res = await fetch(url);
    if (!res.ok) {
      console.warn('[clearanceService.getNotifications]', await res.text());
      return [];
    }
    const { notifications } = await res.json();
    return notifications || [];
  },

  async markNotificationAsRead(notificationId: string) {
    const res = await fetch('/api/notifications', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notificationId, markAsRead: true }),
    });
    if (!res.ok) {
      console.error('[clearanceService.markNotificationAsRead]', await res.text());
      return null;
    }
    return res.json();
  },

  async markAllNotificationsAsRead(userId: string | number) {
    if (userId == null || !String(userId).trim()) {
      return null;
    }

    const res = await fetch('/api/notifications', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId, markAsRead: true }),
    });
    if (!res.ok) {
      console.error('[clearanceService.markAllNotificationsAsRead]', await res.text());
      return null;
    }
    return res.json();
  },

  async deleteNotification(notificationId: string, userId: string | number) {
    const res = await fetch('/api/notifications', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ notificationId, userId }),
    });
    if (!res.ok) {
      console.error('[clearanceService.deleteNotification]', await res.text());
      throw new Error('Could not delete notification.');
    }
    return res.json();
  },
};
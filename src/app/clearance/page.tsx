'use client';

import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { useSearchParams } from 'next/navigation';
import Link from 'next/link';
import { clearanceService } from '@/services/clearanceService';
import { Clearance, ClearanceCategory } from '@/types/clearance';
import { Faculty } from '@/types/faculty';
import { facultyService } from '@/services/facultyService';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import { UploadCloud, CheckCircle2, AlertTriangle, FileText, Loader2, Search, Check, X, Users, ClipboardCheck, ShieldCheck, MessageSquare, Trash2, Printer, Download } from 'lucide-react';
import { FACULTY_REQUIRED_OFFICES, hasApprovedOtherOfficeClearances, isHumanResourcesOffice } from '@/lib/clearanceOffices';
import { getClearanceOfficeIdForRole, isApprovalOfficer, getClearancePageInfo, getRequiredOfficeForOfficer } from '@/lib/roleConfig';
import { StoredUser, normalize } from '@/lib/stringUtils';
import { toast } from '@/lib/toast';
import { PopupDialog } from '@/components/ui/popup-dialog';
import { academicTermService } from '@/services/academicTermService';
import { semesterLabel } from '@/lib/academicTermRules';
import { ClearanceRequirementsPanel } from '@/components/ClearanceRequirementsPanel';
import { AcademicClearanceForm, ClearanceFormRow } from '@/components/AcademicClearanceForm';
import { FileDecisionChecklist } from '@/components/clearance/FileDecisionChecklist';
import {
  createClearanceReviewFiles,
  getClearanceDecisionSummary,
  validateClearanceFileDecision,
} from '@/lib/clearanceReview';
import type { ClearanceFileReviewDecision } from '@/types/clearance';

type FacultyStepRecord = Clearance & {
  _isRequiredPlaceholder?: boolean;
};

type AdminFacultyProgress = {
  id: string;
  name: string;
  department: string;
  records: Clearance[];
  submitted: number;
  approved: number;
  rejected: number;
  completion: number;
};

type ClearanceStatusFilter = 'all' | 'approved' | 'rejected' | 'pending';
type DecisionConfirmation = {
  record: Clearance;
  status: 'approved' | 'rejected';
  fileDecisions: ClearanceFileReviewDecision[];
  overallRemarks: string;
};

function matchesClearanceFilters(record: Clearance, yearFilter: string, statusFilter: ClearanceStatusFilter) {
  const matchesYear = yearFilter === 'all' || record.submissionDate?.startsWith(yearFilter) === true;
  const normalizedStatus = record.status === 'submitted' ? 'pending' : record.status;
  const matchesStatus = statusFilter === 'all' || normalizedStatus === statusFilter;
  return matchesYear && matchesStatus;
}

export default function ClearancePage() {
  const searchParams = useSearchParams();
  const [records, setRecords] = useState<Clearance[]>([]);
  const [offices, setOffices] = useState<{ id: string; name: string }[]>([]);
  const [requirements, setRequirements] = useState<ClearanceCategory[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchTerm, setSearchTerm] = useState('');
  const [yearFilter, setYearFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState<ClearanceStatusFilter>('all');
  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);
  const [currentUser, setCurrentUser] = useState<StoredUser | null>(null);
  const [facultyMembers, setFacultyMembers] = useState<Faculty[]>([]);
  const [docName, setDocName] = useState('Safety Training Certificate');
  const [uploadError, setUploadError] = useState('');
  const [remarkRecord, setRemarkRecord] = useState<Clearance | null>(null);
  const [selectedRecord, setSelectedRecord] = useState<Clearance | null>(null);
  const [fileDecisions, setFileDecisions] = useState<Record<string, ClearanceFileReviewDecision>>({});
  const [fileRemarkErrors, setFileRemarkErrors] = useState<Record<string, string>>({});
  const [overallRemarks, setOverallRemarks] = useState('');
  const [decisionConfirmation, setDecisionConfirmation] = useState<DecisionConfirmation | null>(null);
  const [reuploadTarget, setReuploadTarget] = useState<{ recordId: string; fileId: string } | null>(null);
  const [reuploadingFileId, setReuploadingFileId] = useState<string | null>(null);
  const reuploadInputRef = useRef<HTMLInputElement>(null);
  const [selectedFaculty, setSelectedFaculty] = useState<AdminFacultyProgress | null>(null);
  const [isPrintPreviewOpen, setIsPrintPreviewOpen] = useState(false);
  const [shouldPrintAfterPreviewClose, setShouldPrintAfterPreviewClose] = useState(false);
  // The active academic term names the clearance period; today's date is only the fallback
  // (no active term, or the request failed).
  const [academicYear, setAcademicYear] = useState(() => {
    const today = new Date();
    const startYear = today.getMonth() >= 5 ? today.getFullYear() : today.getFullYear() - 1;
    return `${startYear}-${startYear + 1}`;
  });
  const [semester, setSemester] = useState(() => (new Date().getMonth() >= 5 ? '1st Semester' : '2nd Semester'));
  useEffect(() => {
    let cancelled = false;
    academicTermService.getActive()
      .then((term) => {
        if (cancelled || !term) return;
        setAcademicYear(term.academicYear);
        setSemester(semesterLabel(term.semester));
      })
      .catch(() => undefined);
    return () => { cancelled = true; };
  }, []);
  const [remarkText, setRemarkText] = useState('');
  const [remarkSaving, setRemarkSaving] = useState(false);
  const [deleteReminder, setDeleteReminder] = useState<{ record: Clearance; noteId: string } | null>(null);
  const requestedDocumentId = searchParams.get('documentId');

  const isFacultyUser =
    currentUser?.role === 'faculty' || currentUser?.role === 'program_chair';
  const isApprovalOfficer_ = isApprovalOfficer(currentUser?.role);
  const canReviewFaculty = isApprovalOfficer_;

  const officeIdMap = useMemo(() => {
    const map = new Map<string, string>();
    offices.forEach((office) => {
      if (office?.name && office?.id) {
        map.set(normalize(office.name), String(office.id));
      }
    });
    return map;
  }, [offices]);

  const getRequirementsForRecord = (record: Clearance) => {
    const officeId = record.officeId || officeIdMap.get(normalize(record.requiredDocument));
    return requirements.filter((requirement) => String(requirement.officeId) === String(officeId));
  };

  const getManagingOfficeName = (record?: Clearance | null) => {
    if (!record) return '';
    if (currentUser?.role === 'program_chair' || currentUser?.role === 'programchair') {
      return 'Program Chair';
    }
    if (isApprovalOfficer(currentUser?.role)) {
      return getRequiredOfficeForOfficer(currentUser?.role) ?? record.requiredDocument;
    }
    return record.requiredDocument;
  };

  const getRequirementsForOfficeName = (officeName: string) => {
    const office = offices.find((item) => normalize(item.name) === normalize(officeName));
    if (!office) {
      return requirements.filter((requirement) =>
        normalize(requirement.officeName || '') === normalize(officeName)
      );
    }
    return requirements.filter((requirement) =>
      String(requirement.officeId) === String(office.id)
      || normalize(requirement.officeName || '') === normalize(officeName)
    );
  };

  const getRequirementSubmissionStatus = (
    requirementId: string,
    facultyRecords: Clearance[]
  ) => {
    const officeRecord = facultyRecords.find((item) =>
      item.attachments?.some((attachment) => String(attachment.requirementId) === requirementId)
    );
    if (!officeRecord) return 'not submitted';
    const attachment = officeRecord.attachments?.find((item) =>
      String(item.requirementId) === requirementId
    );
    if (attachment?.reviewStatus === 'approved') return 'approved';
    if (attachment?.reviewStatus === 'rejected') return 'rejected';
    if (attachment?.reviewStatus === 'pending') return 'submitted';
    if (officeRecord.status === 'approved') return 'approved';
    if (officeRecord.status === 'rejected') return 'rejected';
    return 'submitted';
  };

  const getRequirementAttachment = (
    requirementId: string,
    facultyRecords: Clearance[]
  ) => facultyRecords
    .flatMap((item) => item.attachments ?? [])
    .find((attachment) => String(attachment.requirementId) === requirementId);

  const getCurrentReviewFiles = (record: Clearance) =>
    createClearanceReviewFiles(record, requirements).map((file) => ({
      ...file,
      ...fileDecisions[file.fileId],
    }));

  const selectedReviewFiles = selectedRecord ? getCurrentReviewFiles(selectedRecord) : [];
  const selectedDecisionSummary = getClearanceDecisionSummary(selectedReviewFiles);

  const openClearanceReview = useCallback((record: Clearance) => {
    const files = createClearanceReviewFiles(record, requirements);
    setFileDecisions(Object.fromEntries(files.map(({ fileId, status, remark }) => [
      fileId,
      { fileId, status, remark },
    ])));
    setFileRemarkErrors({});
    setOverallRemarks(record.additionalNotes || '');
    setSelectedRecord(record);
  }, [requirements]);

  const updateFileDecision = (fileId: string, status: 'pending' | 'approved' | 'rejected') => {
    setFileDecisions((current) => ({
      ...current,
      [fileId]: {
        ...(current[fileId] || { fileId, status: 'pending', remark: '' }),
        status,
        remark: status === 'rejected' ? current[fileId]?.remark || '' : '',
      },
    }));
    setFileRemarkErrors((current) => ({ ...current, [fileId]: '' }));
  };

  const updateFileRemark = (fileId: string, remark: string) => {
    setFileDecisions((current) => ({
      ...current,
      [fileId]: {
        ...(current[fileId] || { fileId, status: 'rejected', remark: '' }),
        remark,
      },
    }));
    if (remark.trim()) setFileRemarkErrors((current) => ({ ...current, [fileId]: '' }));
  };

  const getOfficeId = useCallback((role?: string): string | undefined => {
    const id = getClearanceOfficeIdForRole(role);
    return id === undefined ? undefined : String(id);
  }, []);

  const loadData = useCallback(async (userOrRole?: StoredUser | string) => {
    setLoading(true);
    let role: string | undefined;
    let user: StoredUser | undefined;

    if (typeof userOrRole === 'string') {
      role = userOrRole;
    } else if (userOrRole && typeof userOrRole === 'object') {
      role = userOrRole.role;
      user = userOrRole;
    }

    const officeId = isApprovalOfficer(role) ? getOfficeId(role) : undefined;
    let userId: string | undefined;

    if (!isApprovalOfficer(role) && role !== 'admin') {
      if (user?.supabase_id) {
        userId = user.supabase_id;
      } else if (user?.id) {
        userId = String(user.id);
      }
    }

    try {
      const data = await clearanceService.getClearances(userId, officeId, {
        actorId: user?.id ? String(user.id) : undefined,
        actorRole: role,
      });
      setRecords(data || []);
    } finally {
      setLoading(false);
    }
  }, [getOfficeId]);

  useEffect(() => {
    void Promise.all([clearanceService.getOffices(), clearanceService.getCategories()])
      .then(([officeData, categoryData]) => {
        if (Array.isArray(officeData)) setOffices(officeData);
        if (Array.isArray(categoryData)) setRequirements(categoryData as ClearanceCategory[]);
      })
      .catch((error) => {
        toast({
          title: 'Requirements unavailable',
          description: error instanceof Error ? error.message : 'Could not load office requirements.',
          type: 'error',
        });
      });
  }, []);

  useEffect(() => {
    if (!currentUser || (currentUser.role !== 'admin' && !canReviewFaculty && !isFacultyUser)) return;
    void facultyService.getFaculty().then(setFacultyMembers);
  }, [currentUser, canReviewFaculty, isFacultyUser]);

  useEffect(() => {
    if (!requestedDocumentId || records.length === 0) return;
    const requestedRecord = records.find((record) => record.id === requestedDocumentId);
    if (requestedRecord) openClearanceReview(requestedRecord);
  }, [records, requestedDocumentId, openClearanceReview]);

  useEffect(() => {
    const raw = localStorage.getItem('user');
    if (!raw) return;
    try {
      const user = JSON.parse(raw) as StoredUser;
      setCurrentUser(user);
      void loadData(user);
    } catch {
      // ignore
    }
  }, [loadData]);

  const handleUpload = async (event: { preventDefault: () => void }) => {
    event.preventDefault();
    setUploadError('');

    if (!currentUser) {
      setUploadError('Please sign in again.');
      return;
    }

    if (!docName.trim()) {
      setUploadError('Document name is required.');
      return;
    }

    const employeeId = currentUser.supabase_id ?? '';
    if (!employeeId) {
      setUploadError('Please sign in again.');
      return;
    }

    setUploading(true);
    try {
      await clearanceService.uploadDocument(employeeId, 0, docName.trim(), undefined, { name: currentUser.name ?? currentUser.full_name, role: currentUser.role });
      setIsUploadOpen(false);
      setDocName('Safety Training Certificate');
      void loadData(currentUser ?? undefined);
  toast({ title: 'Clearance Uploaded', description: 'Document uploaded for review.', type: 'success' });
    } catch (error) {
  const msg = error instanceof Error ? error.message : 'Upload failed. Please try again.';
  setUploadError(msg);
  toast({ title: 'Upload Failed', description: msg, type: 'error' });
    } finally {
      setUploading(false);
    }
  };

  const facultyStepRecords = useMemo<FacultyStepRecord[]>(() => {
    if (!currentUser || (currentUser.role !== 'faculty' && currentUser.role !== 'program_chair')) return [];

    const accountId = currentUser.id ? String(currentUser.id) : '';
    const accountName = normalize(currentUser.full_name || currentUser.name || '');

    const ownRecords = records.filter((record) => {
      const sameId = accountId !== '' && record.employeeId === accountId;
      const recordName = normalize(record.employeeName || '');
      const sameName =
        accountName !== '' &&
        (recordName === accountName || recordName.includes(accountName) || accountName.includes(recordName));
      return sameId || sameName;
    });

    return FACULTY_REQUIRED_OFFICES.map((office, index) => {
      for (const row of ownRecords) {
        if (normalize(row.requiredDocument || '') === normalize(office)) {
          return { ...row, _isRequiredPlaceholder: false };
        }
      }

      return {
        id: `required-${index}`,
        employeeId: accountId || 'N/A',
        employeeName: currentUser.full_name || currentUser.name || 'Faculty User',
        requiredDocument: office,
        status: 'pending' as const,
        _isRequiredPlaceholder: true,
      };
    });
  }, [currentUser, records]);

  const filtered = useMemo(() => {
    if (!currentUser) return [];
    const term = searchTerm.toLowerCase();
    if (isFacultyUser) {
      return facultyStepRecords.filter((row) =>
        ((row.requiredDocument ?? '').toLowerCase().includes(term) ||
        (row.employeeName ?? '').toLowerCase().includes(term)) &&
        matchesClearanceFilters(row, yearFilter, statusFilter)
      );
    }

    if (canReviewFaculty) {
      const officeRecords = records;

      const facultyMap = new Map<string, Clearance[]>();
      officeRecords.forEach((record) => {
        const id = record.employeeId;
        if (!facultyMap.has(id)) facultyMap.set(id, []);
        facultyMap.get(id)!.push(record);
      });

      return Array.from(facultyMap.values()).map((recs) => {
        const latest = recs[0];
        return {
          ...latest,
          requiredDocument: 'Clearance Request',
          _allRecords: recs,
        };
      }).filter((faculty) => {
        const matchesSearch = (faculty.employeeName ?? '').toLowerCase().includes(term);
        const matchesYear = yearFilter === 'all' || faculty._allRecords.some((record) => record.submissionDate?.startsWith(yearFilter));
        const matchesStatus = statusFilter === 'all'
          || (statusFilter === 'approved' && faculty._allRecords.some((record) => record.status === 'approved'))
          || (statusFilter === 'rejected' && faculty._allRecords.some((record) => record.status === 'rejected'))
          || (statusFilter === 'pending' && faculty._allRecords.some((record) => record.status === 'pending' || record.status === 'submitted'));
        return matchesSearch && matchesYear && matchesStatus;
      });
    }

    return records.filter((record) =>
      ((record.employeeName ?? '').toLowerCase().includes(term) ||
      (record.requiredDocument ?? '').toLowerCase().includes(term)) &&
      matchesClearanceFilters(record, yearFilter, statusFilter)
    );
  }, [records, searchTerm, currentUser, facultyStepRecords, isFacultyUser, canReviewFaculty, yearFilter, statusFilter]);

  const adminFacultyProgress = useMemo<AdminFacultyProgress[]>(() => {
    if (currentUser?.role !== 'admin') return [];

    const monitoredOffices = offices.length > 0
      ? offices.map((office) => office.name).filter(Boolean)
      : FACULTY_REQUIRED_OFFICES;

    const recordsByFaculty = new Map<string, Clearance[]>();
    records.forEach((record) => {
      const key = String(record.employeeId);
      const existing = recordsByFaculty.get(key) ?? [];
      existing.push(record);
      recordsByFaculty.set(key, existing);
    });

    const knownFaculty = facultyMembers.map((member) => ({
      id: String(member.id),
      name: member.fullName,
      department: member.department,
    }));
    const submittedFaculty = Array.from(recordsByFaculty.entries())
      .filter(([id]) => !knownFaculty.some((member) => member.id === id))
      .map(([id, memberRecords]) => ({
        id,
        name: memberRecords[0]?.employeeName || 'Unknown faculty',
        department: 'Unassigned',
      }));

    return [...knownFaculty, ...submittedFaculty].map((faculty) => {
      const memberRecords = recordsByFaculty.get(faculty.id) ?? [];
      const latestRecordForOffice = (office: string) =>
        memberRecords.find((record) => normalize(record.requiredDocument) === normalize(office));
      const approved = monitoredOffices.filter((office) =>
        latestRecordForOffice(office)?.status === 'approved'
      ).length;
      const submitted = monitoredOffices.filter((office) => {
        const latestRecord = latestRecordForOffice(office);
        return latestRecord !== undefined && latestRecord.status !== 'rejected';
      }).length;
      const rejected = monitoredOffices.filter((office) =>
        latestRecordForOffice(office)?.status === 'rejected'
      ).length;

      return {
        ...faculty,
        records: memberRecords,
        submitted,
        approved,
        rejected,
        completion: monitoredOffices.length > 0 ? Math.round((approved / monitoredOffices.length) * 100) : 0,
      };
    });
  }, [currentUser, facultyMembers, offices, records]);

  const adminOverview = useMemo(() => {
    const monitoredOffices = offices.length > 0
      ? offices.map((office) => office.name).filter(Boolean)
      : FACULTY_REQUIRED_OFFICES;
    const total = adminFacultyProgress.length * monitoredOffices.length;
    const submitted = adminFacultyProgress.reduce((sum, faculty) => sum + faculty.submitted, 0);
    const approved = adminFacultyProgress.reduce((sum, faculty) => sum + faculty.approved, 0);
    const rejected = adminFacultyProgress.reduce((sum, faculty) => sum + faculty.rejected, 0);
    const fullySubmittedFaculty = adminFacultyProgress.filter(
      (faculty) => faculty.submitted === monitoredOffices.length
    ).length;
    const officeProgress = monitoredOffices.map((office) => {
      const approvedForOffice = adminFacultyProgress.filter((faculty) =>
        faculty.records.find((record) => normalize(record.requiredDocument) === normalize(office))?.status === 'approved'
      ).length;
      return { office, approved: approvedForOffice, total: adminFacultyProgress.length };
    });

    return {
      faculty: adminFacultyProgress.length,
      fullySubmittedFaculty,
      incompleteFaculty: adminFacultyProgress.length - fullySubmittedFaculty,
      submitted,
      approved,
      rejected,
      total,
      submissionPercent: total ? Math.round((submitted / total) * 100) : 0,
      completionPercent: total ? Math.round((approved / total) * 100) : 0,
      officeProgress,
    };
  }, [adminFacultyProgress, offices]);

  const facultyProgress = useMemo(() => {
    if (!isFacultyUser || facultyStepRecords.length === 0) return null;

    const approved = facultyStepRecords.filter((record) => record.status === 'approved').length;
    const submitted = facultyStepRecords.filter((record) => record.status === 'submitted').length;
    const rejected = facultyStepRecords.filter((record) => record.status === 'rejected').length;
    const pending = facultyStepRecords.filter((record) => !record._isRequiredPlaceholder && record.status === 'pending').length;
    const completion = Math.round((approved / facultyStepRecords.length) * 100);
    const submittedCount = facultyStepRecords.filter((record) => !record._isRequiredPlaceholder && record.status !== 'rejected').length;
    const submissionCompletion = Math.round((submittedCount / facultyStepRecords.length) * 100);
    const rejectedOffice = facultyStepRecords.find((record) => record.status === 'rejected')?.requiredDocument;
    const nextUnsubmittedOffice = facultyStepRecords.find((record) => record._isRequiredPlaceholder)?.requiredDocument;

    let stage = 'Ready to submit';
    let nextStep = nextUnsubmittedOffice
      ? `Submit your clearance to ${nextUnsubmittedOffice}.`
      : 'Submit each required clearance to begin the review process.';

    if (approved === facultyStepRecords.length) {
      stage = 'Clearance complete';
      nextStep = 'All required clearances are approved. No further action is needed.';
    } else if (rejectedOffice) {
      stage = 'Action required';
      nextStep = `Resubmit your clearance to ${rejectedOffice} and review the rejection reason below.`;
    } else if (submittedCount === facultyStepRecords.length) {
      stage = 'Awaiting office review';
      nextStep = 'All required clearances are submitted. Follow up with offices that still show as pending.';
    } else if (submittedCount > 0) {
      stage = 'Submission in progress';
      nextStep = nextUnsubmittedOffice
        ? `Submit your clearance to ${nextUnsubmittedOffice}; the other submissions are already in review.`
        : 'Complete the remaining clearance submissions.';
    }

    return {
      approved,
      submitted,
      rejected,
      pending,
      total: facultyStepRecords.length,
      completion,
      submittedCount,
      submissionCompletion,
      stage,
      nextStep,
    };
  }, [facultyStepRecords, isFacultyUser]);

  const clearanceYears = useMemo(() => {
    const years = new Set(
      records
        .map((record) => record.submissionDate?.slice(0, 4))
        .filter((year): year is string => Boolean(year && /^\d{4}$/.test(year)))
    );
    return Array.from(years).sort((a, b) => Number(b) - Number(a));
  }, [records]);

  const saveDecision = async (
    record: Clearance,
    decision: 'approved' | 'rejected',
    review: { fileDecisions: ClearanceFileReviewDecision[]; overallRemarks: string }
  ) => {
    if (!currentUser) return;
    // reviewed_by is an integer column (matches users.user_id), not a uuid,
    // so always send the numeric id here — never supabase_id.
    const reviewerId = currentUser.id != null ? String(currentUser.id) : undefined;

    setActionLoadingId(record.id);
    try {
      await clearanceService.updateStatus(
        record.id,
        decision,
        undefined,
        reviewerId,
        currentUser.full_name,
        currentUser.role,
        review
      );
      await loadData(currentUser);
      const toastType = decision === 'approved' ? 'success' : 'error';
      toast({ title: 'Decision Saved', description: `Record ${decision}.`, type: toastType });
    } catch (err) {
      toast({ title: 'Decision Failed', description: err instanceof Error ? err.message : 'Could not update status.', type: 'error' });
    } finally {
      setActionLoadingId(null);
    }
  };

  const requestFinalDecision = (decision: 'approved' | 'rejected') => {
    if (!selectedRecord) return;
    const files = getCurrentReviewFiles(selectedRecord).map(({ fileId, status, remark }) => ({
      fileId,
      status,
      remark,
    }));
    const validationError = validateClearanceFileDecision(decision, files);
    if (validationError) {
      const errors = decision === 'rejected'
        ? Object.fromEntries(files
          .filter((file) => file.status === 'rejected' && !file.remark.trim())
          .map((file) => [file.fileId, 'Add a remark before rejecting this file.']))
        : {};
      setFileRemarkErrors(errors);
      return;
    }

    setFileRemarkErrors({});
    setDecisionConfirmation({
      record: selectedRecord,
      status: decision,
      fileDecisions: files,
      overallRemarks,
    });
  };

  const confirmFinalDecision = async () => {
    if (!decisionConfirmation) return;
    const confirmation = decisionConfirmation;
    setDecisionConfirmation(null);
    setSelectedRecord(null);
    await saveDecision(confirmation.record, confirmation.status, {
      fileDecisions: confirmation.fileDecisions,
      overallRemarks: confirmation.overallRemarks,
    });
  };

  const handleAddRemark = async () => {
    if (!currentUser || !remarkRecord?.id || !remarkText.trim()) return;

    setRemarkSaving(true);
    try {
      await clearanceService.addClearanceNote(
        remarkRecord.id,
        remarkText.trim(),
        String(currentUser.id),
        currentUser.full_name || currentUser.name || 'Approval officer',
        'remark'
      );
      setRemarkRecord(null);
      setRemarkText('');
      await loadData(currentUser);
      toast({ title: 'Office remark sent', description: 'The faculty member was notified of the office remark.', type: 'success' });
    } catch (err) {
      toast({ title: 'Remark failed', description: err instanceof Error ? err.message : 'Could not send the remark.', type: 'error' });
    } finally {
      setRemarkSaving(false);
    }
  };

  const deleteReminderNote = async () => {
    if (!deleteReminder) return;
    try {
      await clearanceService.deleteClearanceNote(deleteReminder.record.id, deleteReminder.noteId);
      setDeleteReminder(null);
      setSelectedRecord((record) => record ? { ...record, notes: record.notes?.filter((note) => note.id !== deleteReminder.noteId) } : record);
      await loadData(currentUser ?? undefined);
      toast({ title: 'Office remark deleted', description: 'The office remark was removed.', type: 'success' });
    } catch (err) {
      toast({ title: 'Delete failed', description: err instanceof Error ? err.message : 'Could not delete the office remark.', type: 'error' });
    }
  };

  const handleOpenFile = async (filePath: string, filename: string) => {
    try {
      if (/^https?:\/\//i.test(filePath)) {
        window.open(filePath, '_blank', 'noopener,noreferrer');
        return;
      }
      const url = await clearanceService.getFileUrl(filePath);
      window.open(url, '_blank', 'noopener,noreferrer');
    } catch (error) {
      toast({ title: 'Document unavailable', description: `${filename}: ${error instanceof Error ? error.message : 'Could not open the document.'}`, type: 'error' });
    }
  };

  const handleRejectedFileReupload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    const target = reuploadTarget;
    event.target.value = '';
    if (!file || !target) return;

    setReuploadingFileId(target.fileId);
    try {
      const replacement = await clearanceService.replaceFile(target.recordId, target.fileId, file);
      const updateRecord = (record: Clearance) => {
        if (record.id !== target.recordId) return record;
        if (target.fileId === 'primary') {
          return {
            ...record,
            originalFilename: replacement.originalFilename,
            filePath: replacement.filePath,
            fileReviewStatus: 'pending' as const,
            fileReviewRemark: undefined,
            status: 'pending' as const,
            rejectionReason: undefined,
            validationWarning: undefined,
          };
        }

        return {
          ...record,
          attachments: record.attachments?.map((attachment) => attachment.id === target.fileId
            ? {
              ...attachment,
              originalFilename: replacement.originalFilename,
              filePath: replacement.filePath,
              reviewStatus: 'pending' as const,
              reviewRemark: undefined,
            }
            : attachment),
          status: 'pending' as const,
          rejectionReason: undefined,
          validationWarning: undefined,
        };
      };

      setRecords((current) => current.map(updateRecord));
      setSelectedRecord((current) => current ? updateRecord(current) : current);
      toast({
        title: 'File resubmitted',
        description: 'This file is pending review. Other file decisions were left unchanged.',
        type: 'success',
      });
    } catch (error) {
      toast({
        title: 'Re-upload failed',
        description: error instanceof Error ? error.message : 'Could not replace the rejected file.',
        type: 'error',
      });
    } finally {
      setReuploadingFileId(null);
      setReuploadTarget(null);
    }
  };

  const requestRejectedFileReupload = (recordId: string, fileId: string) => {
    setReuploadTarget({ recordId, fileId });
    reuploadInputRef.current?.click();
  };

  const handlePrintClearance = () => {
    setIsPrintPreviewOpen(true);
  };

  const handlePrintConfirmed = () => {
    setShouldPrintAfterPreviewClose(true);
    setIsPrintPreviewOpen(false);
  };

  useEffect(() => {
    if (!shouldPrintAfterPreviewClose || isPrintPreviewOpen) return;

    let cancelled = false;
    const frameId = window.requestAnimationFrame(() => {
      const masthead = document.querySelector<HTMLImageElement>('.printable-clearance-content img');
      const print = () => {
        if (cancelled) return;
        window.print();
        setShouldPrintAfterPreviewClose(false);
      };

      if (!masthead || masthead.complete) {
        print();
        return;
      }

      masthead.addEventListener('load', print, { once: true });
      masthead.addEventListener('error', print, { once: true });
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(frameId);
    };
  }, [shouldPrintAfterPreviewClose, isPrintPreviewOpen]);

  const { title: pageTitle, subtitle: pageSubtitle } = getClearancePageInfo(currentUser?.role);
  const facultyDepartment = currentUser?.department || facultyMembers.find((member) => String(member.id) === String(currentUser?.id))?.department || 'Department not assigned';

  const getStatusClass = (status: Clearance['status']) => {
    if (status === 'approved') return 'bg-emerald-100 text-emerald-800';
    if (status === 'pending' || status === 'submitted') return 'bg-amber-100 text-amber-800';
    if (status === 'rejected') return 'bg-rose-100 text-rose-800';
    return 'bg-slate-100 text-slate-800';
  };

  const getStatusLabel = (status: Clearance['status']) => status === 'submitted' ? 'pending' : status;

  const formatRemarkDate = (value: string) => {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    return date.toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  };

  const downloadFacultyClearanceSummary = (faculty: AdminFacultyProgress) => {
    const monitoredOffices = offices.length > 0
      ? offices
      : FACULTY_REQUIRED_OFFICES.map((name, index) => ({ id: String(index + 1), name }));

    const escapeCsv = (value: string | null | undefined) =>
      `"${String(value ?? '').replaceAll('"', '""')}"`;
    const rows: string[] = [];
    monitoredOffices.forEach((office) => {
      const record = faculty.records.find((item) =>
        normalize(item.requiredDocument) === normalize(office.name)
      );
      const officeRequirements = requirements.filter((requirement) =>
        String(requirement.officeId) === String(office.id)
        || normalize(requirement.officeName || '') === normalize(office.name)
      );
      const filename = record?.originalFilename
        || record?.attachments?.map((attachment) => attachment.originalFilename).join(', ')
        || '';

      if (officeRequirements.length > 0) {
        officeRequirements.forEach((requirement) => {
          const facultyRequirementStatus = getRequirementSubmissionStatus(String(requirement.id), faculty.records);
          const requirementAttachment = faculty.records
            .flatMap((item) => item.attachments ?? [])
            .find((attachment) => String(attachment.requirementId) === String(requirement.id));
          rows.push([
            faculty.name,
            faculty.department,
            office.name,
            requirement.name,
            facultyRequirementStatus,
            requirementAttachment?.originalFilename || filename,
          ].map(escapeCsv).join(','));
        });
      } else {
        rows.push([
          faculty.name,
          faculty.department,
          office.name,
          'No requirement configured',
          'not submitted',
          filename,
        ].map(escapeCsv).join(','));
      }
    });

    const csv = [
      ['Faculty', 'Department', 'Office / Department', 'Requirement', 'Status', 'Submitted File'].map(escapeCsv).join(','),
      ...rows,
    ].join('\n');
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `${faculty.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase()}-clearance-summary.csv`;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
  };

  const clearanceFormRows: ClearanceFormRow[] = facultyStepRecords.map((record) => ({
    signature: record._isRequiredPlaceholder ? '' : getStatusLabel(record.status),
    date: record.reviewedAt || record.submissionDate || '',
    remarks: record.rejectionReason || (record.status === 'approved' ? 'Approved' : record._isRequiredPlaceholder ? '' : 'Pending review'),
  }));

  const clearanceFormProps = {
    academicYear,
    semester,
    name: currentUser?.full_name || currentUser?.name || 'Faculty User',
    position: currentUser?.role === 'program_chair' ? 'Program Chair' : 'Faculty',
    department: facultyDepartment,
    date: new Date().toLocaleDateString(),
    status: currentUser?.statusOfAppointment,
    rows: clearanceFormRows,
    logoSrc: '/masthead.jpg',
  } satisfies React.ComponentProps<typeof AcademicClearanceForm>;

  let tableRows: React.ReactNode;
  const tableColumnCount = currentUser?.role === 'admin' ? 4 : 3;
  const adminRows = currentUser?.role === 'admin'
    ? adminFacultyProgress.filter((faculty) => {
      const matchesSearch = faculty.name.toLowerCase().includes(searchTerm.toLowerCase()) || faculty.department.toLowerCase().includes(searchTerm.toLowerCase());
      const matchesYear = yearFilter === 'all' || faculty.records.some((record) => record.submissionDate?.startsWith(yearFilter));
      const matchesStatus = statusFilter === 'all'
        || (statusFilter === 'approved' && faculty.completion === 100)
        || (statusFilter === 'rejected' && faculty.rejected > 0)
        || (statusFilter === 'pending' && faculty.completion < 100 && faculty.rejected === 0);
      return matchesSearch && matchesYear && matchesStatus;
    })
    : [];
  const hasNoRows = currentUser?.role === 'admin' ? adminRows.length === 0 : filtered.length === 0;
  const monitoredOfficeCount = offices.length > 0 ? offices.length : FACULTY_REQUIRED_OFFICES.length;
  if (loading) {
    tableRows = (
      <TableRow>
        <TableCell colSpan={tableColumnCount} className="text-center py-10 text-slate-500">
          <Loader2 className="h-6 w-6 animate-spin mx-auto mb-2 text-red-500" />
          Loading clearance data...
        </TableCell>
      </TableRow>
    );
  } else if (hasNoRows) {
    tableRows = (
      <TableRow>
        <TableCell colSpan={tableColumnCount} className="text-center py-10 text-slate-500">
          No documents found.
        </TableCell>
      </TableRow>
    );
  } else if (currentUser?.role === 'admin') {
    tableRows = adminRows.map((faculty) => {
      let statusLabel = 'In progress';
      let statusClass = 'bg-amber-100 text-amber-800';
      if (faculty.rejected > 0) {
        statusLabel = 'Needs resubmission';
        statusClass = 'bg-rose-100 text-rose-800';
      } else if (faculty.completion === 100) {
        statusLabel = 'Complete';
        statusClass = 'bg-emerald-100 text-emerald-800';
      } else if (faculty.submitted === 0) {
        statusLabel = 'Not submitted';
      }

      return (
        <TableRow key={faculty.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setSelectedFaculty(faculty)}>
        <TableCell>
          <button type="button" className="text-left font-medium text-slate-800 underline-offset-4 hover:text-red-700 hover:underline" onClick={() => setSelectedFaculty(faculty)}>
            {faculty.name}
          </button>
          <div className="text-xs text-slate-500">{faculty.department || 'Department not assigned'}</div>
        </TableCell>
        <TableCell className="text-sm text-slate-600">{faculty.submitted} / {monitoredOfficeCount} submitted</TableCell>
        <TableCell>
          <div className="flex min-w-40 items-center gap-3">
            <Progress value={faculty.completion} className="h-2" indicatorClassName={faculty.completion === 100 ? 'bg-emerald-500' : 'bg-[#D4A017]'} />
            <span className="text-sm font-semibold text-slate-700">{faculty.completion}%</span>
          </div>
        </TableCell>
        <TableCell>
          <span className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${statusClass}`}>
            {statusLabel}
          </span>
        </TableCell>
        </TableRow>
      );
    });
  } else {
    tableRows = filtered.map((record: Clearance & { _hasRecord?: boolean; _isRequiredPlaceholder?: boolean }) => (
      <TableRow
        key={record.id}
        className={canReviewFaculty || isFacultyUser ? 'cursor-pointer hover:bg-slate-50' : ''}
        onClick={() => (canReviewFaculty || isFacultyUser) && openClearanceReview(record)}
      >
        <TableCell>
          <div className="flex items-start justify-between gap-4">
            <div className="text-sm font-medium flex items-center gap-2">
              <FileText className="h-4 w-4 text-slate-400" />
              {canReviewFaculty ? (
                <button type="button" className="text-left font-semibold text-slate-800 underline-offset-4 hover:text-red-700 hover:underline" onClick={() => openClearanceReview(record)}>
                  {record.employeeName}
                </button>
              ) : (
                <button type="button" className="text-left text-slate-800 underline-offset-4 hover:text-red-700 hover:underline" onClick={() => openClearanceReview(record)}>
                  {record.requiredDocument}
                </button>
              )}
            </div>

            {/* Delete removed from list view; kept in office detail page */}
          </div>
          {record.validationWarning && (
            <div className="text-xs text-rose-600 mt-1 flex items-center gap-1">
              <AlertTriangle className="h-3 w-3" /> Reason: {record.validationWarning}
            </div>
          )}
          {(record.filePath || record.attachments?.length) && (
            <p className="mt-1 text-xs text-slate-500">
              {(record.filePath ? 1 : 0) + (record.attachments?.length ?? 0)} document{(record.filePath ? 1 : 0) + (record.attachments?.length ?? 0) === 1 ? '' : 's'} uploaded
            </p>
          )}
          {isFacultyUser && getRequirementsForRecord(record).length > 0 && (
            <p className="mt-1 text-xs text-slate-500">
              {getRequirementsForRecord(record).length} office requirement{getRequirementsForRecord(record).length === 1 ? '' : 's'}
            </p>
          )}
          {record.notes?.length ? (
            <p className="mt-1 text-xs font-medium text-amber-700">
              {record.notes.length} office remark{record.notes.length === 1 ? '' : 's'}
            </p>
          ) : null}
        </TableCell>
        <TableCell className="text-sm text-slate-600">{record.submissionDate || 'Not submitted'}</TableCell>
        <TableCell>
          <span className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium capitalize ${getStatusClass(record.status)}`}>
            {record.status === 'approved' && <CheckCircle2 className="h-3 w-3" />}
            {getStatusLabel(record.status)}
          </span>
        </TableCell>
      </TableRow>
    ));
  }

  return (
    <>
    <div className="space-y-6 print:hidden">
      {!isFacultyUser && (
        <ClearanceRequirementsPanel user={currentUser} offices={offices} />
      )}

      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="space-y-2">
          <h1 className="text-3xl font-semibold tracking-tight text-slate-900">{pageTitle}</h1>
          <p className="text-slate-500">{pageSubtitle}</p>
        </div>

        {currentUser?.role !== 'admin' && !isFacultyUser && !isApprovalOfficer_ && (
          <Dialog open={isUploadOpen} onOpenChange={setIsUploadOpen}>
            <Button className="bg-red-600 hover:bg-red-700" onClick={() => setIsUploadOpen(true)}>
              <UploadCloud className="mr-2 h-4 w-4" /> Upload Document
            </Button>
            <DialogContent className="sm:max-w-lg">
              <DialogHeader>
                <DialogTitle>Submit Clearance Document</DialogTitle>
              </DialogHeader>
              <form onSubmit={handleUpload} className="space-y-4 pt-4">
                <div className="space-y-2">
                  <label htmlFor="clearance-doc-name" className="text-sm font-medium">Document Name</label>
                  <Input
                    id="clearance-doc-name"
                    value={docName}
                    onChange={(event) => {
                      setDocName(event.target.value);
                      if (uploadError) setUploadError('');
                    }}
                    required
                    aria-describedby="clearance-doc-name-help"
                  />
                  <p id="clearance-doc-name-help" className="text-xs text-slate-500">
                    Use the title shown on the clearance document so office staff can match it quickly.
                  </p>
                </div>
                {uploadError && <p className="text-sm text-rose-600">{uploadError}</p>}
                <div className="flex justify-end pt-4">
                  <Button type="submit" disabled={uploading}>
                    {uploading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Submit for Review
                  </Button>
                </div>
              </form>
            </DialogContent>
          </Dialog>
        )}

        {canReviewFaculty && (
          <Dialog open={Boolean(remarkRecord)} onOpenChange={(open) => !open && setRemarkRecord(null)}>
            <DialogContent className="sm:max-w-lg">
              <DialogHeader>
                <DialogTitle>Office remarks for {remarkRecord?.employeeName}</DialogTitle>
              </DialogHeader>
              <div className="space-y-4 pt-4">
                <p className="text-sm text-slate-500">
                  Add an office remark or follow-up for this clearance.
                </p>
                <textarea
                  className="min-h-28 w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-[#D4A017]/40"
                  value={remarkText}
                  onChange={(event) => setRemarkText(event.target.value)}
                  placeholder="Example: Submit the updated laboratory clearance certificate."
                  aria-label="Office remarks"
                />
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="outline" onClick={() => setRemarkRecord(null)}>Cancel</Button>
                  <Button type="button" onClick={() => void handleAddRemark()} disabled={remarkSaving || !remarkText.trim()}>
                    {remarkSaving && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    Save office remark
                  </Button>
                </div>
              </div>
            </DialogContent>
          </Dialog>
        )}

        <Dialog open={Boolean(selectedRecord)} onOpenChange={(open) => !open && setSelectedRecord(null)}>
          <DialogContent className="max-h-[90vh] max-w-[calc(100vw-2rem)] overflow-x-hidden overflow-y-auto sm:max-w-xl">
            <DialogHeader>
              <DialogTitle className="break-words">{selectedRecord?.requiredDocument}</DialogTitle>
              <DialogDescription>{selectedRecord?.employeeName}</DialogDescription>
            </DialogHeader>
            {selectedRecord && (
              <div className="space-y-5">
                <div className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4 text-sm sm:grid-cols-2">
                  <div><p className="text-xs text-slate-500">Status</p><span className={`mt-1 inline-flex rounded-full px-2.5 py-0.5 text-xs font-medium capitalize ${getStatusClass(selectedRecord.status)}`}>{getStatusLabel(selectedRecord.status)}</span></div>
                  <div><p className="text-xs text-slate-500">Submitted</p><p className="mt-1 font-medium text-slate-800">{selectedRecord.submissionDate || 'Not submitted'}</p></div>
                  {selectedRecord.reviewedBy && <div><p className="text-xs text-slate-500">Reviewed by</p><p className="mt-1 font-medium text-slate-800">{selectedRecord.reviewedBy}</p></div>}
                  {selectedRecord.reviewedAt && <div><p className="text-xs text-slate-500">Reviewed at</p><p className="mt-1 font-medium text-slate-800">{selectedRecord.reviewedAt}</p></div>}
                </div>

                {(selectedRecord.rejectionReason || selectedRecord.validationWarning) && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900">
                    <p className="font-semibold">Follow-up needed</p>
                    <p className="mt-1">{selectedRecord.rejectionReason || selectedRecord.validationWarning}</p>
                  </div>
                )}

                {isFacultyUser && selectedReviewFiles.some((file) => file.status === 'rejected') && (
                  <section className="space-y-3 rounded-lg border border-rose-200 bg-rose-50 p-4">
                    <div>
                      <h3 className="text-sm font-semibold text-rose-900">Rejected files to replace</h3>
                      <p className="mt-1 text-xs text-rose-800">Each rejected file needs to be re-uploaded separately.</p>
                    </div>
                    {selectedReviewFiles.filter((file) => file.status === 'rejected').map((file) => (
                      <div key={file.fileId} className="flex flex-col gap-3 rounded-md border border-rose-100 bg-white p-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-slate-900">{file.subject}</p>
                          <p className="truncate text-xs text-slate-600">{file.filename}</p>
                          <p className="mt-1 text-sm text-rose-800"><span className="font-medium">Checker&apos;s remark:</span> {file.remark || 'No remark provided.'}</p>
                        </div>
                        <Button
                          type="button"
                          variant="outline"
                          className="shrink-0"
                          disabled={reuploadingFileId === file.fileId}
                          onClick={() => requestRejectedFileReupload(selectedRecord.id, file.fileId)}
                        >
                          {reuploadingFileId === file.fileId
                            ? <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                            : <UploadCloud className="mr-2 h-4 w-4" />}
                          Re-upload file
                        </Button>
                      </div>
                    ))}
                  </section>
                )}

                {isFacultyUser && (() => {
                  const managingOfficeName = getManagingOfficeName(selectedRecord);
                  const officeRequirements = getRequirementsForOfficeName(managingOfficeName);
                  const facultyRecords = records.filter((item) =>
                    normalize(item.employeeName) === normalize(selectedRecord.employeeName)
                    || (selectedRecord.employeeId && item.employeeId === selectedRecord.employeeId)
                  );
                  const submittedCount = officeRequirements.filter((requirement) =>
                    getRequirementAttachment(String(requirement.id), facultyRecords)
                  ).length;
                  const officeRequirementIds = new Set(officeRequirements.map((requirement) => String(requirement.id)));
                  const otherAttachments = (selectedRecord.attachments ?? []).filter((attachment) =>
                    !attachment.requirementId || !officeRequirementIds.has(String(attachment.requirementId))
                  );
                  const primaryFilePath = selectedRecord.filePath;
                  const hasPrimaryFile = Boolean(primaryFilePath);
                  if (officeRequirements.length === 0 && !hasPrimaryFile && otherAttachments.length === 0) return null;

                  return (
                    <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
                      <div>
                        <h3 className="text-sm font-semibold text-amber-900">Submission checklist</h3>
                        {officeRequirements.length > 0 && (
                          <p className="mt-1 text-xs text-amber-800">
                            {submittedCount} of {officeRequirements.length} requirements submitted for {managingOfficeName}
                          </p>
                        )}
                      </div>
                      <div className="mt-3 space-y-2">
                        {officeRequirements.map((requirement) => {
                          const requirementStatus = getRequirementSubmissionStatus(String(requirement.id), facultyRecords);
                          const requirementAttachment = getRequirementAttachment(String(requirement.id), facultyRecords);
                          return (
                            <div key={requirement.id} className="flex items-start justify-between gap-3 rounded-md border border-amber-100 bg-white px-3 py-3">
                              <div className="flex min-w-0 items-start gap-2">
                                <span aria-hidden="true" className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                  requirementAttachment ? 'border-emerald-600 bg-emerald-600 text-white' : 'border-slate-300 bg-white'
                                }`}>
                                  {requirementAttachment && <Check className="h-3 w-3" />}
                                </span>
                                <div className="min-w-0">
                                  <p className="text-sm font-medium text-slate-800">{requirement.name}</p>
                                  {requirement.description && (
                                    <p className="mt-0.5 text-xs text-slate-500">{requirement.description}</p>
                                  )}
                                  {requirementAttachment && (
                                    <Button
                                      type="button"
                                      variant="outline"
                                      size="sm"
                                      className="mt-2 max-w-full justify-start"
                                      onClick={() => void handleOpenFile(
                                        requirementAttachment.filePath,
                                        requirementAttachment.originalFilename
                                      )}
                                    >
                                      <FileText className="mr-2 h-3.5 w-3.5 shrink-0 text-red-600" />
                                      <span className="truncate">{requirementAttachment.originalFilename}</span>
                                    </Button>
                                  )}
                                </div>
                              </div>
                              <span className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium capitalize ${
                                requirementStatus === 'approved'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : requirementStatus === 'rejected'
                                    ? 'bg-rose-100 text-rose-800'
                                    : requirementStatus === 'submitted'
                                      ? 'bg-amber-100 text-amber-800'
                                      : 'bg-slate-100 text-slate-600'
                              }`}>
                                {requirementStatus === 'approved'
                                  ? 'Cleared'
                                  : requirementStatus === 'submitted'
                                    ? 'Submitted'
                                    : requirementStatus === 'rejected'
                                      ? 'Rejected'
                                      : 'Not submitted'}
                              </span>
                            </div>
                          );
                        })}
                      </div>
                      {(hasPrimaryFile || otherAttachments.length > 0) && (
                        <div className="mt-4 border-t border-amber-200 pt-3">
                          <h4 className="text-xs font-semibold uppercase tracking-wide text-amber-900">Other files sent</h4>
                          <div className="mt-2 flex flex-wrap gap-2">
                            {primaryFilePath && (
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="max-w-full justify-start bg-white"
                                onClick={() => void handleOpenFile(
                                  primaryFilePath,
                                  selectedRecord.originalFilename || 'Clearance document'
                                )}
                              >
                                <FileText className="mr-2 h-3.5 w-3.5 shrink-0 text-red-600" />
                                <span className="truncate">{selectedRecord.originalFilename || 'Clearance document'}</span>
                              </Button>
                            )}
                            {otherAttachments.map((attachment) => (
                              <Button
                                key={attachment.id}
                                type="button"
                                variant="outline"
                                size="sm"
                                className="max-w-full justify-start bg-white"
                                onClick={() => void handleOpenFile(attachment.filePath, attachment.originalFilename)}
                              >
                                <FileText className="mr-2 h-3.5 w-3.5 shrink-0 text-red-600" />
                                <span className="truncate">{attachment.originalFilename}</span>
                              </Button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })()}

                {canReviewFaculty && (
                  <section className="space-y-3 rounded-lg border border-slate-200 p-4">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">File-by-file decisions</h3>
                      <p className="mt-1 text-xs text-slate-500">Choose a decision for each submitted file. Rejected files require a remark.</p>
                    </div>
                    {selectedReviewFiles.length > 0 ? (
                      <FileDecisionChecklist
                        files={selectedReviewFiles}
                        remarkErrors={fileRemarkErrors}
                        disabled={selectedRecord.status === 'approved' || selectedRecord.status === 'rejected'}
                        onDecisionChange={updateFileDecision}
                        onRemarkChange={updateFileRemark}
                        onOpenFile={(filePath, filename) => void handleOpenFile(filePath, filename)}
                      />
                    ) : (
                      <p className="rounded-md bg-slate-50 p-3 text-sm text-slate-600">No files have been submitted for review.</p>
                    )}
                    <div className="space-y-1">
                      <label htmlFor="clearance-overall-remarks" className="text-sm font-medium text-slate-700">Overall remarks (optional)</label>
                      <textarea
                        id="clearance-overall-remarks"
                        className="min-h-20 w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-red-600/40"
                        value={overallRemarks}
                        onChange={(event) => setOverallRemarks(event.target.value)}
                        disabled={selectedRecord.status === 'approved' || selectedRecord.status === 'rejected'}
                        placeholder="Optional notes about this clearance."
                      />
                    </div>
                  </section>
                )}

                <div className="min-w-0 space-y-2">
                  {isFacultyUser && (() => {
                    const officeId = officeIdMap.get(normalize(selectedRecord.requiredDocument));
                    const hrSubmissionBlocked = isHumanResourcesOffice(selectedRecord.requiredDocument)
                      && (selectedRecord.id.startsWith('required-') || selectedRecord.status === 'rejected')
                      && !hasApprovedOtherOfficeClearances(facultyStepRecords);
                    return officeId
                      ? hrSubmissionBlocked
                        ? <div className="text-sm text-slate-500">Wait for all other offices to approve</div>
                        : <div className="flex items-center justify-end"><Link href={`/clearance/upload/${officeId}`} className="text-sm font-medium text-red-700 hover:underline">{selectedRecord.filePath || selectedRecord.attachments?.length ? 'Manage files' : 'Upload file'}</Link></div>
                      : null;
                  })()}
                </div>

                <div className="space-y-2">
                  <h3 className="text-sm font-semibold text-slate-900">Remarks</h3>
                  {selectedRecord.notes?.length ? selectedRecord.notes.map((note) => <div key={note.id} className="flex items-start justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950"><div><p>{note.content}</p><p className="mt-1 text-xs text-amber-800">{note.author_name} · {formatRemarkDate(note.created_at)}</p></div>{canReviewFaculty && <Button type="button" size="icon-sm" variant="ghost" className="shrink-0 text-amber-800 hover:bg-amber-100" onClick={() => setDeleteReminder({ record: selectedRecord, noteId: note.id })} aria-label="Delete office remark"><Trash2 className="h-3.5 w-3.5" /></Button>}</div>) : <p className="text-sm text-slate-500">No remarks yet.</p>}
                </div>
              </div>
            )}
            {selectedRecord && (
              <DialogFooter className="flex-col items-stretch gap-3 sm:flex-row sm:items-center sm:justify-end">
                {canReviewFaculty && <Button type="button" variant="outline" onClick={() => { setRemarkRecord(selectedRecord); setRemarkText(''); setSelectedRecord(null); }}><MessageSquare className="mr-2 h-4 w-4" />Remarks</Button>}
                {canReviewFaculty && (
                  <div className="flex flex-wrap items-center justify-end gap-2">
                    <Button
                      type="button"
                      variant="destructive"
                      disabled={!selectedDecisionSummary.hasRejected || selectedRecord.status === 'approved' || selectedRecord.status === 'rejected' || actionLoadingId === selectedRecord.id}
                      onClick={() => requestFinalDecision('rejected')}
                    >
                      <X className="mr-2 h-4 w-4" />Reject
                    </Button>
                    <Button
                      type="button"
                      disabled={!selectedDecisionSummary.allApproved || selectedRecord.status === 'approved' || selectedRecord.status === 'rejected' || actionLoadingId === selectedRecord.id}
                      onClick={() => requestFinalDecision('approved')}
                    >
                      <Check className="mr-2 h-4 w-4" />Approve
                    </Button>
                    <span className="w-full text-right text-xs text-slate-500 sm:w-auto">
                      {selectedDecisionSummary.approvedCount} of {selectedDecisionSummary.total} files approved
                    </span>
                  </div>
                )}
              </DialogFooter>
            )}
          </DialogContent>
        </Dialog>

        <Dialog open={Boolean(decisionConfirmation)} onOpenChange={(open) => !open && setDecisionConfirmation(null)}>
          <DialogContent className="sm:max-w-md">
            <DialogHeader>
              <DialogTitle>
                Confirm {decisionConfirmation?.status === 'approved' ? 'approval' : 'rejection'}
              </DialogTitle>
              <DialogDescription>
                {decisionConfirmation?.status === 'approved'
                  ? 'All submitted files will be marked approved and this clearance will be finalized.'
                  : 'This clearance will be rejected. The faculty member will see each rejected file and its remark.'}
              </DialogDescription>
            </DialogHeader>
            {decisionConfirmation?.status === 'rejected' && (
              <div className="rounded-md bg-rose-50 p-3 text-sm text-rose-900">
                <p className="font-medium">Rejected files</p>
                <ul className="mt-1 list-disc pl-5">
                  {decisionConfirmation.fileDecisions
                    .filter((file) => file.status === 'rejected')
                    .map((file) => (
                      <li key={file.fileId}>
                        {(() => {
                          const reviewFile = createClearanceReviewFiles(decisionConfirmation.record, requirements)
                            .find((item) => item.fileId === file.fileId);
                          return reviewFile
                            ? `${reviewFile.subject} - ${reviewFile.filename}`
                            : 'Submitted file';
                        })()}
                      </li>
                    ))}
                </ul>
              </div>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setDecisionConfirmation(null)}>Cancel</Button>
              <Button
                type="button"
                variant={decisionConfirmation?.status === 'rejected' ? 'destructive' : 'default'}
                disabled={!decisionConfirmation || actionLoadingId === decisionConfirmation.record.id}
                onClick={() => void confirmFinalDecision()}
              >
                {decisionConfirmation?.status === 'approved' ? 'Confirm approval' : 'Confirm rejection'}
              </Button>
            </div>
          </DialogContent>
        </Dialog>

        <Dialog open={Boolean(selectedFaculty)} onOpenChange={(open) => !open && setSelectedFaculty(null)}>
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-2xl">
            <DialogHeader>
              <DialogTitle>{selectedFaculty?.name}</DialogTitle>
              <DialogDescription>{selectedFaculty?.department || 'Department not assigned'} · {selectedFaculty?.approved} of {monitoredOfficeCount} offices approved</DialogDescription>
            </DialogHeader>
            {selectedFaculty && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <p className="text-xs text-slate-500">Submitted</p>
                    <p className="mt-1 text-xl font-semibold text-slate-900">{selectedFaculty.submitted}</p>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                    <p className="text-xs text-slate-500">Not submitted</p>
                    <p className="mt-1 text-xl font-semibold text-slate-900">{Math.max(monitoredOfficeCount - selectedFaculty.submitted, 0)}</p>
                  </div>
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                    <p className="text-xs text-emerald-700">Approved</p>
                    <p className="mt-1 text-xl font-semibold text-emerald-800">{selectedFaculty.approved}</p>
                  </div>
                  <div className="rounded-lg border border-rose-200 bg-rose-50 p-3">
                    <p className="text-xs text-rose-700">Rejected</p>
                    <p className="mt-1 text-xl font-semibold text-rose-800">{selectedFaculty.rejected}</p>
                  </div>
                </div>

                <div>
                  <div className="mb-2 flex items-center justify-between gap-3">
                    <h3 className="text-sm font-semibold text-slate-900">Office submission checklist</h3>
                    <Button type="button" size="sm" variant="outline" onClick={() => downloadFacultyClearanceSummary(selectedFaculty)}>
                      <Download className="mr-2 h-4 w-4" />
                      Download report
                    </Button>
                  </div>
                  <div className="overflow-hidden rounded-lg border border-slate-200">
                    {(offices.length > 0 ? offices : FACULTY_REQUIRED_OFFICES.map((name, index) => ({ id: String(index + 1), name }))).map((office) => {
                      const record = selectedFaculty.records.find((item) =>
                        normalize(item.requiredDocument) === normalize(office.name)
                      );
                      const officeRequirements = requirements.filter((requirement) =>
                        String(requirement.officeId) === String(office.id)
                        || normalize(requirement.officeName || '') === normalize(office.name)
                      );
                      const status = record
                        ? record.status === 'approved' ? 'Complete' : getStatusLabel(record.status)
                        : 'not submitted';
                      const statusClass = record
                        ? getStatusClass(record.status)
                        : 'bg-slate-100 text-slate-600';

                      return (
                        <button
                          key={office.id}
                          type="button"
                          className="flex w-full items-center justify-between gap-3 border-b border-slate-100 p-3 text-left last:border-b-0 hover:bg-slate-50"
                          onClick={() => {
                            if (record) {
                              setSelectedFaculty(null);
                              openClearanceReview(record);
                            }
                          }}
                        >
                          <span className="min-w-0">
                            <span className="block font-medium text-slate-800">{office.name}</span>
                            <span className="text-xs text-slate-500">
                              {officeRequirements.length > 0
                                ? `${officeRequirements.length} requirement${officeRequirements.length === 1 ? '' : 's'}`
                                : 'No office requirements configured'}
                              {record?.originalFilename ? ` · ${record.originalFilename}` : ''}
                            </span>
                          </span>
                          <span className={`shrink-0 rounded-full px-2.5 py-1 text-xs font-medium capitalize ${statusClass}`}>
                            {status}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}
          </DialogContent>
        </Dialog>

        <Dialog open={isPrintPreviewOpen} onOpenChange={setIsPrintPreviewOpen}>
          <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-4xl print:hidden">
            <DialogHeader>
              <DialogTitle>Academic clearance preview</DialogTitle>
              <p className="text-sm text-slate-500">Review every office before printing the clearance form for Human Resources.</p>
            </DialogHeader>
            <div className="overflow-x-auto border border-slate-400 bg-slate-100 p-3 shadow-sm sm:p-5">
              <AcademicClearanceForm {...clearanceFormProps} />
            </div>
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setIsPrintPreviewOpen(false)}>Close preview</Button>
              <Button type="button" onClick={handlePrintConfirmed} disabled={facultyProgress?.completion !== 100} className="bg-slate-900 text-white hover:bg-slate-700">
                <Printer className="mr-2 h-4 w-4" />
                Print form
              </Button>
            </div>
          </DialogContent>
        </Dialog>
        <input
          ref={reuploadInputRef}
          type="file"
          className="hidden"
          accept=".pdf,.doc,.docx,.png,.jpg,.jpeg"
          onChange={handleRejectedFileReupload}
          aria-label="Select replacement file"
        />
      </div>

      {isFacultyUser && facultyProgress && (
        <Card className="border-slate-200 shadow-sm">
          <CardHeader className="space-y-2">
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <p className="text-[11px] font-semibold uppercase tracking-[0.24em] text-amber-700">Current stage</p>
                  <p className="mt-1 text-sm font-semibold text-amber-900">{facultyProgress.stage}</p>
                  <p className="mt-1 text-sm text-amber-900">{facultyProgress.nextStep}</p>
                </div>
                <Button type="button" onClick={handlePrintClearance} className="bg-slate-900 text-white hover:bg-slate-700">
                  <Printer className="mr-2 h-4 w-4" />
                  Preview clearance
                </Button>
              </div>
            </div>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-sm text-slate-500">Submission progress</p>
                <p className="text-3xl font-semibold tracking-[-0.02em] text-slate-900">{facultyProgress.submissionCompletion}%</p>
                <p className="text-sm text-slate-500">{facultyProgress.submittedCount} of {facultyProgress.total} submitted</p>
                <p className="mt-1 text-xs text-slate-500">Approval progress: {facultyProgress.approved} of {facultyProgress.total} approved</p>
              </div>
            </div>

            <Progress
              value={facultyProgress.submissionCompletion}
              className="h-2"
              indicatorClassName="bg-gradient-to-r from-[#0F172A] via-[#D4A017] to-emerald-600"
            />

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-emerald-700">Approved</p>
                <p className="mt-2 text-2xl font-semibold text-emerald-800">{facultyProgress.approved}</p>
              </div>
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-rose-700">Rejected</p>
                <p className="mt-2 text-2xl font-semibold text-rose-800">{facultyProgress.rejected}</p>
              </div>
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-amber-700">Pending</p>
                <p className="mt-2 text-2xl font-semibold text-amber-800">{facultyProgress.pending}</p>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {currentUser?.role === 'admin' && (
        <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-6">
            <Card><CardContent className="flex items-center gap-3 p-5"><Users className="h-8 w-8 text-slate-500" /><div><p className="text-sm text-slate-500">Faculty monitored</p><p className="text-2xl font-semibold text-slate-900">{adminOverview.faculty}</p></div></CardContent></Card>
            <Card><CardContent className="flex items-center gap-3 p-5"><ClipboardCheck className="h-8 w-8 text-emerald-600" /><div><p className="text-sm text-slate-500">Checklists fully submitted</p><p className="text-2xl font-semibold text-slate-900">{adminOverview.fullySubmittedFaculty}</p></div></CardContent></Card>
            <Card><CardContent className="flex items-center gap-3 p-5"><AlertTriangle className="h-8 w-8 text-amber-600" /><div><p className="text-sm text-slate-500">Checklists incomplete</p><p className="text-2xl font-semibold text-slate-900">{adminOverview.incompleteFaculty}</p></div></CardContent></Card>
            <Card><CardContent className="flex items-center gap-3 p-5"><ClipboardCheck className="h-8 w-8 text-[#D4A017]" /><div><p className="text-sm text-slate-500">Submission progress</p><p className="text-2xl font-semibold text-slate-900">{adminOverview.submissionPercent}%</p></div></CardContent></Card>
            <Card><CardContent className="flex items-center gap-3 p-5"><ShieldCheck className="h-8 w-8 text-emerald-600" /><div><p className="text-sm text-slate-500">Requirements completed</p><p className="text-2xl font-semibold text-slate-900">{adminOverview.completionPercent}%</p></div></CardContent></Card>
            <Card><CardContent className="flex items-center gap-3 p-5"><AlertTriangle className="h-8 w-8 text-rose-500" /><div><p className="text-sm text-slate-500">Needs resubmission</p><p className="text-2xl font-semibold text-slate-900">{adminOverview.rejected}</p></div></CardContent></Card>
          </div>
          <Card>
            <CardHeader><h2 className="text-lg font-semibold text-slate-900">Requirement coverage by approval office</h2><p className="text-sm text-slate-500">Approved faculty requirements out of the monitored faculty population.</p></CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {adminOverview.officeProgress.map((office) => (
                <div key={office.office} className="rounded-lg border border-slate-200 p-3">
                  <div className="mb-2 flex items-start justify-between gap-3"><span className="text-sm font-medium text-slate-700">{office.office}</span><span className="text-xs font-semibold text-slate-500">{office.approved}/{office.total}</span></div>
                  <Progress value={office.total ? (office.approved / office.total) * 100 : 0} className="h-2" indicatorClassName="bg-emerald-500" />
                </div>
              ))}
            </CardContent>
          </Card>
        </>
      )}

      <div className="bg-white rounded-xl shadow-sm border border-slate-200 overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-slate-100 p-4">
          <Search className="h-5 w-5 text-slate-400" />
          <Input
            placeholder="Search by faculty or department"
            className="max-w-sm border-0 px-0 focus-visible:ring-0"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
          />
          <label className="sr-only" htmlFor="clearance-year-filter">Filter by year</label>
          <select
            id="clearance-year-filter"
            className="h-9 rounded-md border border-slate-200 bg-white px-3 text-sm text-slate-700"
            value={yearFilter}
            onChange={(event) => setYearFilter(event.target.value)}
          >
            <option value="all">All years</option>
            {clearanceYears.map((year) => <option key={year} value={year}>{year}</option>)}
          </select>
          <label className="sr-only" htmlFor="clearance-status-filter">Filter by status</label>
          <select
            id="clearance-status-filter"
            className="h-9 rounded-md border border-slate-200 bg-white px-3 text-sm capitalize text-slate-700"
            value={statusFilter}
            onChange={(event) => setStatusFilter(event.target.value as ClearanceStatusFilter)}
          >
            <option value="all">All statuses</option>
            <option value="approved">Approved</option>
            <option value="rejected">Rejected</option>
            <option value="pending">Pending</option>
          </select>
        </div>

        <div className="max-h-128 overflow-y-auto">
          <Table>
            <TableHeader>
              <TableRow className="bg-slate-50">
                <TableHead>Faculty / Department</TableHead>
                {currentUser?.role === 'admin' ? (
                  <>
                    <TableHead>Submission progress</TableHead>
                    <TableHead>Completion</TableHead>
                    <TableHead>Status</TableHead>
                  </>
                ) : (
                  <>
                    <TableHead>Submission Date</TableHead>
                    <TableHead>Status</TableHead>
                  </>
                )}
              </TableRow>
            </TableHeader>
            <TableBody>
              {tableRows}
            </TableBody>
          </Table>
        </div>
      </div>
    </div>
    {isFacultyUser && (
      <section className="printable-clearance hidden print:block" aria-label="Printable faculty clearance">
        <AcademicClearanceForm {...clearanceFormProps} className="printable-clearance-content" />
      </section>
    )}
    <PopupDialog
      open={Boolean(deleteReminder)}
      onOpenChange={(open) => !open && setDeleteReminder(null)}
      title="Delete office remark?"
      description="This office remark will be removed from the clearance record."
      confirmLabel="Delete office remark"
      destructive
      onConfirm={() => void deleteReminderNote()}
    />
    </>
  );
}
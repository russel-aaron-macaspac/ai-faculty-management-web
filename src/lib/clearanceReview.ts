import type { Clearance, ClearanceCategory } from '@/types/clearance';

export type ClearanceFileStatus = 'pending' | 'approved' | 'rejected';

export interface ClearanceFileDecision {
  fileId: string;
  status: ClearanceFileStatus;
  remark: string;
}

export interface ClearanceReviewFile extends ClearanceFileDecision {
  subject: string;
  filename: string;
  filePath: string;
}

export function getOfficeClearanceLabel(officeName: string) {
  const label = officeName.trim();
  if (!label) return 'Clearance';
  return /clearance/i.test(label) ? label : `${label} Clearance`;
}

export function normalizeClearanceFileStatus(
  status: unknown,
  clearanceStatus: string
): ClearanceFileStatus {
  if (status === 'approved' || status === 'rejected' || status === 'pending') return status;
  return clearanceStatus === 'approved' ? 'approved' : 'pending';
}

export function createClearanceReviewFiles(
  record: Clearance,
  requirements: ClearanceCategory[]
): ClearanceReviewFile[] {
  const files: ClearanceReviewFile[] = [];
  const officeSubject = getOfficeClearanceLabel(record.requiredDocument);

  if (record.filePath) {
    files.push({
      fileId: 'primary',
      subject: officeSubject,
      filename: record.originalFilename || 'Submitted document',
      filePath: record.filePath,
      status: normalizeClearanceFileStatus(record.fileReviewStatus, record.status),
      remark: record.fileReviewRemark || '',
    });
  }

  for (const attachment of record.attachments ?? []) {
    const requirementName = requirements.find(
      (requirement) => String(requirement.id) === String(attachment.requirementId)
    )?.name;
    files.push({
      fileId: attachment.id,
      subject: requirementName || officeSubject,
      filename: attachment.originalFilename,
      filePath: attachment.filePath,
      status: normalizeClearanceFileStatus(attachment.reviewStatus, record.status),
      remark: attachment.reviewRemark || '',
    });
  }

  return files;
}

export function getClearanceDecisionSummary(files: ClearanceFileDecision[]) {
  const approvedCount = files.filter((file) => file.status === 'approved').length;
  const rejectedFiles = files.filter((file) => file.status === 'rejected');

  return {
    approvedCount,
    total: files.length,
    allApproved: files.length > 0 && approvedCount === files.length,
    hasRejected: rejectedFiles.length > 0,
    rejectedRemarksComplete: rejectedFiles.every((file) => file.remark.trim().length > 0),
  };
}

export function validateClearanceFileDecision(
  decision: 'approved' | 'rejected',
  files: ClearanceFileDecision[]
): string | null {
  const summary = getClearanceDecisionSummary(files);

  if (decision === 'approved' && !summary.allApproved) {
    return files.length === 0
      ? 'At least one submitted file is required for approval.'
      : 'Every submitted file must be approved.';
  }

  if (decision === 'rejected' && !summary.hasRejected) {
    return 'At least one file must be rejected.';
  }

  if (decision === 'rejected' && !summary.rejectedRemarksComplete) {
    return 'Every rejected file must include a remark.';
  }

  return null;
}

export function resetClearanceFileForReupload<T extends ClearanceFileDecision>(
  files: T[],
  targetFileId: string
): T[] {
  return files.map((file) =>
    file.fileId === targetFileId
      ? { ...file, status: 'pending', remark: '' }
      : file
  );
}

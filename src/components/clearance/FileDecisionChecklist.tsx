'use client';

import { Check, FileText, Minus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ClearanceFileStatus, ClearanceReviewFile } from '@/lib/clearanceReview';

interface FileDecisionChecklistProps {
  files: ClearanceReviewFile[];
  remarkErrors: Record<string, string>;
  disabled?: boolean;
  onDecisionChange: (fileId: string, status: ClearanceFileStatus) => void;
  onRemarkChange: (fileId: string, remark: string) => void;
  onOpenFile: (filePath: string, filename: string) => void;
}

export function FileDecisionChecklist({
  files,
  remarkErrors,
  disabled = false,
  onDecisionChange,
  onRemarkChange,
  onOpenFile,
}: Readonly<FileDecisionChecklistProps>) {
  return (
    <div className="space-y-3">
      {files.map((file) => {
        const remarkId = `file-remark-${file.fileId}`;
        const remarkErrorId = `${remarkId}-error`;
        const remarkError = remarkErrors[file.fileId];

        return (
          <div key={file.fileId} className="space-y-3 rounded-lg border border-slate-200 bg-white p-3">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-slate-900">{file.subject}</p>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="mt-1 flex max-w-full justify-start"
                  onClick={() => onOpenFile(file.filePath, file.filename)}
                  title={file.filename}
                >
                  <FileText className="mr-2 h-4 w-4 shrink-0 text-red-600" />
                  <span className="truncate">{file.filename}</span>
                </Button>
              </div>
              <div className="flex shrink-0 items-center gap-2">
                <div role="group" aria-label={`Decision for ${file.subject}`} className="flex items-center gap-1">
                  <Button
                    type="button"
                    size="icon-sm"
                    variant={file.status === 'approved' ? 'default' : 'outline'}
                    className={file.status === 'approved' ? 'bg-emerald-600 text-white hover:bg-emerald-700' : 'text-emerald-700'}
                    aria-label={`Mark ${file.subject} approved`}
                    aria-pressed={file.status === 'approved'}
                    disabled={disabled}
                    onClick={() => onDecisionChange(file.fileId, file.status === 'approved' ? 'pending' : 'approved')}
                  >
                    <Check className="h-4 w-4" />
                  </Button>
                  <Button
                    type="button"
                    size="icon-sm"
                    variant={file.status === 'rejected' ? 'destructive' : 'outline'}
                    aria-label={`Mark ${file.subject} rejected`}
                    aria-pressed={file.status === 'rejected'}
                    disabled={disabled}
                    onClick={() => onDecisionChange(file.fileId, file.status === 'rejected' ? 'pending' : 'rejected')}
                  >
                    <X className="h-4 w-4" />
                  </Button>
                </div>
                <span className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-xs font-medium ${
                  file.status === 'approved'
                    ? 'bg-emerald-100 text-emerald-800'
                    : file.status === 'rejected'
                      ? 'bg-rose-100 text-rose-800'
                      : 'bg-slate-100 text-slate-700'
                }`}>
                  {file.status === 'approved'
                    ? <><Check aria-hidden="true" className="h-3.5 w-3.5" />Approved</>
                    : file.status === 'rejected'
                      ? <><X aria-hidden="true" className="h-3.5 w-3.5" />Rejected</>
                      : <><Minus aria-hidden="true" className="h-3.5 w-3.5" />Pending</>}
                </span>
              </div>
            </div>
            {file.status === 'rejected' && (
              <div className="space-y-1">
                <label htmlFor={remarkId} className="text-sm font-medium text-slate-700">
                  Required remark for this rejected file
                </label>
                <textarea
                  id={remarkId}
                  className="min-h-20 w-full rounded-md border border-slate-200 px-3 py-2 text-sm outline-none focus-visible:ring-2 focus-visible:ring-red-600/40"
                  value={file.remark}
                  onChange={(event) => onRemarkChange(file.fileId, event.target.value)}
                  disabled={disabled}
                  aria-invalid={Boolean(remarkError)}
                  aria-describedby={remarkError ? remarkErrorId : undefined}
                  required
                />
                {remarkError && <p id={remarkErrorId} className="text-sm text-rose-600">{remarkError}</p>}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

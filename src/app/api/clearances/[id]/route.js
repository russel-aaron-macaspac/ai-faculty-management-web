import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { notifyAllUsers } from "@/lib/notifications";
import { validateClearanceFileDecision } from "@/lib/clearanceReview";
import { authorizeClearanceReviewer } from "@/lib/auth/clearanceReviewSession";

const SELECT_FIELDS = `
  document_id,
  status,
  submitted_at,
  rejection_reason,
  additional_notes,
  original_filename,
  file_path,
  file_review_status,
  file_review_remark,
  user:users!clearances_user_id_fkey (
    user_id,
    first_name,
    middle_name,
    last_name
  ),
  office:offices!clearance_documents_office_id_fkey (
    office_id,
    name
  )
`;

function formatRow(d) {
  const fullName = d.user
    ? [d.user.first_name, d.user.middle_name, d.user.last_name]
        .filter(Boolean)
        .join(" ")
    : "Unknown";

  return {
    id:                String(d.document_id),
    employeeId:        String(d.user?.user_id ?? ""),
    employeeName:      fullName,
    requiredDocument:  d.office?.name ?? "",
    officeId:          d.office?.office_id
                         ? String(d.office.office_id)
                         : undefined,
    status:            d.status ?? "pending",
    submissionDate:    d.submitted_at
                         ? d.submitted_at.split("T")[0]
                         : null,
    validationWarning: d.rejection_reason ?? null,
    originalFilename:  d.original_filename ?? null,
    filePath:          d.file_path ?? null,
    fileReviewStatus:  d.file_review_status ?? "pending",
    fileReviewRemark:  d.file_review_remark ?? null,
    additionalNotes:   d.additional_notes ?? null,
  };
}

function getAttachmentFilename(value) {
  if (typeof value !== "string" || !value.startsWith("requirement:")) return value || "Submitted file";
  const separatorIndex = value.indexOf("|");
  return separatorIndex < 0 ? value : value.slice(separatorIndex + 1);
}

export async function PATCH(request, { params }) {
  try {
    const supabase = createSupabaseAdminClient();
    const { id } = await params;
    const reviewerAuthorization = await authorizeClearanceReviewer(request, supabase, id);
    if (reviewerAuthorization.error) {
      return NextResponse.json(
        { error: reviewerAuthorization.error },
        { status: reviewerAuthorization.status }
      );
    }
    const reviewer = reviewerAuthorization;
    const body = await request.json();
    const {
      status,
      rejectionReason,
      fileDecisions,
      overallRemarks,
    } = body;
    let decisionFiles = [];
    let rejectedFiles = [];
    let rollbackFileReviews = null;

    if (!status) {
      return NextResponse.json(
        { error: "status is required" },
        { status: 400 }
      );
    }

    const validStatuses = ["approved", "rejected", "pending", "submitted"];
    if (!validStatuses.includes(status)) {
      return NextResponse.json(
        { error: "status must be approved, rejected, pending, or submitted" },
        { status: 400 }
      );
    }

    if (status === "rejected" && !rejectionReason) {
      if (!Array.isArray(fileDecisions)) {
        return NextResponse.json({ error: "File decisions are required" }, { status: 400 });
      }
    }

    if (status === "approved" || status === "rejected") {
      const { data: clearance, error: clearanceError } = await supabase
        .from("clearances")
        .select("document_id, original_filename, file_path, file_review_status, file_review_remark")
        .eq("document_id", id)
        .maybeSingle();

      if (clearanceError) {
        console.error("[CLEARANCES REVIEW LOOKUP ERROR]", clearanceError);
        return NextResponse.json({ error: "Could not load clearance files" }, { status: 500 });
      }
      if (!clearance) return NextResponse.json({ error: "Clearance not found" }, { status: 404 });

      const { data: attachments, error: attachmentsError } = await supabase
        .from("clearance_attachments")
        .select("attachment_id, original_filename, review_status, review_remark")
        .eq("clearance_id", id);

      if (attachmentsError) {
        console.error("[CLEARANCES REVIEW ATTACHMENTS ERROR]", attachmentsError);
        return NextResponse.json({ error: "Could not load clearance attachments" }, { status: 500 });
      }

      const actualFiles = [
        ...(clearance.file_path ? [{
          fileId: "primary",
          filename: clearance.original_filename || "Submitted document",
          previousStatus: clearance.file_review_status || "pending",
          previousRemark: clearance.file_review_remark || null,
        }] : []),
        ...(attachments || []).map((attachment) => ({
          fileId: String(attachment.attachment_id),
          filename: getAttachmentFilename(attachment.original_filename),
          previousStatus: attachment.review_status || "pending",
          previousRemark: attachment.review_remark || null,
        })),
      ];

      if (!Array.isArray(fileDecisions) || fileDecisions.length !== actualFiles.length) {
        return NextResponse.json({ error: "A decision is required for every submitted file" }, { status: 422 });
      }

      const expectedIds = new Set(actualFiles.map((file) => file.fileId));
      const receivedIds = fileDecisions.map((file) => String(file?.fileId ?? ""));
      if (
        fileDecisions.some((file) => !file || typeof file.fileId !== "string")
        ||
        new Set(receivedIds).size !== actualFiles.length
        || receivedIds.some((fileId) => !expectedIds.has(fileId))
      ) {
        return NextResponse.json({ error: "File decisions do not match the submitted files" }, { status: 422 });
      }
      if (fileDecisions.some((file) =>
        !["pending", "approved", "rejected"].includes(file.status)
        || (file.remark !== undefined && typeof file.remark !== "string")
      )) {
        return NextResponse.json({ error: "Each file decision must have a valid status and remark" }, { status: 422 });
      }

      decisionFiles = fileDecisions.map((file) => ({
        fileId: String(file.fileId),
        status: file.status,
        remark: typeof file.remark === "string" ? file.remark : "",
        filename: actualFiles.find((actualFile) => actualFile.fileId === String(file.fileId))?.filename || "Submitted file",
      }));
      const validationError = validateClearanceFileDecision(status, decisionFiles);
      if (validationError) return NextResponse.json({ error: validationError }, { status: 422 });

      rejectedFiles = decisionFiles.filter((file) => file.status === "rejected");
      const updatedFileIds = [];
      const restoreFileReviews = async () => {
        for (const fileId of updatedFileIds.reverse()) {
          const previous = actualFiles.find((file) => file.fileId === fileId);
          if (!previous) continue;
          const values = fileId === "primary"
            ? { file_review_status: previous.previousStatus, file_review_remark: previous.previousRemark }
            : { review_status: previous.previousStatus, review_remark: previous.previousRemark };
          const result = fileId === "primary"
            ? await supabase.from("clearances").update(values).eq("document_id", id)
            : await supabase.from("clearance_attachments").update(values)
              .eq("attachment_id", fileId).eq("clearance_id", id);
          if (result.error) {
            console.error("[CLEARANCES FILE REVIEW ROLLBACK ERROR]", result.error);
          }
        }
      };
      rollbackFileReviews = restoreFileReviews;

      for (const file of decisionFiles) {
        const values = {
          ...(file.fileId === "primary"
            ? { file_review_status: file.status, file_review_remark: file.status === "rejected" ? file.remark.trim() : null }
            : { review_status: file.status, review_remark: file.status === "rejected" ? file.remark.trim() : null }),
        };
        const result = file.fileId === "primary"
          ? await supabase.from("clearances").update(values).eq("document_id", id)
          : await supabase.from("clearance_attachments").update(values)
            .eq("attachment_id", file.fileId).eq("clearance_id", id);

        if (result.error) {
          console.error("[CLEARANCES FILE REVIEW UPDATE ERROR]", result.error);
          await restoreFileReviews();
          return NextResponse.json({ error: "Failed to save file decisions" }, { status: 500 });
        }
        updatedFileIds.push(file.fileId);
      }
    }

    const { error: updateError } = await supabase
      .from("clearances")
      .update({
        status,
        rejection_reason: status === "rejected"
          ? rejectedFiles.map((file) => `${file.filename}: ${file.remark.trim()}`).join("\n")
          : null,
        reviewed_by:      reviewer.user.user_id,
        reviewed_at:      new Date().toISOString(),
        updated_at:       new Date().toISOString(),
        ...(status === "approved" || status === "rejected"
          ? { additional_notes: overallRemarks?.trim() || null }
          : {}),
      })
      .eq("document_id", id);

    if (updateError) {
      console.error("[CLEARANCES PATCH ERROR]", updateError);
      if (rollbackFileReviews) await rollbackFileReviews();
      return NextResponse.json(
        {
          error: "Failed to update clearance status",
          details: updateError.message,
          code: updateError.code,
          hint: updateError.hint ?? null,
        },
        { status: 500 }
      );
    }

    if (status === "approved" || status === "rejected") {
      const { error: auditError } = await supabase
        .from("clearance_audit_log")
        .insert({
          clearance_id: id,
          action: status,
          performed_by: reviewer.fullName || String(reviewer.user.user_id),
          performer_role: reviewer.role,
          details: JSON.stringify({
            overallRemarks: overallRemarks?.trim() || null,
            fileDecisions: decisionFiles.map(({ fileId, filename, status: fileStatus, remark }) => ({
              fileId,
              filename,
              status: fileStatus,
              remark: remark.trim() || null,
            })),
          }),
          created_at: new Date().toISOString(),
        });

      if (auditError) {
        console.error("[CLEARANCES PATCH AUDIT ERROR]", auditError);
      }
    }

    const { data: row, error: selectError } = await supabase
      .from("clearances")
      .select(SELECT_FIELDS)
      .eq("document_id", id)
      .maybeSingle();

    if (selectError || !row) {
      return NextResponse.json(
        { message: "Clearance status updated successfully" }
      );
    }

    const clearanceNumber = String(row.document_id);
    await notifyAllUsers(supabase, {
      title: "Clearance updated",
      message: status === "rejected"
        ? `Clearance #${clearanceNumber} was rejected${reviewer.fullName ? ` by ${reviewer.fullName}` : ""}. Rejected files: ${rejectedFiles.map((file) => `${file.filename}: ${file.remark.trim()}`).join("; ")}`
        : `Clearance #${clearanceNumber} status changed to ${status}${reviewer.fullName ? ` by ${reviewer.fullName}` : ""}.`,
      type: status === "approved"
        ? "clearance_approved"
        : status === "rejected"
        ? "clearance_rejected"
        : "clearance_submitted",
      relatedId: clearanceNumber,
    });

    return NextResponse.json({
      message: "Clearance status updated successfully",
      data:    formatRow(row),
    });
  } catch (err) {
    console.error("[CLEARANCES PATCH ERROR]", err);
    return NextResponse.json(
      { error: "Internal server error", details: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

export async function DELETE(request, { params }) {
  try {
    const supabase = createSupabaseAdminClient();
    const { id } = await params;

    const { data: existing, error: findError } = await supabase
      .from("clearances")
      .select("document_id, status, file_path, user_id, office_id")
      .eq("document_id", id)
      .maybeSingle();

    if (findError || !existing) {
      return NextResponse.json(
        { error: "Document not found" },
        { status: 404 }
      );
    }

    if (existing.status === "approved") {
      return NextResponse.json(
        { error: "Cannot delete an approved document" },
        { status: 422 }
      );
    }

    if (existing.file_path) {
      await supabase.storage
        .from("clearance-files")
        .remove([existing.file_path]);
    }

    const { data: attachments } = await supabase
      .from("clearance_attachments")
      .select("file_path")
      .eq("clearance_id", id);
    const attachmentPaths = (attachments || []).map((attachment) => attachment.file_path).filter(Boolean);
    if (attachmentPaths.length > 0) {
      await supabase.storage.from("clearance-files").remove(attachmentPaths);
    }

    const { error: deleteError } = await supabase
      .from("clearances")
      .delete()
      .eq("document_id", id);

    if (deleteError) {
      console.error("[CLEARANCES DELETE ERROR]", deleteError);
      return NextResponse.json(
        { error: "Failed to delete document" },
        { status: 500 }
      );
    }

    await notifyAllUsers(supabase, {
      title: "Clearance deleted",
      message: `Clearance #${String(existing.document_id)} was deleted.`,
      type: "clearance_deleted",
      relatedId: String(existing.document_id),
      recipientUserIds: [existing.user_id],
      officeId: existing.office_id,
    });

    return NextResponse.json({ message: "Document deleted successfully" });
  } catch (err) {
    console.error("[CLEARANCES DELETE ERROR]", err);
    return NextResponse.json(
      { error: "Internal server error" },
      { status: 500 }
    );
  }
}
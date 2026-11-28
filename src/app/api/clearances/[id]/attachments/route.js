import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { NextResponse } from "next/server";
import { resetClearanceFileForReupload } from "@/lib/clearanceReview";

function encodeRequirementFilename(requirementId, filename) {
  return requirementId ? `requirement:${requirementId}|${filename}` : filename;
}

function decodeRequirementFilename(filename) {
  if (!filename?.startsWith("requirement:")) return { requirementId: null, originalFilename: filename };
  const separatorIndex = filename.indexOf("|");
  if (separatorIndex < 0) return { requirementId: null, originalFilename: filename };
  return {
    requirementId: filename.slice("requirement:".length, separatorIndex),
    originalFilename: filename.slice(separatorIndex + 1),
  };
}

export async function POST(request, { params }) {
  try {
    const { id } = await params;
    const contentType = request.headers.get("content-type") || "";
    let files = [];
    let externalLink = null;
    let externalFilename = "External document link";
    let requirementId = null;
    let replaceFileId = null;
    if (contentType.includes("application/json")) {
      const body = await request.json();
      externalLink = typeof body?.link === "string" ? body.link.trim() : null;
      requirementId = typeof body?.requirementId === "string" ? body.requirementId : null;
      externalFilename = typeof body?.filename === "string" && body.filename.trim()
        ? body.filename.trim()
        : externalFilename;
      try {
        const parsedLink = new URL(externalLink || "");
        if (!["http:", "https:"].includes(parsedLink.protocol)) throw new Error();
      } catch {
        return NextResponse.json({ error: "A valid http:// or https:// link is required" }, { status: 400 });
      }
    } else {
      const form = await request.formData();
      files = form.getAll("files").filter((file) => file && typeof file.arrayBuffer === "function");
      const submittedRequirementId = form.get("requirement_id");
      requirementId = typeof submittedRequirementId === "string" ? submittedRequirementId : null;
      const submittedReplaceFileId = form.get("replace_file_id");
      replaceFileId = typeof submittedReplaceFileId === "string" ? submittedReplaceFileId : null;
      if (files.length === 0) {
        return NextResponse.json({ error: "No files provided" }, { status: 400 });
      }
      if (replaceFileId && files.length !== 1) {
        return NextResponse.json({ error: "Replace one rejected file at a time" }, { status: 400 });
      }
    }

    const supabase = createSupabaseAdminClient();
    const { data: clearance, error: clearanceError } = await supabase
      .from("clearances")
      .select("document_id, user_id, status, file_path, original_filename, file_review_status, file_review_remark")
      .eq("document_id", id)
      .maybeSingle();

    if (clearanceError || !clearance) {
      return NextResponse.json({ error: "Clearance request not found" }, { status: 404 });
    }
    if (replaceFileId) {
      const { data: existingAttachments, error: existingAttachmentsError } = await supabase
        .from("clearance_attachments")
        .select("attachment_id, original_filename, file_path, review_status, review_remark")
        .eq("clearance_id", id);

      if (existingAttachmentsError) {
        console.error("[CLEARANCE REUPLOAD FILE LOOKUP ERROR]", existingAttachmentsError);
        return NextResponse.json({ error: "Could not load clearance files" }, { status: 500 });
      }

      const reviewFiles = [
        ...(clearance.file_path ? [{
          fileId: "primary",
          status: clearance.file_review_status,
          remark: clearance.file_review_remark,
        }] : []),
        ...(existingAttachments || []).map((attachment) => ({
          fileId: String(attachment.attachment_id),
          status: attachment.review_status,
          remark: attachment.review_remark,
        })),
      ];
      const resetReview = resetClearanceFileForReupload(reviewFiles, replaceFileId)
        .find((review) => review.fileId === replaceFileId);
      const existingAttachment = replaceFileId === "primary"
        ? null
        : (existingAttachments || []).find((attachment) => String(attachment.attachment_id) === replaceFileId);

      if (
        !resetReview
        || (replaceFileId === "primary" && clearance.file_review_status !== "rejected")
        || (replaceFileId !== "primary" && existingAttachment?.review_status !== "rejected")
      ) {
        return NextResponse.json({ error: "Only a rejected file can be replaced" }, { status: 409 });
      }

      const file = files[0];
      const safeName = (file.name || "upload").replace(/[^a-zA-Z0-9.\-_]/g, "_");
      const filePath = `uploads/clearances/${String(clearance.user_id)}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safeName}`;
      const { error: uploadError } = await supabase.storage
        .from("clearance-files")
        .upload(filePath, Buffer.from(await file.arrayBuffer()), { contentType: file.type || "application/octet-stream" });

      if (uploadError) {
        return NextResponse.json({ error: "Failed to store replacement file", details: uploadError.message }, { status: 500 });
      }

      if (replaceFileId === "primary") {
        const { error: updateError } = await supabase
          .from("clearances")
          .update({
            original_filename: file.name || safeName,
            file_path: filePath,
            file_review_status: resetReview.status,
            file_review_remark: resetReview.remark || null,
            status: "pending",
            rejection_reason: null,
            submitted_at: new Date().toISOString(),
          })
          .eq("document_id", id);

        if (updateError) {
          await supabase.storage.from("clearance-files").remove([filePath]);
          return NextResponse.json({ error: "Failed to replace primary file", details: updateError.message }, { status: 500 });
        }

        if (!/^https?:\/\//i.test(clearance.file_path)) {
          await supabase.storage.from("clearance-files").remove([clearance.file_path]);
        }
        return NextResponse.json({ data: {
          id: "primary",
          clearanceId: String(id),
          originalFilename: file.name || safeName,
          filePath,
          reviewStatus: "pending",
          reviewRemark: null,
        } });
      }

      const encodedRequirement = typeof existingAttachment.original_filename === "string"
        && existingAttachment.original_filename.startsWith("requirement:")
        ? existingAttachment.original_filename.slice(0, existingAttachment.original_filename.indexOf("|"))
        : "";
      const storedFilename = encodedRequirement
        ? `${encodedRequirement}|${file.name || safeName}`
        : file.name || safeName;
      const { error: updateError } = await supabase
        .from("clearance_attachments")
        .update({
          original_filename: storedFilename,
          file_path: filePath,
          review_status: resetReview.status,
          review_remark: resetReview.remark || null,
        })
        .eq("attachment_id", replaceFileId)
        .eq("clearance_id", id);

      if (updateError) {
        await supabase.storage.from("clearance-files").remove([filePath]);
        return NextResponse.json({ error: "Failed to replace attachment", details: updateError.message }, { status: 500 });
      }

      const { error: clearanceUpdateError } = await supabase
        .from("clearances")
        .update({ status: "pending", rejection_reason: null, submitted_at: new Date().toISOString() })
        .eq("document_id", id);
      if (clearanceUpdateError) {
        console.error("[CLEARANCE REUPLOAD STATUS UPDATE ERROR]", clearanceUpdateError);
        const { error: rollbackError } = await supabase
          .from("clearance_attachments")
          .update({
            original_filename: existingAttachment.original_filename,
            file_path: existingAttachment.file_path,
            review_status: existingAttachment.review_status,
            review_remark: existingAttachment.review_remark,
          })
          .eq("attachment_id", replaceFileId)
          .eq("clearance_id", id);
        if (rollbackError) {
          console.error("[CLEARANCE REUPLOAD ROLLBACK ERROR]", rollbackError);
        } else {
          await supabase.storage.from("clearance-files").remove([filePath]);
        }
        return NextResponse.json({ error: "Failed to update clearance after replacing the file" }, { status: 500 });
      }

      if (!/^https?:\/\//i.test(existingAttachment.file_path)) {
        await supabase.storage.from("clearance-files").remove([existingAttachment.file_path]);
      }
      return NextResponse.json({ data: {
        id: String(existingAttachment.attachment_id),
        clearanceId: String(id),
        originalFilename: file.name || safeName,
        filePath,
        reviewStatus: "pending",
        reviewRemark: null,
      } });
    }

    if (externalLink) {
      const storedFilename = encodeRequirementFilename(requirementId, externalFilename);
      const { data, error } = await supabase
        .from("clearance_attachments")
        .insert({ clearance_id: Number(id), original_filename: storedFilename, file_path: externalLink })
        .select("attachment_id, clearance_id, original_filename, file_path, uploaded_at");
      if (error) {
        return NextResponse.json({ error: "Failed to save document link", details: error.message }, { status: 500 });
      }
      return NextResponse.json({ data: data.map((attachment) => {
        const decoded = decodeRequirementFilename(attachment.original_filename);
        return {
          id: String(attachment.attachment_id),
          clearanceId: String(attachment.clearance_id),
          originalFilename: decoded.originalFilename,
          requirementId: decoded.requirementId,
          filePath: attachment.file_path,
          uploadedAt: attachment.uploaded_at,
        };
      }) });
    }

    const attachments = [];
    for (const file of files) {
      const safeName = (file.name || "upload").replace(/[^a-zA-Z0-9.\-_]/g, "_");
      const filePath = `uploads/clearances/${String(clearance.user_id)}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safeName}`;
      const { error: uploadError } = await supabase.storage
        .from("clearance-files")
        .upload(filePath, Buffer.from(await file.arrayBuffer()), { contentType: file.type || "application/octet-stream" });

      if (uploadError) {
        return NextResponse.json({ error: "Failed to store attachment", details: uploadError.message }, { status: 500 });
      }
      attachments.push({
        clearance_id: Number(id),
        original_filename: encodeRequirementFilename(requirementId, file.name || safeName),
        file_path: filePath,
        review_status: "pending",
        review_remark: null,
      });
    }

    const { data, error } = await supabase
      .from("clearance_attachments")
      .insert(attachments)
      .select("attachment_id, clearance_id, original_filename, file_path, uploaded_at, review_status, review_remark");

    if (error) {
      console.error("[CLEARANCE ATTACHMENTS INSERT ERROR]", error);
      await supabase.storage.from("clearance-files").remove(attachments.map((attachment) => attachment.file_path));
      return NextResponse.json({ error: "Failed to save attachments", details: error.message }, { status: 500 });
    }

    return NextResponse.json({ data: data.map((attachment) => {
      const decoded = decodeRequirementFilename(attachment.original_filename);
      return {
        id: String(attachment.attachment_id),
        clearanceId: String(attachment.clearance_id),
        originalFilename: decoded.originalFilename,
        requirementId: decoded.requirementId,
        filePath: attachment.file_path,
        uploadedAt: attachment.uploaded_at,
        reviewStatus: attachment.review_status ?? "pending",
        reviewRemark: attachment.review_remark ?? null,
      };
    }) });
  } catch (error) {
    console.error("[CLEARANCE ATTACHMENTS POST ERROR]", error);
    return NextResponse.json({ error: "Internal server error", details: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}

export async function DELETE(request, { params }) {
  try {
    const { id } = await params;
    const { attachmentId, primary } = await request.json();
    const supabase = createSupabaseAdminClient();

    if (primary) {
      const { data: clearance, error: clearanceError } = await supabase
        .from("clearances")
        .select("file_path, status")
        .eq("document_id", id)
        .maybeSingle();

      if (clearanceError || !clearance) {
        return NextResponse.json({ error: "Clearance request not found" }, { status: 404 });
      }
      if (clearance.status === "approved") {
        return NextResponse.json({ error: "Cannot delete a file from an approved clearance" }, { status: 422 });
      }

      if (clearance.file_path && !/^https?:\/\//i.test(clearance.file_path)) {
        await supabase.storage.from("clearance-files").remove([clearance.file_path]);
      }
      const { error: updateError } = await supabase
        .from("clearances")
        .update({ original_filename: null, file_path: null })
        .eq("document_id", id);

      if (updateError) {
        return NextResponse.json({ error: "Failed to remove primary file", details: updateError.message }, { status: 500 });
      }
      return NextResponse.json({ message: "Primary file removed successfully" });
    }

    const { data: attachment, error: findError } = await supabase
      .from("clearance_attachments")
      .select("attachment_id, file_path")
      .eq("attachment_id", attachmentId)
      .eq("clearance_id", id)
      .maybeSingle();

    if (findError || !attachment) {
      return NextResponse.json({ error: "Attachment not found" }, { status: 404 });
    }

    if (!/^https?:\/\//i.test(attachment.file_path)) {
      await supabase.storage.from("clearance-files").remove([attachment.file_path]);
    }
    const { error: deleteError } = await supabase
      .from("clearance_attachments")
      .delete()
      .eq("attachment_id", attachmentId)
      .eq("clearance_id", id);

    if (deleteError) {
      return NextResponse.json({ error: "Failed to remove attachment", details: deleteError.message }, { status: 500 });
    }
    return NextResponse.json({ message: "Attachment removed successfully" });
  } catch (error) {
    console.error("[CLEARANCE ATTACHMENTS DELETE ERROR]", error);
    return NextResponse.json({ error: "Internal server error", details: error instanceof Error ? error.message : String(error) }, { status: 500 });
  }
}
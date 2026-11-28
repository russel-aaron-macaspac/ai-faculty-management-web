import { createSupabaseAdminClient } from "@/lib/supabase/server-client";
import { getDepartmentScope } from "@/lib/scheduling/departmentAccess";
import { NextResponse } from "next/server";
import { recordClearanceAuditEvent } from "@/lib/auditLog";
import { notifyAllUsers } from "@/lib/notifications";
import { resolveUserDisplayName } from "@/lib/userDisplay";
import {
  getAuthenticatedClearanceAccount,
} from "@/lib/auth/clearanceReviewSession";
import { getClearanceOfficeIdForRole } from "@/lib/roleConfig";
import {
  HUMAN_RESOURCES_OFFICE,
  hasApprovedOtherOfficeClearances,
  isHumanResourcesOffice,
} from "@/lib/clearanceOffices";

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
    additionalNotes:   d.additional_notes ?? null,
    originalFilename:  d.original_filename ?? null,
    filePath:          d.file_path ?? null,
    fileReviewStatus:  d.file_review_status ?? "pending",
    fileReviewRemark:  d.file_review_remark ?? null,
  };
}

export async function GET(request) {
  try {
    const supabase = createSupabaseAdminClient();
    const { searchParams } = new URL(request.url);
    const userId = searchParams.get("userId");
    const officeId = searchParams.get("officeId");
    const account = await getAuthenticatedClearanceAccount(request, supabase);
    if (account.error) {
      return NextResponse.json({ error: account.error }, { status: account.status });
    }

    const { user, role } = account;
    const isAdmin = role === "admin";
    const isFaculty = role === "faculty";
    const reviewerOfficeId = isAdmin ? undefined : getClearanceOfficeIdForRole(role);
    if (!isAdmin && !isFaculty && reviewerOfficeId === undefined) {
      return NextResponse.json({ error: "Clearance access denied" }, { status: 403 });
    }
    if (
      reviewerOfficeId !== undefined
      && officeId
      && String(officeId) !== String(reviewerOfficeId)
    ) {
      return NextResponse.json({ error: "This checker cannot view another office's clearances" }, { status: 403 });
    }

    let query = supabase
      .from("clearances")
      .select(SELECT_FIELDS)
      .order("document_id", { ascending: false });

    if (isFaculty) {
      if (!user.supabase_id) return NextResponse.json({ data: [] });
      query = query.eq("user_id", user.supabase_id);
    } else if (reviewerOfficeId !== undefined) {
      query = query.eq("office_id", reviewerOfficeId);
    }

    if (role === "program_chair") {
      const scope = await getDepartmentScope(supabase, user.supabase_id, role);
      if (scope.departmentId == null) {
        return NextResponse.json({ data: [] });
      }

      const { data: departmentUsers, error: departmentUsersError } = await supabase
        .from("users")
        .select("user_id, supabase_id")
        .eq("department_id", scope.departmentId);

      if (departmentUsersError) {
        console.error("[CLEARANCES GET SCOPE ERROR]", departmentUsersError);
        return NextResponse.json(
          { error: "Failed to scope clearances", details: departmentUsersError },
          { status: 500 }
        );
      }

      const scopedSupabaseIds = (departmentUsers || [])
        .map((entry) => entry?.supabase_id)
        .filter((value) => typeof value === "string" && value.trim() !== "");

      if (scopedSupabaseIds.length === 0) {
        return NextResponse.json({ data: [] });
      }

      query = query.in("user_id", scopedSupabaseIds);
    }

    if (userId && !isFaculty) {
      query = query.eq("user_id", userId);
    }

    if (officeId && (isAdmin || isFaculty)) {
      query = query.eq("office_id", officeId);
    }

    const { data, error } = await query;

    if (error) {
      console.error("[CLEARANCES GET ERROR]", error);
      return NextResponse.json(
        { error: "Failed to fetch clearances", details: error },
        { status: 500 }
      );
    }

    const scopedData = data || [];

    console.log("[CLEARANCES GET SUCCESS] Fetched", scopedData.length, "clearances");
    const clearanceIds = scopedData.map((row) => row.document_id).filter(Boolean);
    let notesByClearance = new Map();
    if (clearanceIds.length > 0) {
      const { data: notes, error: notesError } = await supabase
        .from("clearance_notes")
        .select("id, clearance_id, content, author_id, author_name, note_type, created_at, updated_at")
        .in("clearance_id", clearanceIds)
        .order("created_at", { ascending: false });

      if (notesError) {
        console.warn("[CLEARANCES GET NOTES ERROR]", notesError);
      } else {
        notesByClearance = (notes || []).reduce((map, note) => {
          const key = String(note.clearance_id);
          map.set(key, [...(map.get(key) || []), note]);
          return map;
        }, new Map());
      }
    }

    let attachmentsByClearance = new Map();
    if (clearanceIds.length > 0) {
      const { data: attachments, error: attachmentsError } = await supabase
        .from("clearance_attachments")
        .select("attachment_id, clearance_id, original_filename, file_path, uploaded_at, review_status, review_remark")
        .in("clearance_id", clearanceIds)
        .order("uploaded_at", { ascending: true });

      if (attachmentsError) {
        console.warn("[CLEARANCES GET ATTACHMENTS ERROR]", attachmentsError);
      } else {
        attachmentsByClearance = (attachments || []).reduce((map, attachment) => {
          const key = String(attachment.clearance_id);
          let requirementId = null;
          let originalFilename = attachment.original_filename;
          if (typeof originalFilename === "string" && originalFilename.startsWith("requirement:")) {
            const separatorIndex = originalFilename.indexOf("|");
            if (separatorIndex >= 0) {
              requirementId = originalFilename.slice("requirement:".length, separatorIndex);
              originalFilename = originalFilename.slice(separatorIndex + 1);
            }
          }
          const item = {
            id: String(attachment.attachment_id),
            clearanceId: key,
            originalFilename,
            requirementId,
            filePath: attachment.file_path,
            uploadedAt: attachment.uploaded_at,
            reviewStatus: attachment.review_status ?? "pending",
            reviewRemark: attachment.review_remark ?? null,
          };
          map.set(key, [...(map.get(key) || []), item]);
          return map;
        }, new Map());
      }
    }

    const formatted = scopedData.map((row) => ({
      ...formatRow(row),
      notes: notesByClearance.get(String(row.document_id)) || [],
      attachments: attachmentsByClearance.get(String(row.document_id)) || [],
    }));

    return NextResponse.json({ data: formatted });
  } catch (err) {
    console.error("[GET /api/clearances] Unexpected error:", err);
    return NextResponse.json(
      { error: "Server error", details: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

function isDuplicateClearanceError(error) {
  return (
    error?.code === "23505" ||
    error?.message?.includes("duplicate key") ||
    error?.details?.includes("duplicate key")
  );
}

async function fetchExistingClearance(supabase, user_id, office_id) {
  return supabase
    .from("clearances")
    .select(SELECT_FIELDS)
    .eq("user_id", user_id)
    .eq("office_id", office_id)
    .single();
}

async function refreshRejectedClearance(supabase, existing, original_filename, file_path) {
  return supabase
    .from("clearances")
    .update({
      original_filename: original_filename ?? null,
      file_path: file_path ?? null,
      file_review_status: "pending",
      file_review_remark: null,
      status: "pending",
      submitted_at: new Date().toISOString(),
      rejection_reason: null,
    })
    .eq("document_id", existing.document_id)
    .select(SELECT_FIELDS)
    .single();
}

function isFacultyRole(role) {
  return role === "faculty" || role === "program_chair" || role === "programchair";
}

async function validateHumanResourcesSubmission(supabase, userId, officeId, actorRole) {
  let facultyRole = isFacultyRole(actorRole);
  const userQuery = supabase.from("users").select("role").limit(1);
  const { data: user } = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(userId))
    ? await userQuery.eq("supabase_id", String(userId)).maybeSingle()
    : await userQuery.eq("user_id", Number(userId)).maybeSingle();

  facultyRole = facultyRole || isFacultyRole(user?.role);
  if (!facultyRole) return null;

  const { data: office, error: officeError } = await supabase
    .from("offices")
    .select("name")
    .eq("office_id", Number(officeId))
    .maybeSingle();

  if (officeError) throw officeError;
  if (!isHumanResourcesOffice(office?.name)) return null;

  const { data: records, error: recordsError } = await supabase
    .from("clearances")
    .select("status, office:offices(name)")
    .eq("user_id", String(userId));

  if (recordsError) throw recordsError;
  if (!hasApprovedOtherOfficeClearances(
    (records || []).map((record) => ({
      requiredDocument: record.office?.name,
      status: record.status,
    }))
  )) {
    return {
      error: `All other office clearances must be approved before submitting to ${HUMAN_RESOURCES_OFFICE}.`,
      status: 409,
    };
  }

  return null;
}

async function handleClearanceInsertError(
  supabase,
  error,
  user_id,
  office_id,
  original_filename,
  file_path,
  actorName,
  actorRole
) {
  console.error("[POST /api/clearances]", error);
  const userDisplayName = await resolveUserDisplayName(supabase, user_id);

  if (!isDuplicateClearanceError(error)) {
    return NextResponse.json(
      { error: "Failed to create clearance record", details: error.message ?? error },
      { status: 500 }
    );
  }

  const { data: existing, error: existingError } = await fetchExistingClearance(
    supabase,
    user_id,
    office_id
  );

  if (existingError || !existing) {
    return NextResponse.json(
      { error: "Failed to create clearance record", details: error.message ?? error },
      { status: 500 }
    );
  }
  // If the existing record was rejected/expired, refresh it with the new upload
  if (existing.status === "rejected" || existing.status === "expired") {
    const { data: updated, error: updateError } = await refreshRejectedClearance(
      supabase,
      existing,
      original_filename,
      file_path
    );

    if (updateError || !updated) {
      return NextResponse.json(
        { error: "Failed to resubmit clearance record", details: updateError?.message ?? updateError },
        { status: 500 }
      );
    }

    await recordClearanceAuditEvent(supabase, {
      clearanceId: existing.document_id,
      actorName,
      actorRole,
      category: "Clearance",
      action: "resubmitted",
      target: `Clearance #${existing.document_id}`,
      details: `Document resubmitted by ${userDisplayName}`,
    });
    await notifyAllUsers(supabase, {
      title: "Clearance resubmitted",
      message: `Clearance #${existing.document_id} was resubmitted by ${userDisplayName}.`,
      type: "clearance_submitted",
      relatedId: String(existing.document_id),
    });

    return NextResponse.json({ data: formatRow(updated) });
  }
  // If the existing record has no file (file_path missing) or the stored file cannot be found,
  // allow replacing it by updating the existing record to point to the newly uploaded file.
  try {
    const hasFilePath = !!existing.file_path;
    let storageMissing = false;

    if (hasFilePath) {
      // Try to download the existing file to check existence. If it fails, treat as missing.
      const { data: downloadData, error: downloadError } = await supabase.storage
        .from('clearance-files')
        .download(existing.file_path);

      if (downloadError) {
        storageMissing = true;
      }
    }

    if (!hasFilePath || storageMissing) {
      const { data: updated, error: updateError } = await refreshRejectedClearance(
        supabase,
        existing,
        original_filename,
        file_path
      );

      if (updateError || !updated) {
        return NextResponse.json(
          { error: "Failed to replace existing clearance record", details: updateError?.message ?? updateError },
          { status: 500 }
        );
      }

      await recordClearanceAuditEvent(supabase, {
        clearanceId: existing.document_id,
        actorName,
        actorRole,
        category: "Clearance",
        action: "resubmitted",
        target: `Clearance #${existing.document_id}`,
        details: `Document resubmitted by ${userDisplayName}`,
      });
      await notifyAllUsers(supabase, {
        title: "Clearance resubmitted",
        message: `Clearance #${existing.document_id} was resubmitted by ${userDisplayName}.`,
        type: "clearance_submitted",
        relatedId: String(existing.document_id),
      });

      return NextResponse.json({ data: formatRow(updated) });
    }
  } catch (checkErr) {
    console.error('[POST /api/clearances] Error checking existing file presence:', checkErr);
    // Fall through to the default conflict response below.
  }

  return NextResponse.json(
    { error: "A clearance record for this office already exists. Please wait for review or contact the administrator if you need to upload again.", details: existing.status },
    { status: 409 }
  );
}

export async function POST(req) {
  try {
    const supabase = createSupabaseAdminClient();

    // If request has form data (files), handle multiple file uploads first
    const contentType = req.headers.get('content-type') || '';
    if (contentType.includes('multipart/form-data')) {
      const form = await req.formData();
      const user_id = form.get('user_id');
      const office_id = form.get('office_id');
      const actorName = form.get('actor_name');
      const actorRole = form.get('actor_role');

      if (!user_id || !office_id) {
        return NextResponse.json({ error: 'Missing user_id or office_id' }, { status: 400 });
      }

      const orderingError = await validateHumanResourcesSubmission(supabase, user_id, office_id, actorRole);
      if (orderingError) {
        return NextResponse.json({ error: orderingError.error }, { status: orderingError.status });
      }

      const files = form.getAll('files');
      if (!files || files.length === 0) {
        return NextResponse.json({ error: 'No files provided' }, { status: 400 });
      }

      const results = [];
        const userDisplayName = await resolveUserDisplayName(supabase, user_id);
        for (const f of files) {
        try {
          // `f` is a File/Blob-like object
          const arrayBuffer = await f.arrayBuffer();
          const buffer = Buffer.from(arrayBuffer);
          const safeName = (f.name || 'upload').replace(/[^a-zA-Z0-9.\-_]/g, '_');
          const destPath = `uploads/clearances/${String(user_id)}/${Date.now()}-${Math.random().toString(36).slice(2,8)}-${safeName}`;

          const { data: uploadData, error: uploadError } = await supabase.storage
            .from('clearance-files')
            .upload(destPath, buffer, { contentType: f.type || 'application/octet-stream' });

          if (uploadError) {
            console.error('[CLEARANCES UPLOAD ERROR]', uploadError);
            results.push({ success: false, error: uploadError.message ?? uploadError });
            continue;
          }

          // Insert clearance record for this uploaded file
          const { data, error } = await supabase
            .from('clearances')
            .insert([
              {
                user_id: String(user_id),
                office_id: Number(office_id),
                original_filename: f.name ?? null,
                file_path: destPath,
                status: 'pending',
                submitted_at: new Date().toISOString(),
              },
            ])
            .select(SELECT_FIELDS)
            .maybeSingle();

          if (error) {
            // Try to handle duplicate or other insert errors gracefully
            const resp = await handleClearanceInsertError(
              supabase,
              error,
              String(user_id),
              Number(office_id),
              f.name,
              destPath,
              actorName,
              actorRole
            );

            const responseBody = await resp.json();
            if (!resp.ok) {
              await supabase.storage.from('clearance-files').remove([destPath]);
            }
            results.push({
              success: resp.ok,
              data: responseBody?.data ?? null,
              error: resp.ok ? null : responseBody?.error ?? 'Could not save the clearance file.',
            });
            continue;
          }

          await recordClearanceAuditEvent(supabase, {
            clearanceId: data.document_id,
            actorName,
            actorRole,
            category: "Clearance",
            action: "submitted",
            target: `Clearance #${data.document_id}`,
            details: `Document submitted by ${userDisplayName}`,
          });
          await notifyAllUsers(supabase, {
            title: "New clearance submitted",
            message: `${userDisplayName} submitted a new clearance for review.`,
            type: "clearance_submitted",
            relatedId: String(data.document_id),
          });

          results.push({ success: true, data });
        } catch (err) {
          console.error('[POST /api/clearances] File processing error:', err);
          results.push({ success: false, error: err instanceof Error ? err.message : String(err) });
        }
      }

      return NextResponse.json({ results });
    }

    // Otherwise parse JSON body for single-record submissions
    const body = await req.json();
    const { user_id, office_id, original_filename, file_path, actor_name: actorName, actor_role: actorRole } = body || {};

    if (!user_id || !office_id) {
      return NextResponse.json(
        { error: "Missing user_id or office_id" },
        { status: 400 }
      );
    }

    const orderingError = await validateHumanResourcesSubmission(supabase, user_id, office_id, actorRole);
    if (orderingError) {
      return NextResponse.json({ error: orderingError.error }, { status: orderingError.status });
    }

    const { data, error } = await supabase
      .from("clearances")
      .insert([
        {
          user_id,
          office_id,
          original_filename: original_filename ?? null,
          file_path: file_path ?? null,
          status: "pending",
          submitted_at: new Date().toISOString(),
        },
      ])
      .select(SELECT_FIELDS)
      .single();

    if (error) {
      return await handleClearanceInsertError(
        supabase,
        error,
        user_id,
        office_id,
        original_filename,
        file_path,
        actorName,
        actorRole
      );
    }

    const formatted = formatRow(data);
    const userDisplayName = await resolveUserDisplayName(supabase, user_id);

    await recordClearanceAuditEvent(supabase, {
      clearanceId: data.document_id,
      actorName,
      actorRole,
      category: "Clearance",
      action: "submitted",
      target: `Clearance #${data.document_id}`,
      details: `Document submitted by ${userDisplayName}`,
    });
    await notifyAllUsers(supabase, {
      title: "New clearance submitted",
      message: `${userDisplayName} submitted a new clearance for review.`,
      type: "clearance_submitted",
      relatedId: String(data.document_id),
    });

    return NextResponse.json({ data: formatted });
  } catch (err) {
    console.error("[POST /api/clearances] Unexpected error:", err);
    return NextResponse.json(
      { error: "Server error", details: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}
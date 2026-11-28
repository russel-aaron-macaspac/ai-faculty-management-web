import { createSupabaseAdminClient } from '@/lib/supabase/server-client';
import { NextResponse } from 'next/server';
import { getAuthenticatedClearanceAccount } from '@/lib/auth/clearanceReviewSession';
import { getClearanceOfficeIdForRole } from '@/lib/roleConfig';

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const path = searchParams.get('path');

    if (!path) {
      return NextResponse.json({ error: 'path query parameter is required' }, { status: 400 });
    }

    const supabase = createSupabaseAdminClient();
    const account = await getAuthenticatedClearanceAccount(request, supabase);
    if (account.error) {
      return NextResponse.json({ error: account.error }, { status: account.status });
    }

    let clearance;
    const { data: primary, error: primaryError } = await supabase
      .from('clearances')
      .select('document_id, user_id, office_id')
      .eq('file_path', path)
      .maybeSingle();

    if (primaryError) {
      console.error('[CLEARANCE FILE LOOKUP ERROR]', primaryError);
      return NextResponse.json({ error: 'Could not verify file access' }, { status: 500 });
    }
    clearance = primary;

    if (!clearance) {
      const { data: attachment, error: attachmentError } = await supabase
        .from('clearance_attachments')
        .select('clearance_id')
        .eq('file_path', path)
        .maybeSingle();
      if (attachmentError) {
        console.error('[CLEARANCE ATTACHMENT FILE LOOKUP ERROR]', attachmentError);
        return NextResponse.json({ error: 'Could not verify file access' }, { status: 500 });
      }
      if (attachment) {
        const { data: parent, error: parentError } = await supabase
          .from('clearances')
          .select('document_id, user_id, office_id')
          .eq('document_id', attachment.clearance_id)
          .maybeSingle();
        if (parentError) {
          console.error('[CLEARANCE ATTACHMENT PARENT LOOKUP ERROR]', parentError);
          return NextResponse.json({ error: 'Could not verify file access' }, { status: 500 });
        }
        clearance = parent;
      }
    }

    if (!clearance) {
      return NextResponse.json({ error: 'File not found' }, { status: 404 });
    }

    const { user, role } = account;
    const canAccess = role === 'admin'
      || (role === 'faculty' && String(clearance.user_id) === String(user.supabase_id))
      || String(clearance.office_id) === String(getClearanceOfficeIdForRole(role));
    if (!canAccess) {
      return NextResponse.json({ error: 'File access denied' }, { status: 403 });
    }

    const { data, error } = await supabase.storage
      .from('clearance-files')
      .createSignedUrl(path, 60);

    if (error) {
      console.error('[CLEARANCE FILE GET ERROR]', error);
      return NextResponse.json(
        { error: 'Failed to create signed URL', details: error.message ?? error },
        { status: 500 }
      );
    }

    const url = data?.signedUrl ?? data?.signedURL ?? data?.signedurl;
    if (!url) {
      return NextResponse.json({ error: 'Signed URL not available' }, { status: 500 });
    }

    return NextResponse.json({ url });
  } catch (err) {
    console.error('[GET /api/clearances/file] Unexpected error:', err);
    return NextResponse.json(
      { error: 'Server error', details: err instanceof Error ? err.message : String(err) },
      { status: 500 }
    );
  }
}

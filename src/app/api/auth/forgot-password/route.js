import { createSupabaseAdminClient } from '@/lib/supabase/server-client';
import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { restoreAuthUser } from '@/lib/auth/restoreAuthUser';

async function ensureAuthUserLink(supabase, email) {
  const { data: profile, error: profileError } = await supabase
    .from('users')
    .select('user_id, supabase_id, email, status')
    .eq('email', email)
    .maybeSingle();

  if (profileError) throw profileError;
  if (!profile || profile.status !== 'active') return null;
  if (profile.supabase_id) {
    // Make sure the linked Auth user still exists; if it was deleted, restore it below.
    const { data: linked, error: getError } = await supabase.auth.admin.getUserById(profile.supabase_id);
    if (linked?.user?.id) return profile.supabase_id;
    if (getError && getError.code !== 'user_not_found' && getError.status !== 404) throw getError;
    console.warn('[FORGOT PASSWORD] Auth user missing, restoring it for user', profile.user_id);
  }

  const { id, error } = await restoreAuthUser(supabase, profile, {
    password: randomBytes(32).toString('hex'),
  });
  if (error) throw error;
  return id;
}

export async function POST(request) {
  try {
    const { email } = await request.json();

    if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      return NextResponse.json({ error: 'Enter a valid email address.' }, { status: 400 });
    }

    const normalizedEmail = email.trim().toLowerCase();
    const supabaseAdmin = createSupabaseAdminClient();
    await ensureAuthUserLink(supabaseAdmin, normalizedEmail);

    return NextResponse.json({ message: 'If an account exists for that email, a reset link is on its way.' });
  } catch (error) {
    console.error('[FORGOT PASSWORD REQUEST ERROR]', error);
    return NextResponse.json({ error: 'Internal server error.' }, { status: 500 });
  }
}
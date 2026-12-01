// Repairs the link between a `users` row and its Supabase Auth user.
//
// - Row has a supabase_id whose Auth user was deleted: recreate the Auth user with the
//   SAME id. Other tables (e.g. clearances) have foreign keys on users.supabase_id, so
//   the id must never change.
// - Row has no supabase_id: find the Auth user by email (or create one) and link it.
//
// Returns { id } on success or { error } on failure.
export async function restoreAuthUser(supabase, profile, { password, userMetadata } = {}) {
  const email = profile.email?.trim().toLowerCase();
  if (!email) return { error: new Error('User has no email to restore the login account.') };

  const { data: list, error: listError } = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 });
  if (listError) return { error: listError };
  const byEmail = list.users.find((u) => u.email?.toLowerCase() === email);

  if (!profile.supabase_id) {
    let authUser = byEmail;
    if (!authUser) {
      const { data, error } = await supabase.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        user_metadata: userMetadata,
      });
      if (error) return { error };
      authUser = data.user;
    }

    const { error: linkError } = await supabase
      .from('users')
      .update({ supabase_id: authUser.id })
      .eq('user_id', profile.user_id);
    return linkError ? { error: linkError } : { id: authUser.id };
  }

  // A different Auth user already holds this email. Remove it only if no users row uses it,
  // so the email is free for the recreated account.
  if (byEmail && byEmail.id !== profile.supabase_id) {
    const { data: owner, error: ownerError } = await supabase
      .from('users')
      .select('user_id')
      .eq('supabase_id', byEmail.id)
      .maybeSingle();
    if (ownerError) return { error: ownerError };
    if (owner) return { error: new Error(`Email ${email} belongs to another user's login account.`) };

    const { error: deleteError } = await supabase.auth.admin.deleteUser(byEmail.id);
    if (deleteError) return { error: deleteError };
  }

  const { error: createError } = await supabase.auth.admin.createUser({
    id: profile.supabase_id,
    email,
    password,
    email_confirm: true,
    user_metadata: userMetadata,
  });
  return createError ? { error: createError } : { id: profile.supabase_id };
}

type SessionSecretEnvironment = Record<string, string | undefined>;

export function getSessionSecret(environment: SessionSecretEnvironment = process.env): string {
  const secret = environment.SESSION_SECRET ?? environment.SUPABASE_SERVICE_ROLE_KEY;
  if (typeof secret !== "string" || secret.trim().length === 0) {
    throw new Error("Missing or empty SESSION_SECRET and SUPABASE_SERVICE_ROLE_KEY");
  }
  return secret;
}

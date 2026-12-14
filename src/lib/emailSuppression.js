// Accounts that belong to real people but are only used for testing and demos.
// The app must never email them: no notification emails, no account-credential
// emails and no password-reset emails. More addresses can be added on the server
// with EMAIL_SUPPRESSED_RECIPIENTS (comma-separated).
const SUPPRESSED_EMAILS = [
  'laudimer.hingada@sdca.edu.ph',
  'richardson.mojica@sdca.edu.ph',
  'emelita.bunyi@sdca.edu.ph',
  'philip.cuizon@sdca.edu.ph',
];

function normalize(email) {
  return String(email ?? '').trim().toLowerCase();
}

function suppressedEmails() {
  const extra = typeof process !== 'undefined' ? process.env?.EMAIL_SUPPRESSED_RECIPIENTS : undefined;
  return new Set([...SUPPRESSED_EMAILS, ...String(extra ?? '').split(',')].map(normalize).filter(Boolean));
}

export function isEmailSuppressed(email) {
  const normalized = normalize(email);
  return normalized !== '' && suppressedEmails().has(normalized);
}

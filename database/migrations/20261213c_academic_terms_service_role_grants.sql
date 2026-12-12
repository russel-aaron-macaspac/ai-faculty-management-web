-- Give the server (service_role) access to academic_terms.
--
-- Why
--   20261213_academic_terms.sql enabled RLS and revoked anon/authenticated, but never granted the
--   table to service_role. This project does not auto-grant new tables to the API roles, so every
--   server-side read failed with 42501 "permission denied for table academic_terms":
--   GET /api/academic-terms/active returned 500 and GET /api/scheduling failed with it (it resolves
--   the active term first). Writes to schedules kept working because the term trigger functions are
--   SECURITY DEFINER.
--
-- What this does
--   * service_role: select/insert/update/delete on academic_terms (list, add upcoming term, set
--     dates on rollover, delete an empty upcoming term) and the id sequence for inserts.
--     service_role bypasses RLS, so no policy is needed.
--   * anon/authenticated stay closed: every term read goes through the API routes, which use the
--     service-role client. Activation still goes only through activate_academic_term().
--
-- Safe to re-run. Takes no lock on schedules or schedule_waitlist.
-- Down: database/migrations/20261213_academic_terms_down.sql drops the table, grants included;
-- to undo only this file: revoke all on public.academic_terms from service_role;
--                         revoke all on sequence public.academic_terms_id_seq from service_role;

begin;
set local lock_timeout = '5s';
set local statement_timeout = '2min';

grant select, insert, update, delete on public.academic_terms to service_role;
grant usage, select on sequence public.academic_terms_id_seq to service_role;

commit;

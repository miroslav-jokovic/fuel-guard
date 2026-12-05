-- Who owns a driver's email: the McLeod sweep, or the office that typed it in Silvicom 360
-- (OPERATIONS-ORCHESTRATOR-PLAN D-ORC114, SEND-PAPERS-PLAN Q-PS1 option (a)).
--
-- ── WHY THE EMAIL NEEDS ITS OWN CLAIM ──────────────────────────────────────────────────────────
-- The carrier keeps every driver's email in McLeod's `name_of_spouse` column, because McLeod has no
-- email field (owner, 2026-12-05). That column is char(28). Measured on production the same day,
-- read-only: 204 active drivers, 190 with an email, 7 of them exactly 28 characters long — cut by the
-- column — and at least 4 ending ".co" (gmail.co, yahoo.co), which pass any address regex and bounce.
--
-- The office cannot fix them today. `rosterFields.driverPatch` writes `email` on every sweep, and
-- `email` is not one of the identity fields whose edit claims the row to 'manual', so a correction
-- typed in 360 is overwritten by the next sweep with the same cut-off value.
--
-- Claiming the whole row to 'manual' would stop the overwrite, and it would also stop McLeod
-- maintaining that driver's licence, medical card, hire date and address — the qualification values
-- the safety department defends in an audit. 0286 met the same shape on trailers (one certified
-- inspection froze a trailer's VIN) and answered it the same way this does: a claim on ONE column.
--
-- ── THE COLUMN ────────────────────────────────────────────────────────────────────────────────
--   'mcleod' — the sweep wrote the current value, and keeps it current.
--   'manual' — the office typed it in 360. The sweep never overwrites it; it fills the address only
--              when 360 has none (`email is null`), and then the row is McLeod's again.
--   NULL     — written before this migration, origin not recorded. No backfill: the identity sweep
--              stamps 'mcleod' on every row it writes an email to, so within one sweep the column
--              says what is true rather than what this file guessed.
--
-- ── SHIPPED ALONE, ON PURPOSE ─────────────────────────────────────────────────────────────────
-- No code reads or writes this column yet. The sweep, the driver PATCH and the driver page read it
-- in the next merge (`lint:migration-ordering`; MIGRATION-DISCIPLINE §the-deploy-window).

alter table public.drivers
  add column if not exists email_source text;

alter table public.drivers drop constraint if exists drivers_email_source_check;
alter table public.drivers add constraint drivers_email_source_check
  check (email_source is null or email_source in ('mcleod', 'manual'));

comment on column public.drivers.email_source is
  'Who owns drivers.email. ''mcleod'' = the TMS sweep wrote it (from McLeod name_of_spouse, char(28)).
   ''manual'' = the office typed it in Silvicom 360; the sweep never overwrites THAT COLUMN, and fills
   it only when email is null. NULL = written before 0723, origin not recorded. D-ORC114.';

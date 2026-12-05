-- Silvicom 360 — 0720 D-ORC93: a driver's consent fact records WHICH of our numbers it came through
-- (docs/plans/architecture/OPERATIONS-ORCHESTRATOR-PLAN.md D-ORC93; lane M).
--
-- ── WHAT GAP ─────────────────────────────────────────────────────────────────────────────────────────
-- D-ORC93 files a third toll-free number for the signed form plus the spoken script (CN2), and leaves
-- +1 877 503 0525 as it is: its filing names the spoken script only. Once there are two driver numbers, a texts
-- grant is usable only from a number whose filing covers how it was given — a CN1 form grant never from the 877.
-- And a STOP or START is said TO one number. Today a `driver_contact_consents` row (0713) names the driver's phone
-- and no number of ours, so "which of our numbers may text this driver, and which number did they STOP" has no
-- answer. That is the line's next step (`driverConsentLinks.ts`, `driverConsentForm.ts`).
--
-- ── THE COLUMN ───────────────────────────────────────────────────────────────────────────────────────
-- `via_number`: our number the fact came through, `+1` and ten digits as `phone` is held.
--   · `sms_start` / `sms_stop` / `reply`: the number the driver's text was sent TO (the inbound webhook's `to`).
--   · `web_form`: the number whose filing names the form, when the form was signed.
--   · `verbal`: the number the line agreed for the driver as the office recorded the read script.
--   · `office`, `call`, `driver_app`: null when the fact names no number of ours (the driver told a person, a
--     call, the app's control). A null revocation still revokes on every number; the line's reader decides that,
--     never this column.
-- Recorded, not derived from `method`: which number a filing names can change (a number replaced, a second form
-- number), and this row is evidence for four years — it keeps the number as it was at that moment.
--
-- Rows before this migration stay null: every one of them came through the 877 or through no number. No backfill
-- is written, because an UPDATE is exactly what this table's guard refuses (DC010), and that is the point.
--
-- ⚠ DEPLOY WINDOW: a new NULLABLE column with no default. Old code inserts without it (null, allowed) and reads
-- `select` lists that do not name it, so old code meets the new schema unchanged. Its writers and the line's reader
-- ship in a later merge, after this is on production (`lint:migration-ordering`, D-ORC63).
-- The guard (0713, `to_jsonb(new) - 'driver_id'`) covers the new column with no change: it is never edited.
--
-- Rollback: alter table public.driver_contact_consents drop column via_number;  (refused by nothing; loses the
-- numbers recorded since, which is why it is only for before the writers ship).

alter table public.driver_contact_consents
  add column if not exists via_number text
  constraint driver_contact_consents_via_number check (via_number is null or via_number ~ '^\+1[2-9][0-9]{9}$');

comment on column public.driver_contact_consents.via_number is
  'D-ORC93: our number this grant or revocation came through (+1 and ten digits) — the number a START/STOP/reply was sent to, the number whose filing named the signed form or read script. Null when the fact names no number of ours (office, call, app) and for rows before 0720. Evidence: never edited.';

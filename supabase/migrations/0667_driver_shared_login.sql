-- Silvicom 360 — 0667 a roster record that is not a person: a shared Samsara login the follow-up
-- desk must not call (docs/plans/maintenance/WARNING-DESK-V2-PLAN.md A3, Q-WD17)
--
-- ── WHY ──────────────────────────────────────────────────────────────────────────────────────────
-- Shop staff drive trucks on a shared Samsara login ("Mechanic On The Road"). Its hours-of-service and
-- driving events open follow-up lines like anybody's, and the desk then asks the office to phone a
-- driver who does not exist. Q-WD17 (owner ruling 2026-11-28, "as recommended") chose (a): the roster
-- says which record is not a person, and the desk skips it. A list of names inside the desk would be a
-- second source of truth about who our drivers are (CLAUDE.md, no workarounds).
--
-- ── WHAT ─────────────────────────────────────────────────────────────────────────────────────────
-- One boolean on `drivers`, false for every row, so nothing changes until somebody flips the switch on
-- the driver page. Not a status: a shared login is still a row Samsara syncs, still on trucks, still in
-- fuel attribution — only the desk's "call this person" question reads it.
--
-- ── ORDER ────────────────────────────────────────────────────────────────────────────────────────
-- The column ships alone. Its readers (the driver page's switch, the roster's Samsara subject read, the
-- desk's evaluator) follow in their own merge: on staging `migrate-staging` may apply this before or
-- after Railway serves code, and in a release new schema serves old code for the deploy minutes
-- (docs/MIGRATION-DISCIPLINE.md §the-deploy-window). `add column ... default false` on Postgres 11+ is
-- metadata-only: no table rewrite, no long lock on a table every page reads.
--
-- RLS: unchanged. `drivers` already has row level security; a new column inherits its policies.

alter table public.drivers
  add column if not exists is_shared_login boolean not null default false;

comment on column public.drivers.is_shared_login is
  'A shared login (e.g. "Mechanic On The Road"), not a person: the follow-up desk opens no line for it (WARNING-DESK-V2-PLAN Q-WD17).';

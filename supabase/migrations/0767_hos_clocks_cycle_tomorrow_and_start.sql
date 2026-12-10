-- 0767 — two more of Samsara's cycle fields, beside the four clocks the board already keeps
-- (DISPATCH-WORKERS-PLAN DSW-S2a, O12, E48, RES-3).
--
-- ── WHY ─────────────────────────────────────────────────────────────────────────────────────────────
-- `/fleet/hos/clocks` answers each driver's `clocks.cycle` with three fields; 0450 keeps one of them
-- (`cycleRemainingDurationMs`). The other two are what a dispatcher reads before planning a load that starts
-- tomorrow (E48, Samsara's API reference read 2026-12-09; the shape was confirmed on our own fleet in
-- SMART-FUELING-PLAN §HOS):
--   · `cycleTomorrowDurationMs` — the cycle time the driver will have at the start of tomorrow, once today's
--     oldest day rolls off. Without it the dispatch workers' RES-3 would have to recompute the 70-hour cycle from
--     eight days of duty periods, which is the hours model's job (LOG-17, §5.10) and not a fact to restate.
--   · `cycleStartedAtTime` — when the current cycle began, i.e. the last 34-hour restart.
-- The samsara module owns `driver_hos_clocks` (layer raw, sealed to it by check-table-access.mjs), so the columns
-- are made here and written by its own collector (O12).
--
-- ── DEPLOY WINDOW ───────────────────────────────────────────────────────────────────────────────────
-- Two nullable columns, no default. Today's collector upserts its full row without them, which leaves them null:
-- old code meets new schema unharmed. The collector starts writing them in the NEXT merge (lint:migration-ordering),
-- and until a poll writes a row, null means "not read yet", never "no time left".
-- Rollback: drop the two columns.
-- raw-access-waiver: this migration adds two columns to the samsara module's own raw table; it reads no row of it.

alter table public.driver_hos_clocks
  add column if not exists cycle_tomorrow_ms bigint,
  add column if not exists cycle_started_at timestamptz;

comment on column public.driver_hos_clocks.cycle_tomorrow_ms is
  '0767 (DSW-S2a, O12): Samsara clocks.cycle.cycleTomorrowDurationMs verbatim — cycle time at the start of tomorrow; null = not sent or not read yet.';
comment on column public.driver_hos_clocks.cycle_started_at is
  '0767 (DSW-S2a, O12): Samsara clocks.cycle.cycleStartedAtTime — when the current cycle began; null = not sent or not read yet.';

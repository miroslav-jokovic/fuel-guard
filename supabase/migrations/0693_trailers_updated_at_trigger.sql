-- 0693 — `trailers.updated_at` moves when a trailer changes (INTEGRATION-API-PLAN API-4t). Renumbered from 0691, taken by 0691_ops_engine.sql (and 0692 by the orchestrator's messaging lane) while this waited.
--
-- ── THE GAP ──────────────────────────────────────────────────────────────────────────────────────
-- 0030 gave `trailers` an `updated_at timestamptz not null default now()` and never the trigger that
-- moves it. Every sibling table the partner API serves has one (`trg_vehicles_updated`,
-- `trg_drivers_updated`, `trg_loads_updated`, `trg_ftxn_updated` — `set_updated_at()` from 0002), and
-- no writer in the API or the web stamps the column by hand (measured 2026-12-02: none of the 26
-- `from("trailers")` call sites names it). So on every trailer the column has said "created" ever
-- since, whatever happened to the row afterwards.
--
-- That was harmless while nothing trusted it. `/v1/trailers` will: a partner syncs with
-- `?updated_since=`, and a trailer edited yesterday whose `updated_at` still reads its creation day is
-- a change the partner never hears about — silently, which is the failure the plan exists to avoid.
--
-- ── WHY THIS SHAPE ───────────────────────────────────────────────────────────────────────────────
-- The same trigger, function and naming the siblings use, so a reader of the schema finds one rule.
-- `drop trigger if exists` first: production's catalog has drifted from the migrations before
-- (0422/0423), and a same-named trigger added there by hand must not make this file fail.
--
-- Existing rows are left as they are. Back-filling `updated_at = now()` would announce every trailer
-- as changed today, and nothing records when each one really last changed; the first real edit after
-- this migration moves the row, which is the truth from here on.
--
-- Its reader (`/v1/trailers`, API-4b) ships in a later merge (lint:migration-ordering, and the deploy
-- window in docs/MIGRATION-DISCIPLINE.md): this file changes no column, so no code can depend on it early.

drop trigger if exists trg_trailers_updated on public.trailers;
create trigger trg_trailers_updated before update on public.trailers
  for each row execute function set_updated_at();

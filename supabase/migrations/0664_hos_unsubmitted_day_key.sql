-- Silvicom 360 — 0664 logs not submitted: one warning per driver-day, and the lines rebuilt from them
-- (docs/plans/maintenance/WARNING-DESK-V2-PLAN.md A1, D-WD19/D-WD20)
--
-- ── WHAT WENT WRONG ──────────────────────────────────────────────────────────────────────────────
-- Samsara restamps the CURRENT day's "logs not submitted" violation on every read. The collector keyed
-- that warning on the restamped time, so each hourly re-read of today landed as a new warning:
-- 2,393 `hos_unsubmitted` rows for 493 driver-days on production (2026-11-28). 102 of the desk's 227 open
-- lines were these, each saying "31 times". The collector now keys the warning by the driver's DAY
-- (`hosViolationRow`, same merge). This migration removes what the old key left behind.
--
-- ── 1. THE DUPLICATE WARNINGS ────────────────────────────────────────────────────────────────────
-- A day's own row is dated at the start of the driver's day, which is a midnight and so falls on a whole
-- hour (06:00:00.000 UTC for Central time, 05:00 for Eastern…). Every restamped copy carries the read's
-- minutes, seconds and milliseconds (13:43:32.992). So: delete each `hos_unsubmitted` warning whose time
-- is not on a whole hour. For a day still in progress the next hourly read writes its day row again under
-- the new key, so nothing is lost for longer than an hour. `samsara_warnings` is the collector's 90-day
-- staging, not evidence (it is in RETENTION_RULES, not RETENTION_FORBIDDEN).
--
-- ── 2. THE LINES BUILT ON THEM ───────────────────────────────────────────────────────────────────
-- An open line cannot be recounted in place: `refresh()` keeps the larger of the old and new count, on
-- purpose, so a line's count never drops when its oldest warnings are pruned. So each OPEN
-- `hos_unsubmitted` line that NOBODY HAS ACTED ON is deleted, and the next tick opens again whatever the
-- clean warnings justify at the new rule (5 days in 7, Q-WD13). A line with even one
-- `follow_up_actions` row is left exactly as it is: that row is the record of who called which driver
-- (D-WD9), and deleting its line would cascade it away. On 2026-11-28 production had no action at all,
-- so every one of the 102 qualifies. `follow_ups` is not in RETENTION_FORBIDDEN. Without the `not exists`
-- the delete would not quietly take a record with it: the cascade to `follow_up_actions` hits its
-- append-only trigger (WD011) and the whole migration fails — measured in the matrix by removing it.
--
-- ── THE DEPLOY WINDOW ────────────────────────────────────────────────────────────────────────────
-- A release applies this before the new code serves (docs/MIGRATION-DISCIPLINE.md). If the old
-- collector's hourly HOS read falls in those minutes, it writes one restamped row per driver for today and
-- may reopen a line at the old 3-in-7. That row is never a whole hour, so re-running this file's step 1
-- removes it. The counts on such a line are right (one row per day plus today), only the rule is the old
-- one. Measured risk: one hourly read in a ~9-minute window, ≈ 15%.
--
-- cross-module-waiver: one correction across the collector's staging (`samsara_warnings`, owner samsara)
-- and the desk's lines (`follow_ups`, owner followups). Both sides are the same bug, and fixing one
-- without the other leaves the desk wrong.
-- raw-access-waiver: `samsara_warnings` is touched only by this one-time DELETE of the collector's own
-- duplicate rows. The samsara collector consents as its owner. No function or view reads it.
--
-- Rollback: none needed. The deleted rows are duplicates and untouched derived lines, and the collector
-- and the evaluator write them again from Samsara.

delete from public.samsara_warnings
 where kind = 'hos_unsubmitted'
   and source = 'hos'
   and date_trunc('hour', happened_at) <> happened_at;

delete from public.follow_ups f
 where f.rule_key = 'hos_unsubmitted'
   and f.status <> 'closed'
   and not exists (select 1 from public.follow_up_actions a where a.follow_up_id = f.id and a.org_id = f.org_id);

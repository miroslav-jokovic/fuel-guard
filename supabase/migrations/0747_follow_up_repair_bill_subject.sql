-- RW-B4a (REPAIR-WORKER-PLAN D-RW49, coordinator ruling 2026-12-09): a Follow-ups case may be about a repair bill.
--
-- ── WHY ──────────────────────────────────────────────────────────────────────────────────────────────
-- The `repair_bills` worker (RW-B4) hands a bill to a person whenever the match is not exact (D-RW37: nothing open;
-- Q-RW9: a credit; RW-B2's ladder reasons). People see hand-offs only as a Follow-ups desk row + the bell (owner
-- ruling). Measured on RW-B2's replay (301 bills): 55 hand-offs found no unit and 45 no store, so a case keyed on
-- the truck or trailer has nothing to hang on for a third of the bills. 0695's subject CHECK takes only
-- truck · trailer · driver · card · connector.
--
-- ── WHAT ─────────────────────────────────────────────────────────────────────────────────────────────
-- `subject_kind` gains `repair_bill`. Its key rides in `subject_samsara_id`, as 0695 did for `card` and
-- `connector`: the `repair_bill_mails` row's id (0743). A hand-off whose bill the matcher DID place on a unit is
-- raised on that truck or trailer instead (D-RW49), so the desk shows it beside the unit's other problems; the
-- `repair_bill` subject is for the bills that name no unit we can trust. 0653's open-problem unique index on
-- (org, rule, subject kind, subject key) dedups the new kind with no change: one open case per bill.
--
-- The column keeps its wrong name (`subject_samsara_id`): a rename is the four-step dance (MIGRATION-DISCIPLINE.md),
-- outside this step, as 0695 said. Its comment is brought up to date below.
--
-- ⚠ DEPLOY WINDOW: a widened CHECK. Nothing writes `repair_bill` in this merge; the first writer (RW-B4's hand-off)
-- ships after this is on staging (lint:migration-ordering). The shared list `FOLLOW_UP_SUBJECTS` gains the value in
-- the same PR because `follow-up-cases.test.mjs` pins the CHECK to it — the list is not a writer.
--
-- Rollback (only while no row carries it): restore 0695's CHECK —
-- `alter table public.follow_ups drop constraint follow_ups_subject_kind_check, add constraint
-- follow_ups_subject_kind_check check (subject_kind in ('truck', 'trailer', 'driver', 'card', 'connector'));`

alter table public.follow_ups drop constraint if exists follow_ups_subject_kind_check;
alter table public.follow_ups add constraint follow_ups_subject_kind_check
  check (subject_kind in ('truck', 'trailer', 'driver', 'card', 'connector', 'repair_bill'));

comment on column public.follow_ups.subject_samsara_id is '0653 (D-WD4): the subject''s key. Samsara''s id for a truck, trailer or driver; since 0695 also the canonical card id (subject_kind card) or the connector''s name (subject_kind connector); since 0747 the repair_bill_mails id (subject_kind repair_bill, REPAIR-WORKER-PLAN D-RW49). Name kept: a rename is the four-step dance.';

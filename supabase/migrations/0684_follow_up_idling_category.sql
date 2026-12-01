-- Silvicom 360 — 0684 idle texts IT5: the `idling` follow-up category
-- (docs/plans/maintenance/IDLE-TEXTS-PLAN.md D-IT11, D-IT12)
--
-- A follow-up line to CALL a driver opens only when an idle text did not work: the truck still idling
-- 30 minutes after the text, or three texted stops for one driver in seven days (D-IT12, Q-IT5). Those
-- lines are the desk's own kind — `follow_ups`, ruled by `follow_up_rules` — under a category of their
-- own, so the desk lists them on its Idling tab beside the stops and an admin can tune their rule. Both
-- tables CHECK the category (0653), so the one new word is added to each here. The lists below are
-- 0653's with `idling` appended; no migration between 0653 and this one redefines either CHECK.
--
-- ── WHY THE CODE FOLLOWS IN A SEPARATE MERGE ─────────────────────────────────────────────────────
-- The widened CHECK's first writer (the call-line rule) and the contract's `FOLLOW_UP_CATEGORIES` ship
-- in a later merge (`lint:migration-ordering`; the deploy window, MIGRATION-DISCIPLINE.md). Until it
-- lands nothing writes the category, and the contract keeps its four words so the desk does not draw a
-- second Idling tab beside the one it already has.
--
-- Rollback: restore 0653's category CHECKs (delete any `idling` rows from both tables first).

alter table public.follow_ups drop constraint if exists follow_ups_category_check;
alter table public.follow_ups add constraint follow_ups_category_check
  check (category in ('maintenance', 'safety', 'compliance', 'route', 'idling'));

alter table public.follow_up_rules drop constraint if exists follow_up_rules_category_check;
alter table public.follow_up_rules add constraint follow_up_rules_category_check
  check (category in ('maintenance', 'safety', 'compliance', 'route', 'idling'));

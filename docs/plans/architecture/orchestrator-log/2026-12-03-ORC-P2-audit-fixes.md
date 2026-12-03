# 2026-12-03 — ORC-P2 audit fixes (PR #2931): one-way handover, Q-ORC16, categorised keys

- **Branch:** `claude/orc-p2-idling-pilot`, with `origin/main` merged in after K6 (#2939) and the idling opt-out fix
  (#2941).
- **Migration:** none.
- **State:** the PR stays a DRAFT. Plan §8.3b (owner ruling 2026-12-03): P1 and P2 never ship in one release, so
  P2 waits until P1's parity week passes in production.

## What changed against the audit

- **`opted_out` outcome (typecheck break).**
  - The executor seam calls lane K's `opsExecutionOfDriverSend` rather than keeping a second mapping.
  - `opted_out` becomes a recorded hold and spends no attempt.
  - The stale "principal is not handed over" note is gone, since K6 hands it over.
- **One set of mode inputs.**
  - `modeInputsFromSwitches` (shared `ops/modes.ts`) is the one builder of `effectiveMode`'s inputs. The runner
    (`actOne`) and `idlingHandover.ts` both call it.
  - The handover therefore reads `pilotAll`. Before, a fleet-wide promotion would have had both paths message one
    driver.
  - Test: "the runner and idle texts never both own a truck, for every switch, mode, cap, pilot, holdout,
    fleet-wide pilot and promotion history". It spells the runner's side out field by field, so a builder that
    drops a field fails it.
- **D-ORC45, one-way.**
  - `idleTextsRole({ switches, handedOver }, vehicle)`. `handedOver` is `playbookEverPastWatch` (ops readers): any
    `ops_promotions` row for `idling` to `confirm` or `act`.
  - Once it is true, every stop in the org is held `handed_to_playbook` and idle texts sends nothing there again.
    A demotion, the breaker or a kill switch does not change that.
  - `watch_only`, `withPlaybookSends` and `withPlaybookDay` (the hand-back machinery) are deleted.
  - Test: "a demotion never hands sending back: back in Watch after a promotion, idle texts still sends nothing".
- **Q-ORC16, ruled: a STOP silences the app, for that category only.**
  - The gate's driver facts carry `optedOut`, the driver's `idling` opt-out (D-ORC37, `gatherIdleFacts`).
    `idleTextDecision` holds `stopped` on it before any channel is asked.
  - The number's own STOP (`consent: "stopped"`) now holds texting only. A number stopped after a training or
    safety text still gets idle reminders in the app.
  - The "open owner question" text is removed.
- **Case category.** It is `idling` (`IDLE_MESSAGE_CATEGORY`, in FOLLOW_UP_CATEGORIES since C4). The labelled
  `maintenance` workaround is deleted.
- **Live app.** `world.ts` asks messaging's `driverAppLive`, which uses `isDriverAppLive`. Its own copy of the
  7-day rule is deleted.
- **Template keys.** `idleMessageTemplateKey(kind, "app" | "text")` gives `idling.app.<kind>` and
  `idling.text.<kind>`, so a STOP to either records the `idling` opt-out.

## Still P2b (unchanged, named)

- The SMS fallback after an unread app message, through `messageReadState`.
- The call line through `followups.open_case`.
- The episode tier split out of IDLE-TEXTS (D-ORC45's "the signal"). Until then, IDLE-TEXTS set to `off` also stops
  the playbook's signal.

# 2026-12-04 — lane M: the `messaging.notify_driver` executor

Answers lane K's handoff in `2026-12-04-orc-w1-turn.md` ("`messaging.notify_driver`'s executor needs `precheck`").
Until this, `opsRegistry.ts` registered no messaging executor: every Shadow message read `wouldStop: unchecked`,
and any mode above Watch would have held `no_executor`. So idling could not go above Watch.

## What landed

- `orchestration/notifyDriverExecutor.ts`, registered in `opsRegistry.ts` (one line, per ORC-K3).
  - `execute` calls `notifyDriver` (app + text together, D-ORC55/D-ORC65) with the carrier's name (B6), the policy as
    author (`a.principal`), and the ops action's id on both ledger rows.
  - `precheck` (D-ORC110) asks the same doors read-only and returns the reason a send would stop, or null.
- **No rule is restated.** The line's gates (configured, the number's row, the driver's own grant for the number
  (#3035), the hours at the truck) moved into `lineGates`. `driverLineTexter.send` runs that first, and the new
  `check` runs only that. `textDriver` and `messageDriver` split out their preflights the same way
  (`textDriverPrecheck`, `messageDriverPrecheck`). So Shadow and a real send answer from one list each.
- The fold is `notifyWouldStop` (shared, pure). The outcome mapping is `opsExecutionOfNotify`:
  - opted out → `held(opted_out)`;
  - a held channel → `deferred`, even when the other channel sent (together). The retry is safe because the sent
    channel answers `replayed`. Quiet hours wait until `nextSmsWindow` at the line's own zones;
    `error_before_send` waits 5 min;
  - reached → `succeeded`;
  - uncertain → `unknown`;
  - otherwise → `failed`.

## Idempotent through ops_actions

The playbook picks `messageId` from the run (`idlingMessageId(run.id, kind)`). Each channel claims its ledger key
(`driver_app:<id>`, `driver_sms:<id>`) before the provider is called. So a re-claimed run that replays the action
answers `replayed` on each channel and sends nothing twice. The executor itself remembers nothing.

## What this does NOT do

- **Idling stays in Watch.** Raising the mode is the owner's act (D-ORC11), and IDLE-TEXTS is still the system of
  record. Raising idling while IDLE-TEXTS also sends would text the driver twice. That is the switch-over's
  question, not this executor's.
- Staging has no `TELNYX_API_KEY` (see `2026-12-04-ORC-CN0.md`), so a staging Shadow run reads `texting_off` for
  every text. That is a correct answer about staging, not a defect.

## Proven by

- `notifyDriverExecutor.test.ts` — "a text out of hours defers to the window at the truck, even when the app posted
  (together, D-ORC55)", "precheck asks the channels' doors and never sends (D-ORC110)".
- `textDriver.test.ts` — "answers null for a text that would go, and neither claims a ledger row nor calls Telnyx".
- `driverMessagingContract.test.ts` — "an opt-out stops both; a text out of hours stops the message even when the
  app would post (together)".

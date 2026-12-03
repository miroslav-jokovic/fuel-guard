# 2026-12-03 — audit fix: a STOP to an idle text now opts the driver out of idling (D-ORC37)

- **Branch:** `claude/orc-fix-idling-optout`, from `origin/main` 51ff7bf46.
- **PR:** see the PR that carries this file.
- **Migration:** none.

## The defect (HIGH)

D-ORC37's per-category STOP never applied to idling.
- `driverMessageCategory` reads a template key's namespace (`<category>.<name>`).
- The idling playbook planned `idle_text_<kind>`, and IDLE-TEXTS' own send (`idleTextsSend.ts`) passed no key.
- So a driver's STOP to an idle text stopped the number but wrote no `driver_message_optouts` row. The app
  channel, once P2 uses it, would have kept sending idle reminders after a STOP.
- ORC-M4's log ("For other lanes", P2b items 1 and 8) named the same gap.

## What changed

- **One key builder.** `idleMessageTemplateKey(kind, channel)` in `packages/shared/src/idleTexts.ts` returns
  `idling.<channel>.<kind>` through `driverMessageTemplateKey`. `IDLE_MESSAGE_CATEGORY` is `idling`, the
  `FOLLOW_UP_CATEGORIES` member C4 added. Both idle senders use it, so no sender spells the key by hand.
- **The playbook** (`playbooks/idling/runtime.ts`) plans `idling.text.<kind>`.
- **IDLE-TEXTS' send** (`idleTextsSend.ts`):
  - It passes `{ driverId, templateKey }` to the driver line. The ledger row is then tied to the driver, and a
    STOP reads the `idling` category back from it.
  - It reads the driver's `idling` opt-out after the live re-check and before the line, and holds `stopped`.
- **The gate's facts** (`idleTextsFacts.ts`): a driver opted out of `idling` is judged `consent: "stopped"`.
  - The gate then holds `stopped`, final for the stop, in IDLE-TEXTS and in the playbook alike, since both
    read these facts.
  - So the gate holds before an action is planned. The action's own refusal (`opted_out`) stays the backstop.
- **Old key readers:** none. `git grep` over api, web, shared, SQL and scripts found `idle_text_` only as table
  names (`idle_text_settings`) and in a test that pins `idle_app_first` as uncategorised. That test stays true.

## The Samsara governor (LOW): recorded, not built

`samsaraGovernor.ts` keeps its buckets in an in-memory Map per process, so "half of Samsara's limit" is not
fleet-wide.
- A fleet-wide bucket needs a new table and a database call on every governed read. That is more than this fix
  should carry, so nothing works around it.
- The file's comment now says plainly that the bucket is per process, what holds today, and what removes the
  limitation.
- **Q-ORC20** in the plan's §7 gives the candidates (a database bucket, a shared cache, a per-process share)
  and recommends (a).

## Tests

- `driverOptOuts.test.ts`: "a STOP reply to an idling text opts the driver out of idling messages".
- `idleTexts.test.ts`:
  - "an idling send to an opted-out driver is held": the gate's hold, the send's own hold, and another
    category left alone;
  - "writes the text's ledger row with the driver and the categorised key a STOP reads back (D-ORC37)".
- `playbooks/idling/idling.test.ts`: "plans the message under a categorised template key, so a STOP to it opts
  the driver out of idling (D-ORC37)".

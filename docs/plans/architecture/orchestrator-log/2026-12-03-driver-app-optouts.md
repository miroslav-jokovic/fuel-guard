# 2026-12-03 — The driver app's own opt-out control (D-ORC37, after ORC-M4)

- **Step:** the "driver app lane" item ORC-M4's log left open: the in-app "Stop these reminders" control.
  Branch `claude/affectionate-gates-dby3ew`, from `origin/main` `51ff7bf`.
- **Migration:** none. `driver_message_optouts` (0702) already takes `source: driver_app` with either state.

## What it is

| Piece | Where | What it does |
|---|---|---|
| The contract | `packages/shared/src/driverMessagingContract.ts` | `driverMessageChoices(facts)`: every category in `FOLLOW_UP_CATEGORIES` order, `receiving`, `stoppedBy: text \| app`, `since`. Same newest-fact rule as `optedOutCategories`, so the list and a send's refusal cannot disagree. Request and response schemas for the route. |
| The route | `apps/api/src/modules/driver-app/routes/meMessageChoices.ts`, mounted in `me.ts` | `GET /api/me/message-choices` → `{ driverId, choices }` for the token's driver. `POST` `{ driverId, category, state }` writes one fact through messaging's `recordDriverMessageChoice`, `source: driver_app`, and audits `driver.message_category_stopped` / `_resumed`. A choice already in force writes nothing. |
| The gate | same file; `ROLE_LIST_WAIVERS` in `apps/api/src/testing/routeLedger.ts` | `requireOrg` + `requireRole("driver")`, the driver app's role test. The driver is the TOKEN's (`resolveDriverId`, active only). A body naming another driver id is 403 `not_your_driver_record`. |
| The reader | `messaging/communicationsOptOuts.ts` `driverMessageChoicesFor`, exported from `messaging/index.ts` | The same `readFacts` the send check uses, for one driver. |
| A message's category | `messaging/messages.ts` `getThread`; `messageSchema.category` in `messagesContract.ts` | A message with no human sender gets its category from its own ledger row (`communications`, `driver_app` outbound, `provider_message_id` = the message id, `driverMessageCategory(template_key)`). Nothing new is stored. |
| The app | `apps/driver/app/messages/[id].tsx`, `app/message-settings.tsx`, `src/features/messages/useMessageChoices.ts`, More › Settings › Company messages | Under the newest received message of each category: "Stop these reminders" (a confirm sheet), or "You stopped … messages · Turn back on". A settings list with one switch per category. Both screens sit behind the motion lock (`DrivingLock`); every control is ≥ 48pt (`Button sm`, `ToggleRow` 56pt). |

## Decisions taken

- **The route lives in driver-app, not messaging.** `/api/me` is the driver phone's BFF, and `driver-app → messaging`
  is an allowed edge. The table stays messaging's; the route only calls messaging's reader and writer.
- **The body names the driver, and the server checks it.** Identity still comes from the token. The id is a
  check that the screen the driver tapped was loaded for the person now signed in. On a shared truck phone that
  changed hands between the read and the tap, the tap would otherwise be recorded as the other driver's word, in
  a table that is never edited.
- **The write is direct, not queued in the outbox.** A driver who stops a reminder must see whether it took.
- **A repeated choice writes nothing.** Double taps and retries add no second fact.
- **The app may resume a category a text's STOP stopped.** The newest fact is the driver's latest word, and here
  they are signed in as themselves. It lifts the category only. The number's own STOP (`driver_text_numbers`)
  is untouched, so texts stay off until START. The converse is unchanged from M4: a START never lifts an app
  opt-out (`categoriesStartLifts`).
- **Company messages is its own screen, not part of Notification settings.** Those switches are push mutes
  (the message still arrives, quietly, in the app only). These stop the message on every channel.

## Open questions

- **Q1. May a driver stop SAFETY messages?** M4's table and STOP accept every case category, and so does this
  control. Notification settings, by contrast, keeps some kinds always on (`NON_MUTABLE_CATEGORIES`: a
  cancelled load, system notices) and labels them "safety-critical".
  - (a) Keep every category stoppable, as D-ORC37 is written. A playbook that must reach the driver anyway
    escalates to a person (the desk's call script).
  - (b) Lock `safety` in the app's list and refuse it in the route. A text's STOP would still record it.
  - **Recommendation: (a)** until counsel's review (Q-ORC4) says otherwise. (b) would make the app refuse what a
    text accepts, and that difference is hard to explain to a driver.

## What a driver sees today

- **The message action needs a categorised template key.** M4's log, lane P item 1: P2's `idle_app_first` keys
  are uncategorised. Until P2b sends `driverMessageTemplateKey("idling", "app.first")`, no message in a thread
  carries a category, so the "Stop these reminders" action appears on nothing.
- **The Company messages list works now.** It shows text STOPs already recorded.

## Proven by (test titles)

- `apps/api/src/modules/driver-app/routes/meMessageChoices.test.ts`:
  - "refuses a choice naming another driver's id, and writes nothing"
  - "refuses a login with no active driver record, and anybody who is not a driver"
  - "reads every category for the token's own driver, and names that driver"
  - "stopping writes one driver_app fact on every channel, audited; a second tap writes nothing"
  - "resuming writes a resumed row, and both driver actions then send again"
- `apps/api/src/modules/messaging/routes/messages.test.ts`:
  - "a message with no human sender reads its category from its own ledger row; a person's message never has one"
- `packages/shared/src/driverMessagingContract.test.ts`:
  - "the app's list reads every category by the same newest-fact rule a send checks, and says which act stopped it"
- That a START leaves an app opt-out alone stays pinned by M4's "a START resumes what the line's STOP opted out
  of, and leaves an opt-out from the app's own control" (`messaging/actions/driverOptOuts.test.ts`).

## Shipping

- The API change reaches staging on merge and production with the next release.
- The app's controls reach drivers only through the stores (`driver-store.yml`).
- An older app ignores the new `category` field. A new app on an older API reads `category: null` and shows no
  action. Either order is safe.

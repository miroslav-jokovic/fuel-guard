# 2026-12-03 — Q-ORC21 built: the on-call gap is named, offered a code, and never silent

- **Ruling:** Q-ORC21 (a) (orchestrator-log `2026-12-03-rulings-q16-q23.md`). Branch `claude/orc-q21-on-call-numbers`.
- **No migration.** The texts still go only to confirmed, unstopped numbers (`notification_contacts`, 0598).

## What changed

- **One rule, `onCallTextGaps`** (`packages/shared/src/onCallNumbers.ts`): who is on call is whoever comes in
  through the urgent alert's on-call door (`followUpOnCallDoor`: `FOLLOW_UP_ON_CALL_ROLES` on the on-call desk),
  asked with `alertMemberCanReceive`. Each is listed with a reason: `no_number`, `not_confirmed` or `stopped`.
- **Settings › Notifications:** the urgent follow-up card lists them (`onCallWithoutNumber` on the routing view;
  `OnCallTextGaps.vue`).
  - "Send confirmation code" → `POST /api/alert-routing/on-call/:userId/code`. It calls the EXISTING
    `startAlertPhone` with the number on file (the person's own unconfirmed row, else their roster row's
    `drivers.phone`), and audits `alerts.code_sent_for_member`.
  - Refused for a STOP, a confirmed number, somebody not on call, or no number on file.
  - The roster reader (`readMemberRosterPhones`) is injected from `app.ts`, because `roster -> messaging` exists.
- **Consent where the code is typed.** The office can now send the code, so `POST /api/me/alerts/phone/confirm`
  requires `agreed: true`, and My alerts shows the consent words and box beside the code.
- **Daily briefing (ORC-R1):** a new figure, "on-call numbers", read from `readOnCallTextGaps`.
  - It names them to readers who can open Settings › Notifications.
  - Briefings stored earlier read `onCallWithoutNumber: null`.
- **Escalation:**
  - `sendAlerts({ textFallback: true })`: anybody a rung would text who has no confirmed number gets push (the
    bell, which delivers to devices) and email instead. The result counts `textsAsked` and `textsUnreachable`.
  - `ringRung` reports `textReachedNobody`.
  - `nextRung(..., { pullForward })` is rule 5b. `climbCase` takes the next rung in the same tick, each rung its
    own versioned write. At the top of the ladder it logs a warning.

## Tests

- shared: `onCallNumbers.test.ts`, `briefings.test.ts` ("the on-call people an urgent text cannot reach"),
  `followUpEscalation.test.ts` ("a rung whose text reached nobody pulls the next rung forward, and never past the top (Q-ORC21)").
- api, all org-scoped:
  - `messaging/onCallNumbers.test.ts`;
  - `routes/alertRouting.test.ts` ("on call without a confirmed number (Q-ORC21)");
  - `alertRouting.test.ts` ("tells the on-call people it would text, who have no confirmed number, by push and email instead, and says so");
  - `escalation.test.ts` ("a rung whose text reached nobody climbs to the next rung in the same tick, never silently (Q-ORC21)");
  - `escalationScheduler.test.ts`, `briefings/figures.test.ts`, `roster/memberRosterPhones.test.ts`.
- web: `AlertRoutingSection.test.ts` (the card, the button, consent at the code step). e2e-apply
  `settings.onCallNumbers.spec.ts`: "an admin sends an on-call safety manager a confirmation code from the urgent follow-up card".

## Known limits

- A pulled-forward rung is lost if the process dies between two rungs in one tick. The push and the email for
  the first rung have already gone, and the next tick takes the rung on its own minutes.
- A tab opened before the deploy and still on the old My alerts page gets a 400 when it confirms without
  `agreed`. Reloading the page fixes it.

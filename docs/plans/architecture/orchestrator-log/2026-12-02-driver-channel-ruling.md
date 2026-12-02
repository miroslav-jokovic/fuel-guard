# 2026-12-02 — drivers are messaged through our driver app and SMS, not Samsara

**Owner ruling (Miki, 2026-12-02):** the orchestrator messages drivers through Silvicom 360's own driver app
and SMS (the Telnyx driver line). Samsara is a data source only; nothing is sent through Samsara's in-cab
messages. The plan as first written (PR #2888) said "Samsara driver app first, SMS second", and Q-ORC4 was
ruled on that text. The plan was never updated after the ruling. It came to light when the management
briefing PDF repeated the Samsara wording.

## What changed in `../OPERATIONS-ORCHESTRATOR-PLAN.md`

- **D-ORC18** rewritten: our driver app (thread message + push) → SMS (consented `agreed` numbers, quiet
  hours, STOP honoured) → a call by a person. Same order as the Q-ORC4 ruling, with our app in Samsara's place.
- **D-ORC15** rewritten: delivery/read state comes from our own tables (`thread_participants.read_seq`, push
  outcome, Telnyx delivery webhook, inbound replies). The Samsara send-and-poll reconciliation is dropped.
- **D-ORC16** stays, but only for Samsara READS that playbooks add. It is off the messaging path.
- **Q-ORC3 withdrawn.** The Samsara Read + Write Messages scope is not needed. The token stays read-only.
  **ORC-M2 and ORC-P2 no longer wait on any owner action.**
- **ORC-M2** is now actions `messaging.message_driver` (app) and `messaging.text_driver` (SMS), both in the
  messaging module. Lane M owns `apps/api/src/modules/messaging/actions/**`, and no longer owns
  `modules/samsara/actions|messages/**`.
- **ORC-P2:** the channel is our app, then SMS. D-ORC21.1, the glossary, §6 costs, D-ORC29's phase-1 row, the
  research row and §10's questions 3 and 7 are marked accordingly.
- The example action key in `packages/shared/src/capabilities/action.ts` and two tests changed from
  `samsara.message_driver` to `messaging.message_driver`, so no builder copies the old key.

## For other lanes

- **Lane M (Cyan):** build ORC-M2 to the new row. Do not start `modules/samsara/actions/**`.
- **Lane P (Purple):** ORC-P2 waits on M2 + IT6 + Q-ORC5 only.
- **Outside this plan:** `docs/plans/maintenance/REPAIR-SEARCH-PLAN.md` Q-IRS11 still plans to send a repair
  shop to the driver through Samsara's "Write Messages". The same ruling likely applies there. That plan's
  owner should confirm and amend it. It is not changed here.

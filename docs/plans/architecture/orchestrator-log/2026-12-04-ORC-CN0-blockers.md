# 2026-12-04 — ORC-CN0 blockers from the coordinator's quality audit (lane M)

**Audit:** PR #3016. **This PR:** migration **0717**, ready to merge in number order (0714 is W1a; 0715–0716 are on main). CN1's form moves
to **0718** behind it (its own PR).

## B3 — a driver texted twice for one action: fixed

`textDriver` looked for its `driver_sms:<messageId>` row, called Telnyx, then wrote the row, non-strict. Two runs of
one action at once both found nothing and both texted.

- The line now writes the ledger row **first**, strict, `queued`, then **claims** the send with the ledger's own
  once-per-key event (`send:attempt`, locked per message, 0694). Only the run whose claim is written calls Telnyx;
  the other answers `replayed`. A ledger error throws before any send.
- The row could not learn Telnyx's id afterwards (communications are never edited, CM010), and the delivery receipt
  finds its row by that id. **0717** lets `provider_message_id` be set once, from empty, alone; nothing else changes.
- The early "already in the ledger?" check now asks for the claim, not just the row: a row whose claim never landed
  sent nothing, and its retry must send.
- Test: *"two sends of one message at the same moment text the driver ONCE; the other is a replay (B3)"*.

## B4 — revocation: built

- **Office:** "They asked us to stop" on the driver's page, beside Record verbal consent. Texts, automated calls or
  both, and what they said. Each is an `office` revocation naming who heard it; a texts stop also stops the number on
  the line, so only the driver's own START lifts it. **Open to anybody who can see the row** (Dispatch view), not only
  managers: honouring a stop never harms the driver, and "any reasonable means" is not met if the person who took
  the call must find a manager. `POST /api/driver-consent/:driverId/stop`.
- **Replies:** `isOptOutIntent` reads "don't text me", "no more messages", "take me off your list", "leave me alone"
  — opt-outs with no STOP keyword (the keyword cases were already STOP). It stops the number exactly as STOP does,
  and its facts say `reply`, not `sms_stop`. Unclear refusals of contact read as an opt-out; an ordinary reply
  ("don't worry, it's the reefer", "call me when you can") does not. The driver's START lifts a reply opt-out too.

## B5 — the worker's message names its category: done

`notify_driver`'s `templateKey` is required and must be `<case category>.<template>` (`idling.first`), because the
driver's category opt-out reads the category from that key.

## B6 — carrier name and STOP, in code: done

`frameDriverText(carrier, text)` leads every worker text with the carrier's name and ends it with "Reply STOP to
end." unless the text already does either. No carrier name, no text (`refused: no_carrier_name`). The caller hands
the name in (messaging may not import org) — the worker's wiring passes `getCarrierIdentity`'s name.

## SHOULD-FIX items done here

- The number's STOP state is read again right before the send (and before the claim, so a claim is never written for
  a text that then cannot go).
- A throw inside `notify_driver` is `held(error_before_send)`, not `uncertain`: every throw comes before the provider
  call, so nothing went and the next wake may retry.
- 0713's consents move between drivers only when `merge_driver_v2` is on the call stack. (0264's
  `fuelguard.merging_driver` flag is set only around the merge's final delete, after the moves, so it cannot be used.)
- The verbal panel shows the number being consented.

## SHOULD-FIX items NOT done yet (next, own PR)

- GET returns the exact script words + version, POST echoes the version, a mismatch is refused.
- The send gate checks `contactAllowed` for that driver as well as `driver_text_numbers`.
- The training "agree" writes a consent row.

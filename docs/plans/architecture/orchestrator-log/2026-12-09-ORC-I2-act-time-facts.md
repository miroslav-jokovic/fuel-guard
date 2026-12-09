# 2026-12-09 — ORC-I2: why idling's Shadow count stood at 0, and the act-time fixes

Steps: PR 3213 (merged 0cedd78) and this PR. No migration.

## What the count said, and why it was right

`readShadowCount` reported 0 of 3 with the latest wrong fact on 12-08. Moving `OPS_SHADOW_COUNTS_FROM.idling` to
v2026.12.06 (live 2026-12-06T14:32:14Z, the release that carried the two 12-05 rail fixes) would not have
helped: the check found wrong facts on every day after it. So the date stays where it is until a release fixes
the remaining causes. Then the count starts from that release, under D-ORC118 (2).

## The check itself was wrong first (PR 3213)

Measured against production on 2026-12-09:

- **Pairings:** the read stopped at PostgREST's 1,000 rows. 70,534 pairings are open in the 12-06→12-09 window,
  because 65,345 rows in `driver_vehicle_assignments` never close. Truck 781's 14:15Z "wrong driver" was the
  cut-off page; the worker had the right driver.
- **Duty segments:** the read had no lower bound on `started_at`. That's ~3,100 rows per driver to keep ~11, 7.2 s
  for one day against the 8 s statement timeout, which it hit. It's now two index ranges.
- **Effect:** unverified facts dropped from ~70–120 a day to 0.

## The owner's ruling (2026-12-09, "proceed as proposed")

Two answers to the questions in the 12-09 report:

1. **A would-be message is judged against the ELD log as it stood at that instant.** That means the rows the
   collector had written by then, and the newest segment begun by then (the rail's own `eldStatusAt` rule). Samsara
   rewrites a day's log hours later, so judging by today's log calls a fact wrong that no read at that moment could
   have seen. Example: 12-09 01:42Z, where the "on duty" segment was written 43 minutes after the act.
2. **The guard checks the exact duty status the message names.** `PlaybookRuntime.usedDutyStatus`; the suppression
   holds `duty_disagree` unless the message's status, the live clock and the log all agree right before the act.

Phones are judged the same way: against the number the send's own door read at that instant (`detail.target.to`).
A step without that number is compared with the current `drivers.phone`, and a difference there is unverified,
not wrong. The two 12-06 phone findings were a number the office changed on 12-07.

## What remained after the check was fixed and the ruling applied

Wrong facts from v2026.12.06 live to 12-09 16:00Z:

| Day | Wrong | Kind |
|---|---|---|
| 12-06 (from 14:32Z) | 7 | 6 duty status (the message's status ≠ the log's, while the clock had moved to agree with the log), 1 position |
| 12-07 | 4 | 2 duty status, 2 positions 2 min 0.6–1.2 s old at the act |
| 12-08 | 2 | 2 duty status (12-08 23:39Z: the message said sleeper from a clock read 4 min earlier; the clock and the log said off duty) |
| 12-09 | 0 | — |

Both kinds are fixed here:

- **Duty status:** the `usedDutyStatus` hold above.
- **Position:** `POSITION_ACT_MARGIN_MS = 15 s`. The re-read must be that much inside `POSITION_FRESH_MS` at the check,
  because the step it guards lands up to about a second later.

Under the new guard, a duty wrong fact can only happen if the message, the clock and the log all agreed at the act
and the log written by then said otherwise. That is a contradiction, because the guard reads the same rows.

## Next

- Release this PR, then set `OPS_SHADOW_COUNTS_FROM.idling` to the instant that release went live. Three clean days
  from then.
- Consent (D-ORC83) is **not** recorded yet. See the next section.

## Consent: the company-driver seed is held

The seed is the owner's D-ORC121 attestation, run for every driver at once through `planAttestation` /
`recordAttestation`, the same path as the "Record existing consent" button. It planned 201 drivers to record and 5
without a usable number. But the roster cannot tell company drivers from owner-operators' drivers:

- `drivers.driver_type` and `pay_type` are unset on all 206 active drivers, and the carrier default is `company`.
- `vehicles.ownership_type` is unset on every truck.
- `mcleod_tractor_periods` is empty in production.

McLeod itself showed 17 active owner-operator units on 2026-10-05: 9 `pay_owner = B` (SCORELIL) and 8
`pay_owner = O`. Their drivers are 1099 drivers, and the owner's ruling sends them the signed form. Recording them
as W-2 employees would be a false statement in an append-only evidence table. So the seed waits for those drivers
to be marked `owner_operator` on the roster. The planner already leaves owner-operators' drivers out.

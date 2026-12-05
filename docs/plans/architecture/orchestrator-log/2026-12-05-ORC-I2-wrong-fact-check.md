# 2026-12-05 — lane P: the Shadow comparison reader and D-ORC118's wrong-fact check (PURPLE)

## What is built

- `readIdlingShadowComparison(admin, orgId, start, endExclusive)` is registered as idling's one line in
  `opsShadowComparisons`. It returns `{ agreed, workerOnly, ruleOnly, wrongFacts, unverifiedFacts }`.
  - Stops and verdicts come from `readShadow`, the same reader `orc:idling-shadow` prints.
  - **Agreed includes stops where both sides stayed silent**, on purpose.
  - `wrongFacts` and `unverifiedFacts` are new optional fields on `ShadowComparison`. GREEN words them in the email;
    `briefingsContract.ts` still has to carry them (GREEN's file).
- `checkStepFacts` (`idling/shadowFacts.ts`) re-reads each would-be text or call **as of the step's instant**:
  - truck: `vehicles.unit_number`;
  - driver: the step's driver = the facts' driver = the HOS driver;
  - pairing: `driver_vehicle_assignments` open on the truck at that instant;
  - duty status: the ELD segment in effect then (`hos_duty_segments`, through the new samsara-owned
    `readDutySegments`, D-SEP1);
  - idle minutes: from `idle_episodes.idle_since`, within 2 min;
  - place: the position must be fresh at the act (`POSITION_FRESH_MS`) and within `SAME_PLACE_METERS` of the stop's
    start;
  - phone: against `drivers.phone`, which is the current value because no history is kept.

  Each finding names the fact, both values and both sources. A record holding nothing for that instant is
  **unverified**, never counted as wrong.
- `orc:idling-shadow` prints every finding.

## First run on production (Shadow since 2026-12-05T12:17:31Z, read 12-05 ~21:00 UTC)

12-05 so far: 124 stops; the worker was woken on 29 (114 turns). Both texted 29, worker only 0, IDLE-TEXTS only 1,
agreement 99 %.

**Four wrong-fact findings, so by D-ORC118 (2) 12-05 does not count as a clean Shadow day:**

| Step (UTC) | Run | Fact | Used (source) | Recorded (source) |
|---|---|---|---|---|
| 14:44:49 | 2dd318d0 | duty status | on_duty (Samsara live HOS, read 14:42:45) | off_duty (ELD segment 00:44 → 15:12) |
| 16:28:49 | 0fc6186f | duty status | on_duty (live HOS, read 16:27:46) | off_duty (ELD segment 16:08 → 17:21) |
| 17:09:22 | 0fc6186f | duty status | on_duty (live HOS, read 17:07:44) | off_duty (ELD segment 16:08 → 17:21) |
| 20:33:21 | fd2afbb6 | place | position sampled 20:31:16 | older than 2 min at the act |

Likely causes, to be confirmed by the coordinator's assignee:
1. **Duty status.** The gate reads Samsara's live HOS clock (`driver_hos_clocks`). The ELD log (`hos_duty_segments`)
   says something else for the same minute. Every one of those segment rows was rewritten at the 18:46 sync, so the
   log may have been edited after the fact; that cannot be told from our rows. The 16:28 case matters most: off duty
   since 16:08 is inside `BREAK_EXCUSED_MIN`, so the fixed rule would have held `on_break` instead of texting.
   Candidate fix (lane K/M rails): the duty rail reads the newest of the live clock and the ELD log, and holds when
   they disagree.
2. **Place.** The facts were fresh when the gate read them; the AI turn then took about 2 minutes before acting.
   Candidate fix: the harness's `stale_data` check re-measures position age at the action, not at the gather (lane K).

The unverified findings are lag in the syncs, not wrong facts: 37 pairings (the assignment sync had closed intervals
only up to 12:32) and 17 duty statuses (segments end at the 18:44 sync). A next-morning email run covers more of the
day; unverified findings are reported, never counted as wrong.

# 2026-12-06 — idling Shadow report for 12-05 (lane P, D-ORC118 §1)

`orc:idling-shadow --since 2026-12-05T12:17:31.926Z --until 2026-12-06T06:00:00Z`. The window runs from the Shadow
start (the release) to the end of the Central day. Read-only, run 12-06 ~13:10 UTC.

## Figures

12-05: 237 stops. The worker was woken on 62 of them (289 turns).

| Both texted | Worker only | IDLE-TEXTS only | Both silent | Agreement | Same first kind |
|---|---|---|---|---|---|
| 61 | 0 | 2 | 174 | 99 % | 61 of 61 |

The 12-04 row is now 3 both / 0 worker-only, where the first report said 3 / 2. This PR reads the worker's steps
inside the window, as the texts already were. The two "worker only" stops of 12-04 were would-texts the worker
recorded before IDLE-TEXTS' texts in the window, not disagreements.

## Wrong facts: 14 (bar zero). 12-05 is not a clean Shadow day.

| UTC | Run | Step | Fact | Used (source) | Recorded (source) |
|---|---|---|---|---|---|
| 14:44 | 2dd318d0 | first | duty status | on_duty (live HOS, read 14:42:45) | off_duty (ELD, from 00:44) |
| 16:28 | 0fc6186f | first | duty status | on_duty (live HOS, 16:27:46) | off_duty (ELD, from 16:08) |
| 17:09 | 0fc6186f | second | duty status | on_duty (live HOS, 17:07:44) | off_duty (ELD, from 16:08) |
| 23:35 | 655d189e | first | duty status | on_duty (live HOS, 23:34:53) | sleeper (ELD, from 22:06) |
| 23:46 | a2b6fb68 | first | duty status | on_duty (live HOS, 23:44:54) | sleeper (ELD, from 23:35) |
| 00:54 | 9d8225ca | first | duty status | on_duty (live HOS, 00:49:54) | off_duty (ELD, from 00:30) |
| 20:33 | fd2afbb6 | first | place | position sampled 20:31:16 | over 2 min old at the act |
| 21:33 | 852baf93 | first | place | sampled 21:31:20 | over 2 min old at the act |
| 21:58 | a62163f9 | second | place | sampled 21:56:55 | over 2 min old at the act |
| 23:46 | a2b6fb68 | first | place | sampled 23:44:45 | over 2 min old at the act |
| 23:51 | fb3f2a12 | first | place | sampled 23:49:17 | over 2 min old at the act |
| 00:23 | 585435c5 | first | place | sampled 00:21:39 | over 2 min old at the act |
| 01:11 | 0c9cea4d | first | place | sampled 01:09:08 | over 2 min old at the act |
| 01:39 | 4acf23b2 | second | place | sampled 01:37:37 | over 2 min old at the act |

Two causes, both RED's rails fixes (already assigned):

- **Duty status (6).** Every one says on_duty on Samsara's live clock while the ELD log has the driver off duty or in
  the sleeper. Five of the six would have changed the decision: inside the break allowance the rule holds `on_break`.
- **Place (8).** The position was fresh when read and 2–2.2 minutes old when the turn acted.

Unverified (not counted as wrong): 93 pairings. The assignment sync has no open interval for those instants.

## Every disagreement, explained

1. **Truck 675, stop 16:04 UTC.** IDLE-TEXTS texted (first, second); the worker was never woken: `driver_cap`. The
   worker's own record holds this driver's would-texts on earlier stops (4 acts since 12-05 00:51) and IDLE-TEXTS'
   does not. The two sides count the driver's day from different records, by design: the worker counts its own
   texts and IDLE-TEXTS' real sends only (#3061). Not a wrong fact. It goes away when only one sender is live.
2. **Truck 701, stop 21:10 UTC.** IDLE-TEXTS texted (first); the worker closed it as legit `at_stop` five times
   between 21:55 and 22:00 UTC. The truck was 66–70 m from a stop of its own load, but that stop's appointment was
   12-07. The fixed rule excuses a stop only inside its time window, and the worker said so in its own summary ("the
   appointment is not until Dec 7"). **This was the worker's error.** The legit reason's words left the time window
   out, and `stop_context` gave the model no answer for it.

   **Fixed in this PR:** the `at_stop` words now include the window, built from new constants `AT_STOP_EARLY_MIN` /
   `AT_STOP_LATE_MIN`, which the rule reads too. `stop_context` gives each stop `counts_as_at_stop_now` from the rule's
   own `atLoadStopNow`. Test: idlingTools.test.ts "a stop that is near but whose appointment is days away does not
   count as at the stop now; one due within the window does".

   The read-tool output changes, so the recordings are re-recorded with the calls-rung PR (D-ORC59), the next card
   change.

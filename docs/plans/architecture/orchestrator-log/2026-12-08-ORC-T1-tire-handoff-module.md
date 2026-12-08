# 2026-12-08 — ORC-T1: the tire hand-off module and the trailer air reader (D-RW42)

- **Asked by:** the repair-workers coordinator, after ruling HQ1/HQ2 of `2026-12-08-ORC-T1-shop-handoff.md` as
  recommended (D-RW42, D-RW43 in REPAIR-WORKER-PLAN §4e, PR 3151): write `tireHandoff.ts` as that contract's §3 says,
  and export the trailer-verdict reader from the `samsara` module in the same PR, so lane R never queries
  `trailer_air_days`. Wire first: trailer leak, trailer refill never finishes, truck flat, truck air loss ≥ 20 %.
- **Built on** origin/main 2ce8b0403. Nothing runs yet: no detector calls this until lane R's RW-R1t, which also waits
  for 0741 on staging.

## 1. What was built

| File | What |
|---|---|
| `packages/shared/src/ops/playbooks/tireHandoff.ts` | `truckTireHandoffs(episodes)`, `trailerTireHandoffs(standings)`, `tireHandoffSummary(h)`, the `TireHandoff` type, the four kinds |
| `packages/shared/src/samsara/trailerAir.ts` | `trailerAirStanding(trailerId, rows, asOfDay)`: the verdict on a day over its 14 calendar days, and the first day of each verdict's unbroken bad run |
| `packages/shared/src/ops/playbooks/tires.ts` | `tireSignalFactOf(episode)`, moved here from the `tires` runtime, so the gate and the hand-off read a loss the same way |
| `apps/api/src/modules/samsara/trailerAirReads.ts` | `readTrailerAirStandings(admin, orgId, now)`, exported from the module's index |

How lane R uses it: truck episodes come from the existing `readTireSignals(admin, orgId, ["flat", "air_loss"], since)`
→ `truckTireHandoffs`. Trailers come from `readTrailerAirStandings` → `trailerTireHandoffs`. Each hand-off becomes
`open_breakdown_as_policy(org, "policy:repairs", { unit_kind, vehicle_id | trailer_id, opened_from: "tire_worker",
signal: { source_kind, source_id, at, facts } })`.

## 2. Facts verified, with their source

- **A truck loss is judged as the `tires` gate judges it.** The gate holds `not_compared` on an air loss not measured
  against the truck's other tires, and texts from `signalBand` (flat, or `lossNow` ≥ `TIRE_TEXT_LOSS` = 0.20)
  (tires.ts `gate`). The hand-off uses the same two functions, and `lossNow` comes from the episode row exactly as the
  runtime built it (`detail.lossNow`, else `peak`). That builder now lives once in shared (`tireSignalFactOf`), and
  the runtime calls it; the runtime tests are unchanged and pass.
- **Only open episodes.** An episode ends only when real readings refute it (`tirePoll.ts`, step 5), so an ended one
  is not "wrong now".
- **The verdict needed a calendar window.** `trailerAirVerdict` judges the newest 14 rows (`slice(-14)`), and a row
  exists only on a day the lamp reported (`trailerAirSync.ts`: a row per trailer with lamp readings that day). For a
  trailer that rarely reports, the newest 14 rows can be weeks old. The standing cuts the rows to the 14 calendar
  days ending on the day judged, and the verdict then reads all of them. Test: "judges the 14 CALENDAR days ending
  on the day, not the newest 14 rows".
- **The day judged is yesterday in the org's zone.** The job re-derives today and yesterday on every run
  (`TRAILER_AIR_REREAD_DAYS` = 2), so today's verdict could appear and vanish within a day. The zone is
  `organizations.operating_hours`, read the way the sync reads it.
- **The run's first day never moves.** 0731 has no retention (no delete or retention entry for `trailer_air_days`
  anywhere in the repo, checked 2026-12-08). So the history read for a bad trailer reaches the run's real start, and
  the key `<trailerId>:<kind>:<first day>` stays the same while the trailer stays bad. Tests: "a leak's run starts
  on the first day its own window turned bad, and that day stays put while it stays bad"; "a trailer that clears
  and goes bad again gets a new run".
- **Paged past the 1,000-row cap.** `supabase/config.toml` sets `max_rows = 1000`, and PostgREST truncates without
  an error. Both reads use `fetchAllPaged` / `fetchAllPagedIn` with a stable order (trailer, day).
- **The 4 KB event payload (0681).** Every kind's JSON at its largest numbers stays under 1,024 bytes (test "each
  kind's JSON stays under 1024 bytes at its largest").
- **The door accepts the keys.** 0740 `open_breakdown_as_policy` requires `source_kind` matching
  `^[a-z][a-z0-9_]*$` (`tire_signal_episode`, `trailer_air_streak` do) and a non-blank `source_id`.

## 3. A change from the 12-08 proposal, stated

The proposal's `told` field (the texts `tires` already sent) is NOT in the type. Those texts are the `tires` run's
own ops steps, which the ops harness owns; RW-R3's turn reads a run's steps through the harness. A copy in the
hand-off would be a second source of the same fact. `since` is an ISO instant for a truck (the episode start, the
door's `signal.at`) and an org-zone calendar day for a trailer (the run's first day).

## 4. Found on the way, not fixed here

- **`readTireSignals` is not paged.** It asks for `.limit(20_000)`, but PostgREST caps a response at 1,000 rows.
  Production, read-only, 2026-12-08: 680 `tire_sensor_states` rows (68 trucks), 68 `tire_truck_states`, 10 open
  episodes. It is right today and will drop rows silently at about 100 trucks with TPMS. Sensors are being added
  truck by truck (owner, 2026-12-06), so it will get there. A separate tire-chat PR pages it with `fetchAllPaged`.
- `trailer_air_days` is not on production yet (0731 waits for the release).

## 5. Tests

- `packages/shared/src/ops/playbooks/tireHandoff.test.ts`: truck kinds in and out, the gate's reading of a loss,
  trailer keys stable across a week, both verdicts on one trailer, the shop sentence never says "leak" for a
  refill that never finishes, the payload budget.
- `packages/shared/src/samsara/trailerAir.test.ts`: five standing tests (calendar window, stable first day, a new
  run after clearing, the never-finishes run, no rows).
- `apps/api/src/modules/samsara/trailerAirReads.test.ts`: yesterday in Chicago; the window and history reads with
  their filters applied by the fixture; org-scoped (`expectOrgScoped`); paged; a history read only for the bad
  trailer.

# 2026-12-08 — ORC-T1: what the tire workers hand to the repair worker (the shop hand-off contract)

- **Why now:** the 2026-12-07 audit (A6) found that the shop path was planned twice and neither plan defined the
  hand-off. It proposed a `TireHandoff` type. TA-3 (trailer leak cases) and the truck shop facts both wait on it.
  Since then two things landed that the proposal did not know about. RW-R1 (0740, PR 3138) gave the breakdown
  case its `tire_worker` origin and the policy door `open_breakdown_as_policy`. The 2026-12-07 evening ruling
  D-RW38 (0741, not yet written) says a signal already seen on any of the unit's cases, open or closed, is not
  recorded again.
- **Who agrees it:** the tire chat (this log) proposes; the repair-workers coordinator (MAIN) rules on the
  repair side. Nothing below is built until MAIN accepts it.
- **Measured on origin/main 2ce8b0403, 2026-12-08.** File and line references are to that commit.

## 1. Where the shop's tire facts actually live (measured, not planned)

The audit and D-RW40 both assumed the shop's facts are tire *runs* held for hand-off. That is true for only one
of them:

| Fact | Where it lives today | Starts a run? |
|---|---|---|
| Truck flat | `tire_signal_episodes` kind `flat` (0729) | yes — `tires` (`TIRES_RUN_KINDS`, tires.ts:55) |
| Truck air loss ≥ 20 % vs the truck's other tires | episode kind `air_loss` | yes — texted (T1-Q1, ruled 2026-12-07) |
| Truck air loss < 20 % | episode kind `air_loss` | yes, ends held `shop_only` (tires.ts:121) |
| Truck slow leak (trend) | episode kind `slow_leak` | **no** — episode row only |
| Truck dead sensor | episode kind `dead_sensor` (`detail.dropoutSince`) | **no** |
| Truck hot wheel | episode kind `hot_wheel` (peak = °C over usual) | **no** |
| Trailer measured leak | `trailerAirVerdict(...).leak` over `trailer_air_days` (0731, trailerAir.ts) | **no** — `trailer_tires` v2 holds every lamp `shop_meter` and says the shop is NOT told from those holds (trailerTires.ts:31) |
| Trailer refill never finishes | `trailerAirVerdict(...).refillNeverFinishes` | **no** |

So a reader of held runs alone (D-RW40's `heldRuns.ts`) would see only `shop_only`, and none of the slow-leak,
dead-sensor, hot-wheel or trailer facts. **The hand-off has to read episodes and verdicts, not runs.**

## 2. Which facts go to the shop — proposal

Each line says what the records show; where they show nothing yet, the line says so instead of guessing.

| Kind handed off | Proposed | Evidence |
|---|---|---|
| `trailer_leak` | **Yes** (TA-3) | Study §8: 537632, 5370241, 533758 measured 17–87-minute finished refills, no leak repair in FleetPal |
| `trailer_refill_never_finishes` | **Yes** (TA-3), wording "the tire lamp is on whenever this trailer is connected — check the lamp system", never "leak" | Study §8: lamp fault, valve wiring or a leak bigger than ATIS keeps up with; the data cannot tell which |
| `truck_slow_leak` | ~~Yes~~ **No — held** (HQ3 scored 2026-12-08: mostly on trucks the shop never touched; MAIN kept it held) | It is the shop's fact by the 2026-12-07 ruling (tires.ts header), stored only |
| `truck_flat`, `truck_air_loss` ≥ 20 % | **Yes, as a signal on the unit's case** — the driver is already told by `tires`; the case is where the road worker decides shop / tow / can wait | T1-7 replay (`2026-12-06-ORC-T1-v2-plan.md` §6): 4 of 4 episodes ≥ 20 % opened in the week before a shop tire job, 0 on untouched trucks. Small sample: 4 episodes |
| `truck_air_loss` < 20 % (`shop_only`) | **No, not one by one** | The same replay: at ≥ 15 %, 5 of 10 episodes were on trucks the shop never touched (≥ 10 %: 6 of 22). A persistent loss becomes a `slow_leak`, which is handed off |
| `truck_dead_sensor_after_tire_job` | **Yes — D-RW44** (owner, 2026-12-08; PR 3170) | Opened within 7 days (`TIRE_DEAD_AFTER_JOB_MS`) after a FleetPal tire job (`isTireJobText`): replay 5 of 7 dead-sensor trucks. A plain `dead_sensor` stays held, stored only |
| `truck_hot_wheel` | **No — held** (HQ5: cannot be scored; brakes, hubs and bearings are not in the corpus) | Never scored against FleetPal brake/bearing/tire jobs; the trailer lamp's scoring (7 % vs 3.5 % base) is the warning against shipping an unscored signal |

## 3. The contract

One pure module, owned by the tire chat: `packages/shared/src/ops/playbooks/tireHandoff.ts`. It does not read the
database. Lane R's detector reads the rows and calls it, then opens the case through
`open_breakdown_as_policy` under **`policy:repairs`** (the detector runs inside `repairs`, as RW-R1b's do).
`opened_from` = `tire_worker`. The tire chat never writes `breakdowns` and never writes FleetPal.

```ts
type TireHandoffKind =
  | "truck_flat" | "truck_air_loss" | "truck_slow_leak"
  | "trailer_leak" | "trailer_refill_never_finishes";

interface TireHandoff {
  unit: { kind: "truck"; vehicleId: string } | { kind: "trailer"; trailerId: string };
  kind: TireHandoffKind;
  /** The door's dedup key (0740 `signal.source_kind` / `source_id`). */
  sourceKind: "tire_signal_episode" | "trailer_air_streak";
  sourceId: string;
  since: string;            // when the signal started (episode started_at / first day of the verdict streak)
  facts: Record<string, number | string | null>; // our own keys, each number with its observedAt; ≤ 4 KB (0681 cap)
  told: { at: string; runId: string }[];          // driver texts already sent by `tires` (empty for trailers)
}
```

**The dedup key decides reopening, so it is chosen on purpose (D-RW38: a key already on any of the unit's
cases is never recorded again; a person's close stands):**

- Truck: `tire_signal_episode` / the episode's `id`. One episode is one signal. A new episode on the same tire
  after a repair has a new id, so it is a new signal. That is right: the shop fixed it, and it came back.
- Trailer: `trailer_air_streak` / `<trailerId>:<kind>:<first day the verdict turned true>`. While the verdict
  stays true, the key is the same: if a person closes the case, it stays closed (their call). When the verdict
  goes false and later turns true again, the streak has a new first day, so it is a new signal. Without this,
  a 14-day rolling verdict would re-signal every day (TA-2 re-derives the last two days every 6 h).

**What clears it:** the tire side does not close cases (RW-R5 owns the close loop). It reports one fact per
case: the episode's `ended_at`, or the first day the trailer verdict turned false. RW-R5 decides what closes
the case: that fact, or a FleetPal tire/ATIS job (`isTireJobText`, tires.ts, so both sides read "tire job" the
same way).

## 4. Questions (recommendation first; nothing is built on them until ruled)

- **HQ1 (MAIN)** — Accept §3 (pure tire-owned module + lane R's detector under `policy:repairs`) instead of
  D-RW40's held-runs reader for tires? *Recommended: yes; D-RW40's reader stays useful for other playbooks.*
- **HQ2 (MAIN)** — A trailer chronic leak is not a roadside event. Is the unit's breakdown case the right home,
  with RW-R3 deciding `can_wait` → `fleetpal.create_issue` (approval by a person, D-RW36)? *Recommended: yes,
  one case per unit (D-RW15). The other option, a separate maintenance item, would be a second source of truth
  for "what is wrong with this unit".*
- **HQ3 (tire chat, data)** — Score `slow_leak` episodes against FleetPal tire jobs (as the trailer lamp was)
  before lane R wires the kind. The tire chat does this; no ruling is needed.
- **HQ4 (tire chat, data)** — Define "dead since a tire job" from FleetPal jobs (`vendor_created_at`, F2) and
  score it, or drop the kind.
- **HQ5 (tire chat, data)** — Score `hot_wheel` against FleetPal brake/bearing/tire jobs before any hand-off.

## 5. Order

1. MAIN rules HQ1/HQ2.
2. The tire chat writes `tireHandoff.ts` and its unit tests: trailer streak keys over a replayed
   `trailer_air_days` window; truck keys from episodes; the 4 KB budget.
3. Lane R wires the detector after the policy door v2 is on staging — **0746**, not 0741 (0741 went to the mail gateway, D-RW45). Done: RW-R1t `repairs/tireDetector.ts`.
4. Trailer cases are switched on only after a week of production `trailer_air_days` (needs the release carrying
   #3118), as TA-3 always said.

## Status 2026-12-09 (after MAIN's audit rulings D-RW62–D-RW74)

- Handed over (5): `truck_flat`, `truck_air_loss` ≥ 20 % (compared), `truck_dead_sensor_after_tire_job`, `trailer_leak`,
  `trailer_refill_never_finishes`. Held, stored only (WHITE Q2): plain `dead_sensor`, `slow_leak`, `hot_wheel`, and
  air loss under 20 %. A tire panel that shows the held kinds is a later plan item.
- A stale open truck episode is handed over anyway, and its summary says "Last read <UTC time>" (WHITE Q1, audit T1#3).
- Trailer cases switch on after 7 LIVE days of `trailer_air_days` — 2026-12-15 — not the first run's backfilled month (WHITE Q3).
- A detector failure is counted in the warning_desk job result (lane R) and alarmed (MAIN), D-RW66.


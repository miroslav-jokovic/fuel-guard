# 2026-12-06 — Trailer tire data, measured; and the truck encoding settled without a gauge (ORC-T1)

Follows `2026-12-06-ORC-T1-tire-data-study.md` (PR 3103). **Owner, 2026-12-06, after reading it:** "Trucks are on
the road and measuring each tire is not possible, so let's work with the data we have, but make sure our system
calculates all the things you found so we get all variables for more precise data. We will incrementally add more
sensors. Focus is now on trailers, because we don't have so many issues with trucks." So:

- **T1-Q2 (the yard gauge check) is withdrawn.** Every variable is derived from data the trucks already send, and
  the system keeps the evidence behind each one, so a new sensor is a new input, not a new design.
- **Trailers first.** FleetPal agrees: since 11-06, **97 trailer tire jobs on 59 trailers**, 23 of them air-loss
  on the road (flat, blown, nail, leaking hose or tee); trucks had 12 tire jobs.

Read-only as before: Samsara `/readings/latest` for all 310 reading ids against our 228 active trailers, 30 days
of `/readings/history` for `atisLamp`, `auxiliaryInputAtisLamp`, `digioInput1`, `trailerMovingWithoutPower`,
`trailerVoltage` (3.6 M rows), `gpsSpeed` (lamp trailers, one per 2 min) and the trucks' `barometerPressure`;
production SELECTs on `trailers`, `follow_ups`, the FleetPal mirror.

## 1. Trucks — the encoding, settled from data alone

Correction to F2 of the first entry, which called the Freightliners "gauge". Regressing each tire's
temperature-corrected reading on its truck's own barometer (stable frames, 30 days, 55 trucks whose barometer
moved ≥ 6 kPa, i.e. drove through altitude):

- an air-tight tire's ABSOLUTE pressure does not care about the weather or altitude → slope ≈ 0;
  a true gauge (absolute − local barometer) → slope ≈ −1;
- **fleet median slope −0.15, and the four Freightliners −0.12 to −0.56: no truck behaves like a true gauge.**
  Both makes report the tire's absolute pressure; the Freightliners subtract a FIXED ~101 kPa (a sea-level
  "gauge"), which is why their flat reads 4 kPa and an International's reads 104 kPa.

So for every truck: **gauge psi = (reading + offset − the truck's barometer at that minute) / 6.895**, with
offset 0 (Internationals) or ~101.3 kPa (Freightliners). The offset is the only per-truck unknown, and it is
**observable**: a flat tire (live temperature, pressure at its floor) reads ≈ the barometer when the offset is 0
and ≈ 0 when it is ~101. Until a truck shows its own flat, it inherits its make's offset, recorded as inherited —
not as observed. (A per-truck slope test is too noisy to decide one truck: −7.6 to +3.6 across Internationals.)

## 2. Trailers — what each trailer sends

| Signal | Trailers (fresh ≤ 3 d / ever) | Measured |
|---|---|---|
| `atisLamp` = `auxiliaryInputAtisLamp` = `digioInput1` | 122 / 175 | **one wire, three names**: on 123 trailers with all three, 730,667 aligned readings agree 100.000% (one reading differs). 39 more trailers report `digioInput1` only and it never turned on in 30 days — nothing is wired to it, so **no hidden ATIS coverage** |
| `trailerVoltage` | 176 / 184 | 7-way power from the tractor: 13.9 V plugged in, 0 V parked alone |
| `gpsSpeed`, GPS, odometer | 213 / 228 | moving or parked |
| tire pressure, tire temperature | **0** | still none |
| ABS lamp (`checkEngineLightJ1939*`) | 108 / 161 | brake system, not tires |

**The lamp only speaks when the trailer has power.** 99.6% of "on" readings with voltage nearby (61,679 of 61,937) are with ≥ 11 V on
the trailer. A trailer parked without a tractor reports "off" because the lamp circuit is dead, not because the
tires are fine. Our collector and the desk read every "off" as information today.

## 3. What the lamp says, by WHEN it comes on

5,997 raw lamp episodes on 85 trailers in 30 days (readings every 2.5 min; median episode 6 seconds — a single
reading). Split by when they start:

| Class | Episodes (≥ 10 min / all) | Meaning |
|---|---|---|
| **Hook-up refill**: starts ≤ 5 min after the trailer's voltage rises (tractor plugged in) | 456 / 1,426 | The ATIS refilling what the tires lost while parked. **75% of all episodes ≥ 60 min are this.** Its length measures the overnight leak |
| **On-road**: starts later, trailer moving | 58 / 3,137 | Air flowing to a tire while driving — a leak happening now. 2,965 of the 3,137 are one reading (< 1 min): noise |
| **Parked, powered** | 186 / 1,434 | Tractor attached, standing (loading, waiting) |

> **Corrected the same evening (§8):** the table below mixes two different things. Its "median refill" counts an
> episode cut short by the tractor unplugging as a finished refill. Five of these trailers almost never finish one.
> §8 has the measure built on finished refills only, and it replaces this table, the paragraph under it, and Q-T1.

**Per trailer, the hook-up refill is the strongest fact we have** (lamp-lit hook-ups / all hook-ups, median
refill minutes, first half of the month → second half):

| Trailer | Lit hook-ups | Median refill | Trend | FleetPal since 10-01 |
|---|---|---|---|---|
| 537632 (Stoughton 2027) | 151 of 238 | 91 min | 105 → 87 | prep + greasing only — **no tire or ATIS repair** |
| R536320 (Utility 2020) | 66 of 76 | 85 min | 60 → **214** | lights, brakes — no tire repair |
| 537025 (Stoughton 2025) | 53 of 68 | 74 min | 72 → **120** | none |
| 537640 (Stoughton 2027) | 62 of 63 | 56 min | 101 → 27 | bent rim 11-17 |
| 533758 (Stoughton 2025) | 34 of 116 | 50 min | 50 → 55 | none |
| 539228 (Stoughton 2023) | 18 of 20 | 42 min | — | none; lamp on 62.7% of the month |
| R539013 (Utility 2015) | 155 of 187 | 12 min | 17 → 8 | **RRO blown 12-03** (41 lamp episodes ≥ 10 min in the week before) |
| 5370241 (Stoughton 2022) | 52 of 94 | 23 min | 32 → 1 | air bag replaced 11-17 — refill fell to 1 min after |

Six trailers lose enough air every night to need 40+ minutes of refill at most hook-ups, and **none of the six
has a leak repair in FleetPal** (537640's one job is a bent rim). Two are getting worse. The ATIS hides this from the driver: it keeps
the tire up while the tractor supplies air, so the leak shows only as this refill — and as a flat when the
trailer is dropped for a weekend.

## 4. Scored against the ground truth

12 FleetPal air-loss jobs on lamp-equipped trailers (5 more on trailers with no ATIS). A rule "catches" a job when
it fires on that trailer in the 7 days before (or the day after):

| Rule | Catches | Fires on (trailer-days) | With no FleetPal job near |
|---|---|---|---|
| Desk today: 3 episodes ≥ 10 min in 7 days | 4 / 12 | 233 on 22 trailers | 210 |
| Any episode ≥ 10 min | 7 / 12 | 304 on 36 trailers | 273 |
| On-road episode ≥ 3 min | 3 / 12 | 67 on 22 trailers | 62 |
| Hook-up refill ≥ 30 min | 2 / 12 | 132 on 12 trailers | 123 |

Reading this honestly:
- **The lamp cannot see a blowout, a nail or a curb.** 5 of the 12 jobs had no lamp episode of 10 minutes or more in the week before
  (534394 blown, 531434 hose, 537024 "below spec", R537391 dragged, 536661 nail). No lamp rule will catch those;
  the trailer's GPS and the driver will.
- **"No FleetPal job near" is not "false".** The trailers that fire most (§3) have no repair at all — the leak was
  never fixed, so there is no job to match. FleetPal records repairs, not leaks.
- So the lamp is **not an event detector to text a driver from**; it is a **leak meter per trailer**. That is what
  the 27 open ATIS cases on the desk (none ever contacted) are telling us: a per-lamp case nobody can act on.

## 5. What the system must calculate (the data contract), trailers first

Each is a derived fact kept with the evidence behind it, recomputed as data arrives; a new sensor adds an input.

**Trailer (from `atisLamp`, `trailerVoltage`, `gpsSpeed`):**
1. `powered` intervals (voltage ≥ 11 V) and hook-up moments; lamp observations outside power are discarded.
2. Lamp episodes classified **hook-up refill / on-road / parked-powered / blip** (one reading).
3. Per trailer per day: hook-ups, lit hook-ups, refill minutes (median, max), on-road lamp minutes.
4. **Leak level** per trailer from a rolling 14 days: none / slow / chronic, with its trend (refill growing).
5. **Stuck lamp**: lamp on through every powered + moving reading for ≥ 3 days (537632, 539228-type) — a
   maintenance problem, never a driver message.
6. Coverage per trailer: ATIS reporting / gateway but no ATIS / no gateway (from the inventory), refreshed daily.
7. The truck that has the trailer at the moment (Q-BD1's recorded hauler), on every on-road episode.

**Truck (from the first entry, all from data):** offset per truck (observed from a flat, else inherited by make);
gauge psi = reading + offset − barometer; dropout = p 0 ∧ T 0; the tire's own temperature slope and its
temperature-corrected pressure; corrected 7-day median and leak rate; swap guard; dead sensor and "dead since a
tire job".

## 6. What it should do with them (for the owner)

- **Chronic leaker → a maintenance work item, not a driver text.** One case per trailer, with its numbers (lit
  hook-ups, refill minutes, trend), until FleetPal shows a tire/ATIS job on it and the refill drops — measured
  closure, as 5370241's air bag showed (32 → 1 min).
- **On-road lamp ≥ 3 min, trailer moving** → the driver: "stop at the next safe place and look at the trailer
  tires" — the only lamp signal that is about now.
- **Stuck lamp** → maintenance (lamp or valve fault); excluded from every other rule until fixed.
- **The desk's per-lamp ATIS rule is replaced by the three above** (Q-T2 below).

## 7. Open questions

- **Q-T1 — Chronic thresholds.** Candidates: (a) lit on ≥ 50% of hook-ups with median refill ≥ 20 min over 14
  days (recommended: picks the six trailers in §3 and none of the 1–3-minute ones); (b) any hook-up refill ≥ 60
  min; (c) owner's number.
- **Q-T2 — Retire the desk's `atis` rule** (3 × ≥ 10 min in 7 days) when the chronic and on-road signals ship.
  Recommended yes: it catches 4 of 12 jobs and leaves 27 cases nobody contacted.
- **Q-T3 — The 39 trailers with a gateway and `digioInput1` but no ATIS, and the trailers with no gateway**: the
  cable list from 12-04 stands; the data contract reports coverage daily, so the list stays current.

## 8. Correction, same evening — a refill counts only when it finishes on power

Built to check §3 before coding it. For each lamp episode of 10 minutes or more: did the lamp go off while the
trailer still had tractor power (the ATIS finished filling), or only when the voltage dropped (the tractor
unplugged, so the refill was cut short and its real length is unknown)? 698 such episodes: 250 finished on power,
321 ended at the unhook, and in 127 the lamp still read "on" after the power had gone.

**Two different trailer patterns, which §3 mixed together:**

| Trailer | Hook-up refills finished on power (median / p90 min) | Cut short by the unhook | Reading |
|---|---|---|---|
| R539013 | 3 (11 / 11) | 151 | **Refill never finishes** — RRO blown 12-03 |
| R536320 | 2 (26 / 26) | 64 | **Refill never finishes** |
| 537640 | 9 (11 / 20) | 52 | **Refill never finishes** |
| 537025 | 2 (0 / 0) | 51 | **Refill never finishes** |
| 539228 | 0 | 18 | **Refill never finishes** |
| 537632 | 29 (67 / 581) | 122 | Both: a long real refill, and most cut short |
| 5370241 | 35 (47 / 667) | 17 | **Real leak**, measured |
| 533758 | 18 (17 / 262) | 16 | **Real leak**, measured |
| 532232, R535964, 534395 … (most trailers) | median 0–7 min | few | A normal top-up |

- **"Refill never finishes"** — the lamp comes on at almost every hook-up and goes off only at the unhook. From
  the data alone, that is either a lamp, valve or wiring fault, or a leak bigger than the ATIS can keep up with. Both
  need the shop, and the case wording must say "lamp on whenever the trailer is connected — check lamp and
  system", never claim a measured leak.
- **Real leak** — the lamp goes off on its own while the tractor is still connected, so the minutes are a real
  measure. 5370241 got WORSE after its air bag was replaced on 11-17 (finished refills: median 14 min before, 49 after).
  §3's "refill fell to 1 min" counted one-reading blips. 537632 also got worse: 2 → 67 min.
- "Six trailers leak every night" in §3 is therefore withdrawn. The precise statement: **five trailers whose refill
  never finishes, and three with a measured leak of 17–67 min (537632, 5370241, 533758)**. None has a leak repair
  in FleetPal.

**What changes in §5's contract:** each lamp episode records how it ENDED — `finished` (off while powered),
`unhooked` (cut short by the unhook: a lower bound, never a measurement), or `open`. Refill minutes come from
finished refills only. Unhooked refills are counted, and the share of lit hook-ups cut short is its own fact.
The "stuck lamp" rule of §5.5 becomes **"refill never finishes"**: over 14 days, at least 10 lit hook-ups and at
least 80% of them cut short by the unhook.

**Q-T1, re-asked on finished refills:** a trailer is a **leaker** when, over 14 days, it has at least 5 finished
hook-up refills and their median is 15 minutes or more. That picks 537632, 5370241 and 533758, and none of the
0–7-minute top-ups. "Refill never finishes" is the separate rule above. Both are maintenance cases, never a driver
text. Recommended; the thresholds sit beside the code as named constants, and the replay table prints what each
candidate picks.

## 9. Build (owner: "proceed as proposed", 2026-12-06)

| Step | What | State |
|---|---|---|
| **TA-1** | `packages/shared/src/samsara/trailerAir.ts`: the day's facts (`deriveTrailerAirDay`) and the 14-day verdict (`trailerAirVerdict`: `leak`, `refillNeverFinishes`). Migration 0731 adds `trailer_air_days`. | merged (#3118) |
| **TA-2** | The trailer air job: each run re-derives the last two Central days, reading `atisLamp` + `trailerVoltage` for the lamp trailers and `gpsSpeed` only for trailers whose lamp lit (Samsara's `entityIds` filter, measured exact). A day costs 2 + 2 + ~1 requests. The first run backfills the 30 days Samsara keeps. | merged (#3118) |
| **TA-2b** | The freshness card's `trailer_air` feed, judged by the job's own `sync_trailer_air` runs. | this merge |
| **TA-3** | Maintenance cases from the verdict (one per trailer; closed by a FleetPal tire/ATIS job plus a verdict that clears), and the desk's `atis` rule retired (Q-T2). | after TA-2 has run a week |

Replay of TA-1 over the study's 30 days (one Central day at a time, as the job will run). Last 14 days (11-22 → 12-05):
`refillNeverFinishes` on R536320, 537025 and R539013; `leak` on 537632 (19 finished refills, median 87 min). First
15 days: `leak` on 5370241 and 533758, and `refillNeverFinishes` on R536320, 539228, 537025, R539013, 537640 and
537632. Across the 45 trailers with any finished refill in the last 14 days, the median refill is 2.6 min and the
p90 is 7.5 min, so the 15-minute line sits clear of normal top-ups. A trailer's pattern changes within a month
(537632 went from cut-short refills to measured ones), so the verdict is always over the newest 14 days.

**TA-2 built (2026-12-06):** `apps/api/src/modules/samsara/trailerAirSync.ts`, kind `sync_trailer_air`, every 6 h
(`SAMSARA_TRAILER_AIR_SYNC_HOURS`, 0 disables). A trailer gets a day's row when its lamp reported that day, and a
lamp trailer with no 360 trailer row is counted as `unmapped` in the job's stats. Next, **TA-2b**: the Samsara feed
health card and the freshness alarm get a `trailer_air` feed. After that, **TA-3** (cases).

Dry run of the real job (TA-2) against live Samsara at 2026-12-06 23:00Z, with the database writes recorded and not
sent: 30 days, 122 lamp trailers (1 unmapped), 3,577 trailer-days, 150 requests, ~10 min, 365 MB heap. Its 14-day
verdict: `leak` on 537632 (19 finished refills, median 87 min); `refillNeverFinishes` on R536320, 537025, R539013 and
537640. That matches the scratch replay above; 537640 is added because the window now runs through 12-06.

**TA-2b built (2026-12-07):** `trailer_air` joins the Samsara feed catalogue (`packages/shared/src/samsara/feedHealth.ts`)
as its own feed, not as `atis`: the warning desk reads the lamp every 5 minutes, and that read can stay fresh while the
6-hourly job that turns the lamp into leak figures has stopped. It is judged by its own job rows
(`samsaraFeedHealth.ts`): a run skipped for want of a Samsara token is not a delivery, and a refused run reads
`failing` with Samsara's error. Its bound is cadence-derived, 3 × 6 h = 18 h, so the freshness card shows it late and
it **never emails**: only an owner-ruled bound may page (Q-SAM1), and adding one is a decision (Q-T4). The orchestrator
also gains the fact source `samsara_trailer_air` (D-ORC36 derives sources from the catalogue), which TA-3's playbook
reads so a stopped job holds the trailer cases instead of judging on old figures.

- **Q-T4 — Should a stopped trailer air job email the office?** (a) Rule a 24-hour bound (recommended: the verdict is
  over 14 days, so a day's delay changes nothing, but a job dead for a day means the leak list is going stale unnoticed;
  24 h is four missed runs, so one slow Samsara night does not page); (b) no bound, the card only, like the truck tire
  and trailer lamp feeds today; (c) the owner's number.

**Audit 2026-12-07** (`2026-12-07-ORC-T1-worker-audit.md`): `trailer_tires` v1's 25 production would-texts were 19
hook-up refills, 3 parked, 3 after the lamp went off and 0 on the road, 23 of them on five trailers this verdict
already flags. The on-road lamp becomes a recorded fact first (Q-T5), and TA-3's cases go through the repair plan's
`tire_worker` hand-off.

# 2026-12-07 — ORC-T1: the owner's rulings on the tire texts, and which tire signals the records support

- **Asked by the owner, 2026-12-07:** "our tire system is not showing exact pressure, we are getting ATIS alerts …
  analyze and research and do not assume". Then, after the first answer asked for a yard gauge check and was
  rejected ("we can't do gauge checks because trucks are on the road … trailers first … sensors added
  incrementally"): "analyze our orchestrator for Idling, then … give me proper responses and plan". Then:
  "Wording approved … We are pulling and tracking these Samsara alerts already I think, please analyze … proceed as
  proposed."
- **Read beside:** `2026-12-07-ORC-T1-worker-audit.md` (PR 3133, another chat, same day). It reached the trailer
  conclusion below from production's own would-texts; this entry adds the 30-day scoring against FleetPal and the
  Samsara alert measurement, and records the rulings. Nothing here repeats its §2 (other chats) or its hand-off
  contract.
- **Measured, read-only:** production database and Samsara, 2026-12-07; the trailer study's saved 30 days of Samsara
  history (11-06 → 12-06: `atisLamp`, `trailerVoltage`, `gpsSpeed`, 123 lamp trailers) run through the shared
  classifier `lampEpisodes` (`trailerAir.ts`), and FleetPal trailer jobs from the study's query (97 tire/air jobs).

## 1. How the idling worker is proven, and what the tire workers take from it

| Idling | Tires |
|---|---|
| Detector from collector data only (idle episodes) | Truck: `tire_signal_episodes` (the fold). Trailer: the lamp, classified by `trailerAir.ts` |
| Rails hold before any model wakes (stale data, driving, no driver, quiet hours) | The same rails (`opsRails.ts`), unchanged |
| Labels read from what each truck did next (D-ORC120), no person grading | Labels read from FleetPal: a tire job on that unit, or none (T1-7) |
| Replay, then 3 Shadow days with zero wrong facts (D-ORC59, D-ORC118) | Unchanged |

Nothing in the tire plan may depend on a person measuring something. The T1-Q2 yard gauge check and the T1-Q3 shop
target pressures are **withdrawn** (owner, 2026-12-06 and again 2026-12-07).

## 2. Rulings recorded

- **T1-Q1 — ruled as proposed.** A flat, or a tire 20 % or more under the truck's other tires, is texted; 10–20 %,
  a slow leak, a dead sensor after a tire job and a hot wheel are the shop's, never a text. Basis: T1-7's replay (every
  ≥ 20 % episode led to a tire job within a week, none on an untouched truck; at 15 % half were on untouched trucks).
- **The words — approved.** Both texted bands say **do not add air**: "stop at the nearest safe place, do not add air
  to this tire, and call the office" (20 % or more), and "do not move the truck, do not add air to this tire, and call
  the office" (flat). Why: the tire makers (USTMA, *Care and Service of Truck and Bus Tires*) and TMC RP 235A count a
  tire run at 80 % or less of its pressure as flat, to be demounted and inspected before it is reinflated.
- **psi from data, never from a gauge.** The encoding is proven by the data itself: a flat the truck reported
  (`observed_flat`), or every proven truck of its make, model and year agreeing (`same_model`); both makes are
  absolute (the 2026-12-06 study: barometer slope ≈ 0, flats at 4 and 104 kPa). The text now carries "— N psi, it
  usually runs about M psi" wherever the encoding is proven; percent alone only where it is not.
- **"Proceed as proposed" for trailers met the data and changed:** the proposal was a driver text for a lamp on while
  the trailer moves. §3 shows the records do not support it, so it was not built (the audit's Q-T5 (a)).

## 3. Trailers: which lamp signal comes before a repair (30 days)

Of 5,997 lamp episodes: 4,203 blips (< 1 min), 934 hook-up refills, 670 parked on tractor power, 172 on the road,
18 unpowered. On-road episodes: 172 on 32 trailers, median 4.2 min, p90 87 min; 95 last 3 min or more (22 trailers).

**Forward — a signal, then a FleetPal failure job on that trailer within 7 days** (failure = flat, blow-out, nail, leak,
hose, below spec, repair or a single named position; routine axle sets at PM excluded; 22 of the 97 jobs). Base rate:
a random day on a lamp trailer is followed by one 3.5 % of the time.

| Signal (per trailer-day) | Signal-days | Followed by a failure job | Failures it preceded (of 10 where the trailer had tractor power in the 72 h before) |
|---|---|---|---|
| Hook-up refill ≥ 15 min | 124 | 4 (3 %) | 2 |
| Parked on power ≥ 10 min | 94 | 10 (11 %) | 3 |
| **On the road ≥ 10 min** | **36** | **0** | **1** |
| Any of the three | 206 | 14 (7 %) | 5 |

**Backward — what the lamp showed in the 72 h before each failure** on a lamp trailer: a nail (refill 18 min), a
hose and tire (parked 90 min, refill 49, road 13), an air leak (refill 31, parked 475), a blow-out (refill 16, road
11), R539013's blow-out (refill 1,327 min — a "refill never finishes" trailer); and nothing before two blow-outs and a
flat with a bent rim.

**Reading:** the lamp tells which trailers leak, and the leakers are few and repeat (5370241 had 70 on-road episodes
in the month and no repair). It does not tell which day a driver should act: the best per-day signal is right about
1 time in 9, and the on-road one never was. A driver text would mostly reach the five known-fault trailers'
drivers at every hook-up, as production's 25 would-texts did (audit A1). **So no lamp signal is texted;** the
trailer's leak verdict goes to the shop (TA-3, through the repair worker's hand-off).

## 4. Samsara's own truck tire alert (trigger 1043)

We already collect it: the desk's alert collector stores every incident in `samsara_warnings` (`source = alert`,
`detail.triggerIds` holds 1043), the daily briefing counts it (`listTireWarnings`), and the desk opens a case per
incident (rule `alert:<configuration>`).

| Measured 2026-12-07 | |
|---|---|
| Incidents since 10-07 | **138**, on 28 trucks — 19 in November, **119 in December 1–7** (the cold) |
| Duration | median 0.8 h, p90 15 h |
| Followed by a FleetPal tire job on the truck within 7 days | **1 of 18** old enough to score (764, 11-28) |
| Desk cases it opened since 11-01 | 12, all still `new` — nobody works them |
| Earlier (2026-12-06 study F11) | 105 of 109 incidents had no tire ≥ 5 % under its temperature-corrected pressure |

It pushes to the driver's Samsara app ("pull over at the first safe place and check tires") on every cold morning.
**Recommendation (T1-Q4 (a), unchanged, owner action in Samsara — our token is read-only):** when `tires` goes `on`,
switch that configuration's driver notification off and keep the alert itself (the desk and the briefing still read
it). Otherwise a driver gets two tire messages, and the one that is wrong on most cold days teaches them to ignore both.

## 5. Built in this change

- `TIRE_ACTION` (`tirePressure.ts`): the approved words for the two texted bands.
- `tires` v2 (`tires.ts`, `tiresTools.ts`): psi where the data proved the encoding (`psiProven`, one rule for the
  text and the `tire_now` tool); T1-Q1 recorded as ruled.
- `trailer_tires` **version 2** (`trailerTires.ts`): every lamp is held as `shop_meter` (final, not rechecked): no
  text, no case. Its Shadow record stops filling with the would-texts §3 and audit A1 show are wrong. Version 1's
  holds stay declared so its recorded steps keep their words.

## 6. What comes next, in order

1. **Release** (owner: "a little later"): carries #3118 / #3123 / #3129 and this change. Then `tires` v2's three
   Shadow days start.
2. **TA-3, trailer leak cases**, through the repair worker's `tire_worker` source once RW-R1 (PR 3138) merges and the
   audit's hand-off contract is agreed with the repair coordinator. Needs a week of production `trailer_air_days`.
3. **Truck psi on the truck's page** (where the truck already lives, no new page): needs a design check per the
   screen rule; planned after the release, because its data (`tire_sensor_states`) is the released collector's.
4. **Owner actions, no code:** link the 13 International LT 2027 with no Samsara vehicle id (818, 827, 829, 851, 853,
   855, 856, 858–861, 863, 864) and ask the dealer whether 784–788 were ordered with TPMS (T1-Q6); Samsara's driver
   push (§4).
5. **Still open for the owner:** Q-T6 (a flat on a moving truck) and Q-T7 (the escalation minutes), from the audit.

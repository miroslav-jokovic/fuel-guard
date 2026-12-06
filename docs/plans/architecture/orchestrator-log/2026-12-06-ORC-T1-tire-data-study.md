# 2026-12-06 — Tire data, measured end to end before the tire worker uses it (ORC-T1)

- **Asked by the owner, 2026-12-06:** analyse the five tire gaps "properly and without assumptions — the goal is
  100% reliable and precise data that the orchestrator will use later". So this entry measures the DATA first
  (what Samsara sends, what our collector keeps, what is true on the truck) and judges the rule only after.
- **Read-only throughout.** Samsara: `/readings/definitions`, `/readings/latest`, `/readings/history` (30 days,
  2026-11-06 21:00Z → 12-06 21:00Z, every tire position, pressure AND temperature, 1,508,295 readings each),
  `barometerPressure`, `/alerts/incidents/stream` and `/alerts/configurations` for the J1939 tire alert.
  Production database (linked CLI, SELECT only): `tire_pressure_baselines`, `tire_pressure_episodes`,
  `samsara_warnings`, `trailers`, `vehicles`, `mcleod_dispatch_movements`, the FleetPal mirror.
- **Ground truth:** the 12 FleetPal tire jobs on TPMS trucks since 11-01 (work-order text names the position:
  "LRO drive tire flat, bolt", "RRO off the rim", "right front steer blew out"…), and the 115 incidents of the
  fleet's own Samsara alert *Tire Pressure Low or Leak – J1939/R141* (created 2026-11-28).
- The production rule was replayed with **main's own code** (`foldTireReadings`, `packages/shared/src/samsara/
  tirePressure.ts` at `origin/main`), loaded unchanged, fed one reading at a time from an empty state — exactly as
  the collector feeds it. Scratch scripts, not committed (they hold no rule; the real replay is T1 slice 3).

## 1. What the data is — eleven measured facts

| # | Fact | Measurement | What it breaks today |
|---|---|---|---|
| F1 | **Samsara sends a temperature for every tire**, at the same instant as its pressure | `axle{n}tirefromleft{m}temperature` (°C) on all 70 TPMS trucks; 1,508,295 of 1,508,295 pressure readings have a temperature at the identical timestamp | `tirePressure.ts` header says the readings "carry no tire or air temperature" — wrong; the §6 "temperature-aware comparison" was buildable all along |
| F2 | **The pressure is ABSOLUTE on the Internationals and GAUGE on the Freightliners** — under the same reading id. *Corrected the same day (`2026-12-06-ORC-T1-trailer-tire-data.md` §1): both report absolute; the Freightliners subtract a fixed ~101 kPa, not the barometer* | A deflating tire on an International falls 200→172→148→128→116→112→**104** kPa and stays there for 30 h while its temperature moves 25–40 °C (outside air). A flat on a Freightliner reads **4** kPa with a live temperature. In 1.49 M readings no value lies between 4 and 104. Cold (0–10 °C) medians: International 748 kPa, Freightliner 652 kPa — 96 kPa apart, one atmosphere | (a) every psi in a text is ~15 psi high on 62 of 67 trucks ("usually runs about 115" is ~100 on a gauge); (b) **a flat tire is below the 138 kPa "dropout" floor on both makes, so the rule throws flats away**; (c) the 80 psi absolute floor means 65 psi on an International |
| F3 | **All 70 TPMS trucks report barometric pressure** every ~2 min | `barometerPressure` 79–102 kPa across the fleet now (79 kPa ≈ 2,000 m) | Gauge = reading − the truck's own barometer, exactly; a fixed 101.3 would be off by up to 3 psi at altitude |
| F4 | **A dropout is exactly identifiable: pressure 0 AND temperature 0** | 37,181 of 37,181 zero-pressure readings have temperature 0; a flat keeps a real temperature | The header's "a blowout looks exactly like a dropout" is wrong; that belief is why the floor sits at 20 psi |
| F5 | Resolution 4 kPa (0.58 psi) and 1 °C; cadence 5 min while reporting (91% of gaps are 4–6 min) | every value ≡ 0 mod 4; integer °C | A "2 lows 10 min apart" rule is 3 readings, fine |
| F6 | **Temperature explains the daily swing — but by each tire's own slope, not the gas law** | within a day the spread falls from 34.6 kPa to 4.8 kPa (R² 0.98, 2,108 clean tire-days) with a per-tire linear fit; the ideal-gas form does not fit (the sensor sits on the rim: it reads wheel temperature, not air) | The baseline at the 80th percentile tracks the HOT end (not "the cold end" as commented): a healthy cold morning sits ~12% under it, so the 20% band fires on ~8% real loss at dawn and 20%+ in the afternoon |
| F7 | **Positions swap**: two tires of one truck trade pressure AND temperature at the same instant | 43 swaps on 7 of 67 trucks in 30 days (800: 24, 794: 9), always left-outer↔right-inner or left-inner↔right-outer on one axle | A per-position baseline learns two physical tires; a text can name the wrong tire |
| F8 | Our collector captures **99.0%** of the healthy readings Samsara holds | production `samples` 60,514 vs 61,120 in history over the same span; the 1% is whole trucks (794, 767, 768 ~12%) — late batches after a coverage gap, of which `/readings/latest` shows only the newest | Acceptable; a late batch is skipped, never misordered |
| F8b | **Readings are live**: visible ≤ 34 s after they happen | 25-minute watch (21:31–21:56Z), `/readings/latest` every 30 s: 206 of 206 readings seen, delay p50 23 s, max 34 s | None — while a truck is in coverage; F8's late batches are the out-of-coverage case |
| F9 | **10 of 570 live sensors are dead; 5 of the 10 died at a FleetPal tire job on that exact position** | 767 both steers (replaced 11-10), 842 right steer (11-18), 800 RRO (11-23), 764 RRI (12-01); 813 has three dead the whole month — including the tire FleetPal repaired (LRI): that leak was invisible | The sensor is not moved/relearned when a tire is changed; nobody is told |
| F10 | **Position names agree with the shop in 4 of 5 checkable jobs** | steer `.2` = right (842, 823), RRO = `axle3.4` (800), LRO = `axle3.1` (768); 764's job says "RFI" (front drive, right inner) but the leaking sensor is `axle3.3` (rear drive, right inner) | One disagreement: either the work order is loose or that truck's sensors are programmed to the wrong axle — only a tire-side check can say |
| F11 | **The fleet already pushes a tire alert to drivers**, and it is mostly cold weather | The J1939 alert (configured 2026-11-28, all trucks) sends a driver-app push: "pull over at the first safe place and check the tires with a gauge…". Of its 109 incidents with readings, **105 show no tire ≥ 5% under its own temperature-corrected pressure** (median worst tire 1.4%); they happen at 0–10 °C, where raw pressure is 10–18% under the day's warm level | Our `tires` playbook, as built, would be a SECOND message about the same tire; and the driver is being trained to ignore the first |

## 2. What the production rule would have done (30-day replay)

63 episodes on 9 trucks. Classified by the tire's **temperature-corrected** drop against its own previous 7 days:

| Class | Episodes | Examples |
|---|---|---|
| Real air loss ≥ 10% | 7 | 800 RRO flat: opened 11-19 21:05, **3.5 days before** the work order · 823 steer blowout: opened at the moment · 764 RRI: flat 11-23 · 840, 847 |
| Small real loss 5–10% | 14 | mostly 764 RRI, the slow leak, from 11-15 |
| Temperature only (< 5% corrected) | 18 | 803, 830, 800 a3.3 (a swapping truck), 768 steers |
| Temperature, several tires of one truck in the same minute | 24 | 803 three tires at 08:11; 848, 830 at −4 °C |

**Missed:** 768's bolt puncture (11-19: 772 → 624 → 592 kPa inside one minute, then "4" → treated as a dropout, F2/F4);
813's leak (dead sensor, F9). **67% of what it opens is temperature.** Production itself has 0 episodes since
12-05 while the replay opens one on 768 today: the same rule on the same tire disagrees with itself depending on
when its baseline started learning (bootstrap mean of the first 12 readings).

**The trend is the strongest signal, once temperature is removed.** 764's RRI, one corrected value per day:
90 90 90 89 89 88 88 88 87 84 83 81 81 78 78 77 75 66 → flat; its neighbour held 98 ± 1 throughout. Visible ~12 days
before the flat and 20 before the repair.

## 3. The five gaps, re-assessed on these numbers

1. **Thresholds (20/30/40 vs 10/20/30).** Not decidable as asked: both are percentages of a yardstick that is
   neither cold nor gauge (F2, F6). On a corrected, gauge baseline the noise is ~0.7% a reading and ±1 psi a day,
   so the bands can be precise — but they must be re-asked in those units, with the replay table per candidate.
2. **Hot tire.** The signal exists (F1) and is real: 826 today, a rear-drive inner wheel at 111–113 °C, +67 °C
   over its axle, pressure flat — heat from outside the tire (brake or hub). But 603 episodes ≥ 20 °C over a
   tire's usual excess in 30 days on 54 trucks, concentrated on inner duals near the drums, and only three brake
   jobs to compare with. Not actionable yet; record it in Shadow and label it against shop findings.
3. **Trend over hours.** Needed, and measurable now — as corrected pressure per day / per hour (§2).
4. **Trailers.** Unchanged: lamp only (`auxiliaryInputAtisLamp` is a strict subset of `atisLamp`: 128 of 128).
5. **Q-BD2 (which truck the desk names).** Re-measured: since recording began, the recorded hauler is answered
   for 102 of 102 lamps on ≥ 10 min (found 100), agrees with McLeod 47 of 47, and the (now fresh) pairing agrees
   96 of 96. The pairing's 11 misses on 12-04 were staleness (the OOM), not method. The ruling's reason stands —
   the lamp's own truck is the fact at that moment — and the trailer playbook's runtime still reads the pairing
   (`orchestration/playbooks/tires/runtime.ts`), which is the place a stale pairing would reach a driver.

## 4. Recommendation — a tire data contract before any rule

One pure normaliser in `@silvicom/shared`, run by the collector, so every consumer reads the same facts:

1. **Classify each reading:** dropout = p 0 ∧ T 0 (F4); otherwise a measurement, however low.
2. **Encoding per truck, recorded, never guessed:** `absolute` | `gauge` | `unknown` on the vehicle's TPMS row,
   set from evidence (make today: International absolute, Freightliner gauge; confirmed by the tire-side check
   below). `unknown` judges nothing but dropouts. The same holds for any retrofit system the owner buys for the
   ~120 trucks without factory TPMS: its pilot proves the encoding (a flat or a hand gauge), not only that the
   readings land in the same Samsara ids.
3. **Gauge pressure** = reading − the truck's barometer at that minute (absolute trucks) | reading (gauge trucks).
4. **Corrected pressure at 20 °C** with the tire's own learned slope; frames where temperature jumps without the
   pressure following (external heat, F6/826) are not used for air decisions.
5. **Swap guard:** a frame where two positions trade (p, T) marks the truck position-unstable; it is not judged
   per position until stable, and the shop is told (F7).
6. **Signals** (each its own fact, each dated): flat (gauge ≤ ~5 psi with a live temperature); air loss % against
   a 7-day corrected median; leak rate (psi/day); under target (needs the shop's cold targets, Q below); dead
   sensor, and "dead since a tire job" from FleetPal (F9); hot wheel (Shadow only).

Schema follows the migration rules (column, then its reader, in separate merges). No message changes until the
replay over the 30-day labels scores the new signals and the owner sees the table.

## 5. Open questions (owner / shop lead)

- **T1-Q2 — Tire-side check (30 minutes in the yard).** A calibrated gauge on ~10 tires across both makes,
  time written down; compared with Samsara at that minute. Confirms F2 (gauge/absolute per make), sensor accuracy,
  and position names (F10, 764). Recommended before any number reaches a driver.
- **T1-Q3 — Target cold pressures** per position (steer / drive), per make if they differ. Measured today at
  20 °C: steer median 109 psi (100–119), drive median 100 psi (85–115; 71 drive tires under 95). Without the
  target, "under-inflated" cannot be judged — only "lost air".
- **T1-Q4 — One driver message, not two (F11).** Candidates: (a) our worker becomes THE tire message and the
  Samsara driver push is switched off once ours is on (recommended — ours is temperature-corrected and names the
  tire); (b) keep Samsara's push, our worker only escalates to the office; (c) both (not recommended: the driver
  learns to ignore one).
- **T1-Q5 — Sensor after tire work (F9).** A FleetPal job closing on a TPMS position with that sensor still dead
  24 h later opens a maintenance problem. Who owns the relearn step at the shop?
- **T1-Q1 (thresholds)** is re-asked in corrected, gauge units after T1-Q2/Q3.

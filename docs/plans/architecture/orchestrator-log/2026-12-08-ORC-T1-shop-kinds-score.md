# 2026-12-08 — ORC-T1: the shop-only tire kinds scored against the shop's own tire jobs (HQ3, HQ4, HQ5)

- **Why:** the shop hand-off (`2026-12-08-ORC-T1-shop-handoff.md`, ruled D-RW42) hands four kinds to the repair worker
  and holds back three until each is scored against what the shop actually did: `slow_leak` (HQ3), "dead since a tire
  job" (HQ4) and `hot_wheel` (HQ5). This entry is that score.
- **Data:** the T1-7 replay corpus (18 anonymised trucks: 3 around a flat job, 7 around other tire work, 8 with no tire
  job), replayed through today's collector fold. Labels are the shop's FleetPal tire jobs (D-ORC112: a person looked
  at the tire). Pinned in `tires.replay.test.ts`, "the shop-only kinds against the shop's tire jobs are the table the
  hand-off log quotes", through `shopKindTable` in `replay/corpus.ts`.
- **Production cannot score these yet.** Read-only 2026-12-08: production's `tire_signal_episodes` start on 12-07
  (9 dead sensors on 6 trucks, 1 flat, 12 hot wheels on 5 trucks, 0 slow leaks). That is a day and a half, too short
  for any label.

## 1. The table

Counted the way T1-Q1's air-loss table was: an episode is "before a job" when it opened in the 7 days before a tire job
on its truck. "After a job" means it opened in the 7 days after one.

| Kind | Episodes | Trucks | Before a tire job | On a job truck, otherwise | On a truck with no tire job | After a tire job |
|---|---|---|---|---|---|---|
| `slow_leak` | 11 | 8 | 4 | 2 | **5** | 3 |
| `dead_sensor` | 10 | 7 | 5 | 5 | **0** | 5 |
| `hot_wheel` | 23 | 6 | 10 | 9 | 4 | 16 |

The trucks with no tire job are the first eight by pseudonym (`exportCorpus.ts`, `clean … .slice(0, controls)`), not
picked for sensor health, so "0 dead sensors there" is not built into the corpus.

## 2. What it says, kind by kind

**`slow_leak` (HQ3): not handed to the shop.** 5 of 11 slow leaks are on trucks the shop never touched. That is the
same noise level that kept air loss under 20 % from being texted (5 of 10 at ≥ 15 %). By rate: the five on untouched
trucks lose 3.5–7.5 kPa a day. The four before a job lose 4.0, 5.3, 10.1 and 15.2. A line at 8 kPa a day would split
them, but it would rest on two episodes on one truck, so it is a candidate, not a finding. Re-score when the corpus is
re-exported with a later `--until`. Production collects slow leaks from now on.

**Dead sensor after a tire job (HQ4): a real pattern, and the shop's.** No dead sensor appears on a truck without tire
work. Five of the ten (on four trucks) opened after a tire job, and every one of them followed a tire replacement or a
flat repair:
the sensor stopped answering after the tire was changed. Either it was not moved to the new wheel, or it was damaged
in the change. One limit: a job truck's replay window ends 3 days after its last job (`exportCorpus.ts`), so "after"
is measured over at most 3 days, not 7.
→ **Recommendation for the repair-workers coordinator:** a fifth kind, `truck_dead_sensor_after_tire_job`. Its rule
would be: a dead sensor that opened within 3 days after a FleetPal tire job on that truck, handed over as a
maintenance fact ("the tire sensor at <position> stopped reporting after the tire work on <date>"). It is not built:
D-RW42 holds dead sensors back, so adding it is a new ruling. It also needs the FleetPal tire jobs inside the
hand-off, which today only the `tires` world reads (`tireJobs`).

**`hot_wheel` (HQ5): this corpus cannot score it.** Its jobs are tire jobs only (`TireJobKind`: flat, repair, replace,
check). A hot wheel's own causes, brakes, hubs and bearings, are not in it. Of 23 episodes, 12 are on one truck around
a flat. Most last 0–2 hours, which reads as braking heat or a low tire heating, not a separate fault. Scoring it needs
a corpus labelled with FleetPal brake and wheel-end jobs, which `isTireJobText` does not match. Until then it stays
recorded and not handed over.

## 3. What changes

- Nothing is handed over differently. The four kinds of D-RW42 stand, and `slow_leak` and `hot_wheel` stay held.
- Added: `shopKindTable` (corpus.ts) and the pinned test, so a later fold or threshold change says what it moves.
- For the coordinator: HQ3 answered (no). HQ4 has a recommendation that needs a ruling. HQ5 needs a brake- and
  wheel-end-labelled corpus first.

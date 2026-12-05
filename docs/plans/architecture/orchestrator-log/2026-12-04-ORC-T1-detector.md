# ORC-T1 — tires, slice 1: the detector and its collector (2026-12-04, lane P)

Plan: `OPERATIONS-ORCHESTRATOR-PLAN.md` §6, step ORC-T1, D-ORC85 (trailers first, on the Samsara ATIS lamps),
D-ORC89 (trucks on the factory TPMS they already have, nothing bought), D-ORC79 (renumber past `0711`).

## What this slice is

ORC-P3's detector, uncommitted since 2026-12-03 (`~/Projects/orc-p3-tires-2026-12-03.patch`), applied onto main
after I1 (#3040, `ede5b8a96`) and renumbered `0711` → **`0720`** (0719 went to #3041, the lower PR number, per the coordinator). It is the half of T1 that has to run first: the plan's replay is "over the
readings recorded since its collector starts" (raw readings are not stored, v1 §9), so every day the collector is
not live is a day the replay cannot see.

- **Trucks (D-ORC89):** a five-minute poll of Samsara `/readings/latest` for the per-tire pressure ids (five ids a
  request, ~10 requests a poll, governed at `level_two`), folded into `tire_pressure_baselines` (one row per
  truck × position, overwritten) and `tire_pressure_episodes` (two lows ≥ 10 min apart; a 0 / near-0 reading is
  a dropout, never a flat). Kill switch `SAMSARA_TIRES_SYNC_MINUTES=0`.
- **Trailers (D-ORC85):** no new collector. The warning desk already folds ATIS lamps into `samsara_warnings`
  episodes; `readAtisLampEpisodes` reads them with the `warnings:atis` watermark as the fact's time (D-ORC6).
- **Freshness:** two new feeds in the catalogue, `tires` and `atis`, so D-ORC36's breaker can ask about them and
  the freshness page lists them.
- **Playbook declarations** `tires` and `trailer_tires` and their runtimes exist, but are **not registered** in
  `opsRegistry.ts`: nothing runs a tire case yet, in any mode.

## Rebase onto I1

Three conflicts, all additive: `warningReads.ts` (main's `listTireWarnings` for the briefing kept beside the
patch's `readAtisLampEpisodes`), `idling/runtime.ts` (I1's worker imports kept; the hash moved to the shared
`playbookMessageId`, same seed so idling's ids do not change), `playbooks/index.ts` (both export sets).
`samsaraGovernor.ts` applied cleanly. One test fixed: `feedPulse.test.ts` counted 9 feeds by literal; it now reads
`SAMSARA_FEED_IDS.length`.

## Next slices (T1)

1. Card + tools (§6) on the I1 pattern, runtime registered in Watch.
2. Replay over the episodes recorded since this collector went live; Shadow 3 days; then on.

## Open questions

- **T1-Q1. The band thresholds are 20 / 30 / 40 % below baseline, but P3's comment said 10 / 20 / 30.** The code
  (and its tests) say 20/30/40 plus an 80 psi absolute floor; the comment's reasoning fits either. Candidates:
  (a) keep 20/30/40 — fewer false "check at the next stop" texts while the baseline is an estimate
  (recommended); (b) 10/20/30 as the comment said, which matches §6's "slow leak 10–20 % under baseline" but
  sits inside the hot/cold swing. The comment now states the real values; the owner or the shop lead picks
  before T1 leaves Shadow.
- **Labels (D-ORC112):** the tire replay will need person-confirmed labels just as idling does; none exist yet.

## Slice 2 — the tire playbooks on the engine, in Shadow (2026-12-04, branch `claude/orc-t1-tires-engine`)

- **Registered** in `opsRegistry.ts`: `tires` (trucks, factory TPMS, D-ORC89) and `trailer_tires` (ATIS lamp,
  D-ORC85), the code rule alone. With no settings row a playbook is in Shadow (`watch`), so from the release
  carrying this they record what they would send and send nothing. Each has its own switch on Settings → Operations.
- **Detector** (`tires/detector.ts`): one run per open truck tire episode (subject `tire` = `<vehicle>:<position>`)
  and one per lit lamp (subject `trailer` = its Samsara id, keyed to the paired truck for the pilot lists), called
  from the warning desk's five-minute pass — no new scheduler. It never fails the desk's pass. The "start again
  after a data failure, up to five" rule moved out of idling's detector into `playbooks/sourceRuns.ts`, so idling
  and both tire playbooks share it; idling's detector tests run through it unchanged.
- **Dropouts never fire**: the fold opens no episode on a 0 reading, and an open episode whose newest reading is a
  dropout holds `dropout` (tested on the engine: ten ticks, nothing would be sent).
- **Sends by `notify_driver`** (app + SMS, as idling's card): both declarations stay version 1 — no run of the
  `message_driver` version ever existed. Both texts now end "Reply STOP to end.", as idling's fallback texts do.
- **Read tools** (`packages/shared/src/ops/playbooks/tiresTools.ts`): `tire_now`, `lamp_now`, `rule_answer` and
  each policy, projections of the facts the runs gather, with the legitimate closes derived from the gates' own
  holds (D-ORC69). The desk's 4-hour "serious lamp" mark is now a named constant (`ATIS_SERIOUS_AFTER_MS`) the
  trailer policy reads instead of restating.

### Why the replay is slice 3, not this one

The replay runs over **recorded runs** (D-ORC76: `exportCorpus.ts` exports production runs' recorded facts), and
the collector keeps no raw readings (§9). Until 0720 and this registration are released, production has no tire
episode and no tire run, so there is nothing to replay. Slice 3, after ~3 Shadow days: export the tire corpus
(anonymised like idling's), the replay test, the card + prompt + worker, and recordings under the prompt. Labels need
a person (D-ORC112).

### Gaps named, not routed around

Tire temperature and the "hot tire" signal (§6) — the collector keeps pressure only; a trend over hours — the
baseline row keeps the newest reading; the driver's duty status and consent per channel for the tire worker —
idling's per-turn reads are not shared yet; nearest tire shops (RS1's reader); `maintenance.open_problem` and
`fleetpal.draft_work_order` (unregistered actions).

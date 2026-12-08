# 2026-12-07 — ORC-T1 audit before any more tire builds: are the tire workers planned on measured facts?

- **Asked by the owner, 2026-12-07:** "before any builds please do one more audit of Tire pressure orchestrator plan
  and make sure workers are properly planned without any assumptions", and check the other chats so PRs and
  migrations do not overlap.
- **Audited:** `2026-12-06-ORC-T1-v2-plan.md` (T1-4…T1-10), `2026-12-06-ORC-T1-trailer-tire-data.md` (§5–§9, TA-1…TA-3),
  and the code on `origin/main` at 2b47d070f: `packages/shared/src/ops/playbooks/{tires,trailerTires,tiresTools}.ts`,
  `apps/api/src/orchestration/playbooks/tires/`, `apps/api/src/orchestration/opsRails.ts`, the runner's escalation.
- **Measured, read-only:** production (`supabase db query --linked`), Samsara `/readings/history`, on 2026-12-07
  ~18:00Z. Production serves `v2026.12.07` (1e43079): #3117 (the tire collector) is live; #3118, #3123 and #3129
  are not.

## 1. Findings, each with its evidence

### A1 — The trailer playbook's driver text fires on normal hook-up refills, on five trailers the shop should own

`trailer_tires` v1 texts the driver for any desk ATIS episode of 10 minutes or more. In production (Watch, sends
nothing) it ran 111 times between 12-05 and 12-07 and decided to text **25 times**. Each of those 25 moments, read back
from Samsara's own lamp, 7-way voltage and GPS speed:

| At the moment it would have texted | Count |
|---|---|
| Hook-up refill: the lamp came on within 5 min of the tractor plugging in | **19** |
| Parked with tractor power (loading, waiting) | 3 |
| The lamp had already gone off | 3 |
| Lamp on while the trailer was moving | **0** |

**23 of the 25** fell on five trailers that the trailer air verdict already flags: R536320 (7), 537025 (6), 537640 (4),
R539013 (3) (refill never finishes) and 5370241 (3) (measured leak). The text would reach whichever driver hooked
them up, at each hook-up, about a fault only the shop can fix. This is the same rule the study scored on 30 days
(§4 of the trailer log): 304 trailer-days fired on 36 trailers, 273 with no shop job near. The desk episode the text
quotes is also not a tire measure: episodes are merged across 30-minute gaps and ran 7–21 h, so "on 4 h, stop at a
safe place" measures the merge, not a tire.

**Consequence:** `trailer_tires` must not go `on` as version 1. Its Shadow record is filling with would-texts the
data says are wrong (25 in 2½ days), which is evidence against nothing.

### A2 — The "lamp on while driving" driver alert (proposed 2026-12-07) is not supported by the evidence yet

- On the study's 30 days it caught **3 of 12** FleetPal air-loss jobs, firing on 67 trailer-days, 62 with no job near
  (trailer log §4). In production's 25 would-texts it occurred **0** times.
- **A driver cannot be texted while driving.** Every driver-facing action passes the engine's `driving` suppression
  (49 CFR 392.80, `opsRails.ts`); in production that hold already stopped `trailer_tires` 209 times in 2½ days. An
  on-road lamp text therefore arrives only when the driver has stopped, so "stop at the next safe place" is the wrong
  sentence; the honest one is "at this stop, walk around trailer X and look at the tires".
- Near-real-time detection would need the warning desk to read `trailerVoltage` and `gpsSpeed` for lit trailers on its
  5-minute tick (it reads only the lamp today). That cost against the Samsara budget (ORC-Q20) is unmeasured.

**Consequence:** the on-road lamp is built as a recorded **fact** first (the trailer air job already counts
`on_road_episodes` / `on_road_minutes` per trailer-day), scored against FleetPal for two weeks, and becomes a text only
on the owner's word (Q-T5).

### A3 — A truck flat while driving: the plan does not say how a person hears about it in time

- At the measured moment, **73 of 188** drivers Samsara shows logged into a truck were driving. A flat seen on them is
  held (`driving`, correctly) until they stop.
- The ladder (`TIRES_ESCALATION`: fleet manager at 30 min, admin at 120 min) is an ESTIMATE in code, not a ruling, and
  it counts from the follow-up case's `firstAt` (`nextRung`). In production, 111 trailer runs opened **2** cases, so a
  held signal does not by itself open the case the ladder counts from.
- **Consequence:** before `tires` goes `on`, the plan must state what a flat on a moving truck does: Q-T6.

### A4 — Who the driver is: measured, and mostly right

The tire runs name the roster's driver (`vehicles.assigned_driver_id`, as idling does). Against Samsara's logged-in
driver for all 188 seated drivers: **181 match**, 2 are the truck's co-driver, **3 sit in trucks with no assigned
driver** (the run would hold `no_driver` while a driver is in the truck), 2 are not in the roster, **0 disagree**. Not
an assumption any more; the 3-in-188 gap is named for T1-10 (read the HOS seat when the roster has nobody).

### A5 — No driver can be texted yet, from any playbook

`driver_contact_consents` has **0 rows** in production and `ops_playbook_settings` has **0 rows** (every playbook on
its default). The tire workers can run in Watch / Shadow only, until consent is recorded (the repair plan's RB5; the
consent tracking and owner attestation of #3110 / #3122 exist, the records do not).

### A6 — The shop path is planned twice, and its hand-off is defined by neither plan

- The tire plans send the shop's facts (truck slow leak, dead sensor after a tire job, trailer leak, refill never
  finishes) to `maintenance.open_problem`, which **no plan builds** and the registry does not hold.
- The repair worker plan's road lane (RW-R1) is adding `tire_worker` as a source that opens the unit's **breakdown
  case**, naming the `tires` and `trailer_tires` playbooks (migration 0736 in that lane's worktree, not yet merged).
- Neither says **what the tire worker hands over** (unit, signal kind, numbers, evidence window, when it counts as
  fixed). **Consequence:** `maintenance.open_problem` is dropped from the tire plans. The shop path is RW-R1's
  `tire_worker` source, and the hand-off contract (one shared file, field list below) is agreed with the repair
  coordinator before TA-3 or any truck shop fact is wired.

### A7 — What the tire AI worker (T1-10) would decide is not written down

The idling worker earns its place in contested cases (8 of 36 labelled stops). The tire gate is deterministic
(flat → do not move; ≥ 20 % against the truck → stop and check), and over T1-7's corpus it texted 7 times, **all 7**
explained by the shop's record, with no contested case. A model adds risk to that decision and no measured gain. The
owner's direction is that workers **solve, not show**: for a tire that means the follow-through after the first
text, not the first text.

**Consequence: T1-10 is re-scoped.** The first text stays the code rule (D-ORC54's fallback is the decision). The
worker owns what follows:
1. The signal is gone (episode ended by real readings) → resolve.
2. The driver replied or the truck reached a shop → wait or hand off.
3. Still there after the recheck → hand off to the repair case (A6) with the evidence.
4. Close only when FleetPal shows a tire job **and** the signal is gone.

Its labels come from FleetPal (D-ORC112). The corpus holds 7 would-texts, too thin for a recordings baseline (idling
had 36); it grows by re-exporting T1-7 with a later `--until` before the worker is judged.

### A8 — Smaller facts confirmed

- The truck collector is healthy in production: 680 tire positions on 68 trucks in `tire_sensor_states`, written
  minutes before the check. `tire_signal_episodes` is 0 (2½ h after release; the replay's rate is ~5 a day).
- The old truck playbook (v1) has **never run in production**: its source `tire_pressure_episodes` has 0 rows ever.
  Version 2 (#3123) starts its 3 Shadow days after the next release.
- Samsara's own TPMS push still reaches drivers (repair plan M7: 115 alerts on 27 trucks in 30 days). T1-Q4 is unruled
  and still blocks `on`.

## 2. Other chats, checked 2026-12-07 ~18:00Z

- **Migrations on main:** newest `0732_two_step_per_sign_in.sql`. **Claimed in worktrees, not merged:**
  - 0734 (repair mail list, rw-m);
  - 0735 (bill profile check, rw-b1a);
  - 0736 (breakdown signal sources incl. `tire_worker`, rw-r);
  - 0737 (repair work orders, rw-w);
  - an unnumbered `9999_overture_places` (rw-s).

  The repair coordinator merges migrations in number order. **A tire migration takes the next number free at push
  time, after these, and is checked again before the push.**
- **Files:**
  - The repair coordinator owns `apps/api/src/orchestration/opsRegistry.ts`; a tire change to it goes through them.
  - Lane R owns `breakdowns` and its sources.
  - The tires-v2 worktree is idle (detached, clean): T1-8 merged as #3123, and T1-10 has not started.
  - No open PR touches tires.

## 3. The plan, corrected

| Step | Was | Now |
|---|---|---|
| **trailer_tires v2** | (not planned) | The driver text on desk episodes stops. Version 2 texts nobody until Q-T5. It records the hook-up / parked / on-road class of each lamp episode as a fact, so its Shadow evidence measures something. Chronic trailers go to the repair case, per TA-3. |
| **On-road lamp** | Driver text "stop and check" | A recorded fact, scored against FleetPal for 2 weeks; a text only on Q-T5. |
| **Coverage per trailer** | Build | Unchanged: data only, no ruling needed. |
| **Hauler on on-road episodes** | Build | Waits for Q-T5. The desk already records the hauler per lamp episode (T1-9). |
| **TA-3** | Cases via `maintenance.open_problem` | Hand-off to RW-R1's `tire_worker` breakdown source, after the hand-off contract (A6) is agreed. |
| **T1-8 shop facts** | `maintenance.open_problem` | Same hand-off. |
| **T1-10** | "AI worker on idling's pattern" | The follow-through worker (A7); the first text stays code. |

**Hand-off contract, proposed (for the repair coordinator):** one shared type, `TireHandoff`:

| Field | What it is |
|---|---|
| `unit` | `truck` or `trailer`, with its id |
| `kind` | `flat`, `air_loss`, `slow_leak`, `dead_sensor_after_job`, `trailer_leak` or `refill_never_finishes` |
| `facts` | the numbers, each with its observed-at |
| `since` | when the signal started |
| `clearsWhen` | stated per kind |
| `told` | the driver texts already sent |

The repair worker opens or attaches to the unit's case. The tire worker never writes FleetPal.

## 4. New open questions (owner) — recommendations given

- **Q-T5 — Should any trailer lamp reach the driver?** Options:
  - (a) None for now; the lamp is a shop meter, and on-road lamp episodes are recorded and scored for two weeks
    (**recommended**: 0 of 25 production would-texts were on-road, and the on-road rule caught 3 of 12 jobs);
  - (b) on-road lamp ≥ 3 min, texted at the next stop as "walk around trailer X";
  - (c) keep v1's rule (not recommended: A1).
- **Q-T6 — A flat on a moving truck.** Options:
  - (a) a person is told at once (fleet manager's phone and bell), who calls the driver hands-free; the text follows at
    the stop (**recommended**: a flat cannot wait 30 minutes and the law stops the text);
  - (b) the text waits for the stop and the ladder counts from the signal;
  - (c) the owner's minutes.
- **Q-T7 — The tire escalation ladder** (fleet manager 30 min, admin 120 min) is an estimate in code. Confirm or set it
  (Settings › Operations holds the owner's minutes).
- Still open from before: **T1-Q1** (the 20 % line), **T1-Q4** (Samsara's own TPMS push), **Q-T1**–**Q-T4**.

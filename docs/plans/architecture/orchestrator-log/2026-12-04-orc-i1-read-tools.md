# 2026-12-04 — ORC-I1 (part 2): the idling worker's read tools (lane P)

The second piece of I1 that needs no engine (coordinator, PR #2992). W1's turn/tool contract is not on main, so the
tools are pure projections with their output schemas. W1's registry (D-ORC49) wraps them, scopes them to the run's
subject, and puts them in front of the model.

## What was built

`packages/shared/src/ops/playbooks/idlingTools.ts`: six read tools over the facts the playbook already gathers
(`IdlingFacts`, from `gatherIdleFacts`, the same reads IDLE-TEXTS makes):
- `vehicle_now`
- `driver_on_truck`: HOS age; `hos_fresh` per D-ORC71
- `weather_at_truck`
- `stop_context`: our yard, own-load stops with distance and window
- `equipment`: APU, PTO
- `rule_answer`: what the fixed rule, the fallback (D-ORC54), says for the same facts

Two more parts:
- **`idlingPolicy()`**: the ruled figures, read from their constants. The legit-reason list (D-ORC69) is derived
  from the gate's six excusing holds in their own labels, plus "stated mechanical reason". There is no DPF reason.
- **One edit outside the playbook files:** `IDLE_THRESHOLD_DEFAULTS` in `idleScoring.ts` is exported, so the 20–85 °F
  comfort band is read, not restated. The change is line-neutral: the file is at the 500-line budget.

## Proof

- **`idlingTools.test.ts` (shared):** the reasons are exactly the gate's excusing holds and labels, with no DPF;
  every figure comes from its constant (sleeper 35 °F, band 20–85 °F); a duty status 11 minutes old is not fresh; a
  stop's distance and radius; the fixed rule's words.
- **`idlingTools.replay.test.ts` (api), over I0's corpus:**
  - every tool answers all 962 recorded production points within its schema, including no HOS, uncoordinated stops
    and unknown temperatures
  - `rule_answer` agrees with every recorded rule decision

## Named gaps (I1 items, not routed around)

| Tool fact (§5) | Why it is not here | Removed by |
|---|---|---|
| fuel level | a Samsara live stat, not in the gathered facts | add to `readIdleLiveStats` (samsara module) |
| `trailer_type` | in `mcleod_dispatch_movements`, not carried into the stops (audit §4) | `idleStopFacts` / loads reader |
| `has_optimized_idle` | on `vehicles`, not read (audit §4) | `readIdleTrucks` (idle module) |
| 30-day idle history, truck and driver | `idle_episodes`, but there is no exported reader for history | a reader in the idle module |
| consent per channel | CN0's table (D-ORC72), lane M | CN0 (#2987) |
| the problem so far | the run's steps and messages are W1's | W1 |

Each one needs a reader in another module's files. Those readers come with the worker PR, in each owner's own
module, never as a second query here.

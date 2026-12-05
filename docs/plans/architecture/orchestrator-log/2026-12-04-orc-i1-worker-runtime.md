# 2026-12-04 — ORC-I1: the idling worker's runtime, and two engine seams it needs (lane P)

This builds the idling worker as W1's engine runs it, without handing it to the runner yet. The `worker:` line goes
into `runtime.ts` in the next PR, together with the real recordings and baseline that `lint:agent-fixtures`
requires from that moment.

## `idling/worker.ts`

- **What it holds:** `idlingWorker(gather)` returns W1's `OpsWorkerRuntime`:
  - the card and `prompt.v2`
  - a one-line opening
  - the card's read tools
  - one action tool, `messaging.notify_driver`
  - `prepare`
- **The model writes the body only.** The SMS path's `frameDriverText` adds the carrier's name and "Reply STOP to
  end." (B6, in code). The harness frames the slots (D-ORC70).
- **`prepare`** adds the five per-turn facts of #3033 for the run's truck, driver and stop. A closed stop reads
  nothing.

## Seam 1: `OpsWorkerRuntime.prepare` (on RED's behalf, `modules/ops/runtime.ts` + `turn/runTurn.ts`)

- **Why:** facts only the worker reads must not be read on the minute tick. A held run never wakes the model
  (D-ORC68), so these reads cost nothing on the stops the rails hold.
- **How:** `runTurn` calls `prepare` once, after the budget check. The read tools, the opening and the harness's
  `plan` all read the prepared facts.
- **The gate is untouched:** its facts are the same, and the facts hash is taken before.
- **If `prepare` throws,** the turn reads the run's facts and the worker's tools say unknown.
- **Tests:** prepared facts reach the model, a throwing prepare falls back to the run's facts, and a held run never
  prepares.

## Seam 2: a worker action may name its variant (on RED's behalf, `turn/harness.ts`)

**The defect this prevents.** The harness keyed every worker action as `w_<capability>`. Idling's own record
(`ownRecord`), which spaces the next text and counts the driver's day, reads only the code rule's
`first`/`second`/`evening` keys. So a worker message would have counted as no message at all:
- the rule would keep saying `first` was due
- every recheck would wake the model again
- the driver's daily limit would never see the worker's sends

**The fix:**
- A plan may return `w_<capability>_<variant>`, and the harness keeps it. A key of any other shape is replaced by
  the base, because the model never names a key.
- "Once per cycle" now matches the base and every variant.
- Idling plans `w_notify_driver_<kind>`, the kind the rule says is due, since a turn only wakes when one is.
- `ownRecord` counts it as that kind (`idlingStepKind`).
- **It shares the rule's message id for that kind,** so a fallback after a crash mid-turn finds the message already
  there and does not text twice.

## Next (the `worker:` PR)

- The runtime's contract becomes the v2 card, and the fallback rule sends through `notify_driver` (harness check 1
  requires the contract to declare it).
- `worker: idlingWorker(gatherIdlingWorkerFacts …)` goes in.
- Recordings: each of the 36 labelled stops is run through the REAL engine (`runOne` on the memory store, every rail
  and harness check) with the real model and a recording executor. The recordings are saved, then scored on
  `labelScore.ts` into `baseline.json`.
- IDLE-TEXTS stays in Watch.

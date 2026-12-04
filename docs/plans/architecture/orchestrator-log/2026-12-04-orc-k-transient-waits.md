# Audit should-fixes — a thrown run waits, the tick and the turn fit inside the lease (2026-12-04, lane RED / K)

Two of the quality audit's lane K should-fixes (`2026-12-04-quality-audit.md` §Should fix):
"a thrown error ends a run `failed` and the detector starts a new run with new idempotency keys" and "lease 300 s vs
an AI tick that can run minutes".

## 1. A run that throws waits, the same run

Before (`scheduler.ts`): any throw settled the run `fail`; its detector, seeing no open run, started a new one, so the
episode's history split and its action keys were new. Now a throw settles `wait`, `2^(claims-1)` minutes later (1, 2,
4, 8, capped at 30), and the same run is walked again — its step and action keys make the replay safe (a send already
claimed is found, not repeated). Only the `OPS_ERROR_WAIT_CLAIMS`-th claim (5) that throws fails it, so a run that
throws for ever does not loop for ever. This is the "key the history by episode" half: the episode keeps its run.

## 2. The lease

The claim holds 300 s (`OPS_LEASE_SECONDS`). A tick claims up to 20 runs, and with W1 a run may wake the model for
several rounds of up to 60 s each, with retries. Two bounds:
- **The tick** starts runs only for `OPS_TICK_BUDGET_MS` (150 s, half the lease). Runs claimed but not started by then
  are handed back due now (settled `wait`, which releases the claim) and counted in the tick metric as `released`
  (added to `infra/server/cloudwatch/ops-runner.sh`'s field list; its alarm is O1's).
- **The turn** has a wall-clock budget, `OPS_TURN_DEADLINE_MS` (120 s), retries included: `runToolTurn` asks no round
  past it and aborts a request in flight at it (an `AbortSignal`). Past it the turn fails `deadline` (a new
  `OPS_TURN_FAILURES` value) and the code rule decides (D-ORC54).
So a run started inside the tick's budget settles inside its lease, and no second runner can claim it mid-turn. Not
done: renewing a lease mid-run — it would need an SQL function; the two bounds make it unnecessary for now.

## Proof

`runner.test.ts` "a run that throws waits and is walked again — same run, same keys — and is failed only after it keeps
throwing (audit 2026-12-04)" and "a tick past its budget hands its remaining claimed runs back due now, unstarted,
instead of letting their lease lapse"; `toolTurn.test.ts` "a turn past its deadline asks no further round and fails
`deadline`; each request carries the deadline as its abort signal". Ops + lib + orchestration 630/630.

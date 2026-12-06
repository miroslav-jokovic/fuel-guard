# 2026-12-06 — ORC-V1: a call is counted on its run, not on a desk case (D-ORC119, lane V)

Builds the coordinator's D-ORC119 (PR #3086), answering lane P's blocker
(`2026-12-05-ORC-I-calls-rung-blocker.md`). Code only, no migration.

## What changed

- **`callDriverAction.input`:** `runId` is **required**, and `caseId` is optional (`null` by default). A worker's call
  always names the run that asks. A call made inside a desk case also passes the case.
- **"One call per problem"** (`problemWasCalled`, which replaces `caseWasCalled` in `2026-12-04-ORC-V1-build.md`, row A2)
  looks for any claimed call on the ledger whose `run_id` is the run's, or whose `case_id` is the case's when one is given.
- **Rung 3** (`messagedWithoutReply`) reads the app and text messages by `communications.run_id`, and by `case_id` as the
  second key. Idling's `notify_driver` already writes `runId` on every message, and 0719's wake sweep keys on the same
  column, which is indexed (`ix_communications_run`).
- The call's ledger row is written with both `run_id` and `case_id`, as before.
- **`voiceTestCall.ts`:** the real-driver path needs `--run`, and `--case` is optional.

## Why not the other two (D-ORC119)

- Opening a desk case for every idling run would put about 19 trucks a day on the desk before a person is needed.
- Passing the run id in the case-id field is a workaround, and it is refused.

## For lane P

The idling rung's request is `{ driverId, callId, runId, vehicleId, templateKey: "idling.call", facts }`, with no
`caseId`. Everything else in the handoff stands.

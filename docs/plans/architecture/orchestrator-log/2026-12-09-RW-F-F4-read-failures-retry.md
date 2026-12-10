# RW-F · F#4 — a failed read of 360's own data is retried, never refused (lane F)

**Ruling:** MAIN's audit rulings 2026-12-09, lane F item 3: "F#4 360-side read failures → `WriteStop` retry_later (and
fix MAIN's false comment in fleetpalWritePorts.ts:66 in the same PR — leave granted)".

## What was wrong (measured on origin/main ac49693a2)

These reads threw a plain `Error`:
- `fleetpal_units` and `fleetpal_shops` (`targets.ts:33,42`)
- the order port (`readRepairOrderForFleetpal`)
- the bill's storage (`billFilePort`, `fleetpalWritePorts.ts:74`)

`outcomeOfStop` (`outcome.ts:85-88`) turned that into `refused`. The runner then records `failed` and spends one of the playbook's three attempts on an outage. Also, the approval proof answered a membership `db_error` as `approver_lacks_permission`. The adapter comment "it throws, so the run retries" was false.

## What changes

- `outcome.ts`: new `ReadFailed` (`360_read_failed: <what>: <cause>`), and `read360(what, call)`, which turns anything a 360 read throws into `ReadFailed` (an existing stop passes through). `outcomeOfStop(err, wrote, now)` answers:
  - `ReadFailed` before any write → `retry_later` in `LOOKUP_RETRY_MS` (5 min), reason `360_read_failed`;
  - after a write → `unconfirmed`, as every stop is once something went out.
- Wrapped reads:
  - the order and its approval (`actions.ts`, `approval.ts`)
  - the case and its approval (`issue.ts`)
  - the bill's bytes, in the pre-write check and in the attach step
  - the two staging tables, which throw `ReadFailed` directly
- `approval.ts`: a membership `db_error` throws `ReadFailed`; only `not_found` is "no longer a member". `loadPermissionGrants` is unchanged: it answers closed on a failed read by design (D-IDP3), so an unreadable switch still refuses.
- Shadow: `gateFleetpalWrite` / `gateFleetpalIssue` let `ReadFailed` throw, and the runner's `shadowStop` records it as `unchecked` (`runnerRails.ts:212-215`), not as a refusal.
- `fleetpalWritePorts.ts:66` (MAIN's file, leave granted): the comment now says what happens.

## Tests

`actions.test.ts`, "what the runner is told":
- a `fleetpal_units` read failure is retried with nothing sent;
- a membership read failure is retried, not refused;
- an order port that throws is retried;
- a bill storage failure after the work order went out is `unconfirmed`.

`fleetpalWriteExecutor.test.ts`: the precheck throws `360_read_failed` on an outage.

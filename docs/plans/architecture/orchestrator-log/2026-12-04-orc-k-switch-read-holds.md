# Audit should-fix — an unreadable kill switch holds instead of cancelling; the `mark_sent` race matrix (2026-12-04, lane RED / K)

Two of the quality audit's lane K should-fixes (`2026-12-04-quality-audit.md` §Should fix).

## 1. A failed switch read held nothing and cancelled everything

Before: `readSwitches` read a failed `ops_global_switch` query as `globalDisabled: true` (fail closed, right) and the
runner then CANCELLED the run as if the owner had switched it off — every run the tick claimed, each later restarted by
its detector under new idempotency keys. A failed `ops_playbook_settings` read threw, and the run ended `failed`.

Now: the store says `unreadable: true` when the global read errored (a missing row or the switch on is still a real
"off"). The runner's `readSwitchesOrNull` (`runnerRails.ts`) turns an unreadable or throwing read into null, and:
- at run start → the run waits `SWITCH_UNREADABLE_RECHECK_MIN` (2) and reads again. No step written (the store may be
  what failed), no cycle counted, nothing cancelled;
- right before an action → that action does not run; the run waits, never cancels;
- before an engine case → the case is not opened this claim and is asked for again on the next.
Nothing can act on an unreadable switch: `globalDisabled` is still true, and the null path returns before any action.

Not changed: `idleTextsHandover.ts` (lane P) catches the throw itself and fails closed both ways.

## 2. `mark_sent` on an action already `sent` is refused

`ops-engine.test.mjs` asserted the claim's concurrency only by a regex on `FOR UPDATE SKIP LOCKED`. Added: a second
`mark_sent` on a `sent` action is OP002, and the action stays `sent` with one `mark_sent` event — the database half
of "one send per key".

## Proof

`runner.test.ts` "a switch that cannot be read holds the run and rechecks: nothing acts, nothing is cancelled (audit
2026-12-04)" and "a switch read that throws between two actions stops the second and the run waits, not cancelled";
`store.test.ts` (only a failed read is `unreadable`); `ops-engine.test.mjs` 54/54. Ops + orchestration 617/617.

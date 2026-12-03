# 2026-12-03 — engine audit fixes, part 1: defects 1, 3 and 4 (no migration)

The coordinator's engine audit (2026-12-03) found five defects in lane K's engine. This entry covers the three
that need no schema; defects 2 (D-ORC31's sample is not enforced) and 5 (pilot/holdout edits above Watch skip
D-ORC34's checks) need a migration and follow in their own PR, per process v2 R3/R6.

## Defect 1 — a confirmed action sent after the mode fell (HIGH)

- **Found on main before this PR:** ORC-K6 (#2939, merged while this was being built) already cancels a pending
  action when `effectiveMode` reads `watch` on resume (`resumeAction`, 0704's `cancel`). Because that mode is
  `effectiveMode` over the switches read for THIS action, every way down is covered: owner, org cap, breaker,
  holdout, off the pilot. Only the playbook-lowered case had a test.
- **This PR:** the cancel reason and its audit row now say whether the PLAYBOOK fell (`lowered: "playbook"`, with
  its mode) or only THIS VEHICLE did (`lowered: "vehicle"`: holdout or not on the pilot), and name the approver.
  Tests for each way down: `runner.lowered.test.ts` — "an action confirmed after the check was lowered to watch is
  cancelled, not sent", the cap / holdout / pilot variants, "an action confirmed after the harm breaker lowered
  the playbook is cancelled, not sent", and "a pending action found on replay after the playbook dropped to watch
  is cancelled, not sent".
- **`ops_confirm_action` (0701) is NOT changed, on purpose.** The runner's re-check is at the only moment that
  matters — immediately before the send — and the mode can fall between a confirm and the send anyway, so a
  confirm-time refusal could never replace it. Refusing in SQL would also strand the run in `awaiting_confirm`
  (no one could approve it; only a reject or the run's end clears it) and would restate `effectiveMode` — pilot,
  holdout, cap, global switch — in plpgsql, a second copy of a shared rule. A confirm of an action the runner
  then cancels still counts as an approval in 0703's evidence; that is a person's judgement that the prepared
  action was right, which is what the confirm → act evidence measures.

## Defect 3 — every reminder was a "duplicate" (LOW/MED, worse in practice)

`countSends` counted sends for the run and step key across ALL attempts, but each cycle after a recheck acts again
under the same step key by design. So a playbook's own second message, perfectly clean, was judged `duplicate`
and tripped the breaker. It now counts per (run, step key, attempt) — D-ORC4's step, D-ORC33's "two sends for one
run step". 0691's unique idempotency key already keeps a second outbox row for one step out; the check is the
machine's read of that at send time. Test: "a second cycle's reminder under the same step key is not a duplicate
send" (fails on the old count).

## Defect 4 — silent caps

Every list read in `modules/ops` that decides something now pages to the end in a stable order
(`fetchAllPaged` / `fetchAllPagedIn`, which also chunk id lists):
- `runsForSources`, `recentActs` (moved to `storeReads.ts` for the file budget) — were `.limit(5000)`, which
  PostgREST's 1,000-row ceiling made 1,000 in practice;
- ORC-K6's `readPendingActions` (`.limit(100)`), `pendingPrepared` (`.limit(5000)`, unchunked `.in`), and
  `readHarmCasesDue` (`.limit(500)` on the OLDEST flags first — past 500 flags in the lookback every newer harm
  would never have got its case) plus its unchunked follow-up reads;
- ORC-K6b's `countActs` (`.limit(5000)` on the act steps the D-ORC11 limits count, and an unchunked `.in`) — a
  count cut at PostgREST's 1,000 would let a limit be crossed without a word;
- the case colour's `wait` steps read (`readers.ts`), uncapped but subject to the 1,000-row ceiling at six attempts.
The review sample's reads (`reviewsStore.ts`) and the run timeline already say `truncated` out loud; left as they are.
Test: "the detector and spacing reads page to the end instead of stopping at a silent cap (audit 2026-12-03, defect 4)".

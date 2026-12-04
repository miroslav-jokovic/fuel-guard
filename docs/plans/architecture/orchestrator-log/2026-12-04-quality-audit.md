# 2026-12-04 — quality and architecture audit of what is built (coordinator)

Owner asked for a reliability, architecture and code-quality audit of everything merged for orchestrator v2.
Three read-only reviews on `origin/main` @614d7a43b (engine; idling worker; messaging + consent) plus the open
PRs #3007/#3008. The coordinator re-checked the load-bearing findings at the call site (marked ✓).

**Verdict.** Today's release (0713 + 0714 + W0 + CN0 + the D-ORC45 handover) is safe to ship: no path can text
or call a driver yet (`opsRegistry.ts` registers no messaging executor; IDLE-TEXTS is in Watch). The system is
NOT yet ready for Shadow or `on`: the AI turn (W1) is not on main, and nine findings below must close first.

## Blockers before Shadow (Tue 12-08) — lane K

- **A1. W1's turn is not on main** (no `modules/ops/turn`, nothing reads `OPS_HARNESS_CHECKS` or the AI budget).
  The D-ORC68/69/70/71 checks exist only as names. Shadow days do not count until W1 merges with §8's recorder
  tests.
- **A2. Shadow must run every check and stop only at the executor** (D-ORC51 places the switch third; checks after
  it would never run in Shadow, so Shadow would measure a different policy from `on`). Ruled: D-ORC100.

## Blockers before `on` (Mon 12-14)

| # | Finding (✓ = re-checked) | Where | Lane | Fix |
|---|---|---|---|---|
| B1 ✓ | Mode raise still refused unless via `/promote`'s v1 evidence ladder (100 confirmed actions / 7 days, no skipped rung); 0714 dropped it in SQL only | `modules/ops/routes.ts:272-275`, `:306-368`, `modes.ts:182-197` | K | D-ORC50's switch `off·shadow·on` with fresh sign-in + audit; delete the evidence gate |
| B2 ✓ | "Driving" uses HOS of any age; no HOS = not driving (D-ORC71 unfixed); two tests pin the old behaviour | `orchestration/opsRails.ts:44-52`, `opsRails.test.ts:57,68` | K | missing or older than `HOS_FRESH_MS` = hold; rewrite both tests |
| B3 ✓ | Double text on retry/crash/race: the dedup row is written after Telnyx answers, non-strict | `messaging/actions/textDriver.ts:35-38`, `driverLine.ts:151-156` | M | write `queued` under the key, strict, before `sendSms`; conflict = `replayed` |
| B4 | No revocation except the word STOP: no office "driver said stop" route/button; "don't text me anymore" is filed as a reply (FCC 26-67, D-ORC73) | `routes/driverConsent.ts:48`, `DriverContactConsent.vue:78`, `smsConsentContract.ts:166`, `driverLine.ts:187-190` | M | office revocation route + button writing a revoke row AND `stopped_at`; opt-out intent detection on replies (unclear = opt-out, D-ORC73) |
| B5 | A worker message without `templateKey` skips category opt-outs | `driverMessagingContract.ts:64`, `driverOptOutCheck.ts:20-21` | M | `templateKey` required and in a known category on `notifyDriverAction` |
| B6 | "Reply STOP to end" and the carrier name are only prompt instructions | `idling/prompt.v1.md:39`, `textDriver.ts:50` | M | the sender adds or requires them |
| B7 ✓ | The labelled set measures nothing: 28 of 36 marked `confirmed: true` though only Claude drafted them (D-ORC88); all 28 are "message", so an always-message worker scores 100 % / 90.3 % | `idling/labels.json`, `labels.test.ts:27-31` | P | all 36 unconfirmed until a person confirms; the test runs the fixed rule and the worker; gate on contested + held cases |
| B8 | Escalation still `[]` with "BLOCKED Q-ORC48" though D-ORC92 ruled it; the prompt tells the model it escalates | `idlingWorker.ts:90-95`, `prompt.v1.md:29,55` | P (+C one line) | wire the D-ORC92 rung |
| B9 | Geocoder `{place}` text reaches the prompt outside a marked data block and fills an SMS slot unchecked (links, digits, any length) | `world.ts:111`, `idlingWorker.ts:50` | P | tool text in D-ORC52's marked block; frame check on the filled message; cap place length |

## Fix now (public repository)

- **P1 ✓. Fixture positions are recoverable.** Latitude kept exact (6 decimals), `state` kept, longitude shifted
  by a bounded 4–9° (`replay/corpus.ts:23-27,160-163`). Customer stops, yards and possibly drivers' homes can be
  narrowed down. Re-anonymise (keyed latitude shift too, proven by the replay, or store distances); what is pushed
  stays in history. Also replace the real-looking test data in `corpus.test.ts:9-23` and `escalation.test.ts`.

## Should fix (before T1 or within the Shadow week)

- K: a failed kill-switch read cancels every run in the tick (`store.ts:285`, `runner.ts:124`) — hold and recheck instead.
- K: a thrown error ends a run `failed` and the detector starts a new run with new idempotency keys
  (`scheduler.ts:101-114`, `detector.ts:26-27`) — key turn history by episode; transient errors become waits.
- K: lease 300 s vs an AI tick that can run minutes (`scheduler.ts:16-17`) — renew per turn or claim one AI run at
  a time; bound each tick.
- K: #3008 undercounts spend when a turn crashes after the model call — record spend straight after the call.
- K: concurrency is asserted by regex only (`ops-engine.test.mjs:10-12,90`) — add a matrix: `mark_sent` on a
  `sent` action is refused.
- K: the kill-switch drill (O1) must also prove IDLE-TEXTS is in Watch (its scheduler ignores ops switches).
- P: handover read once per tick and `ownRecord` ignores real `idle_texts` sends (`idleTexts.ts:152`, `world.ts`) —
  only matters if IDLE-TEXTS is turned On before 12-14; keep it in Watch and re-read the handover per send.
- P: fact times for weather/stop/equipment are gather time, not observation time (`idlingWorker.ts:59-65`).
- P: read tools throw on a closed stop (`f.gate!`, `idlingTools.ts:94…178`); the replay test skips those points.
- P: circular replay expectation (`idling.replay.test.ts:27-29`); `no_consent` never exercised.
- P: restated figures in `idlingWorker.ts:37` and `packages/shared/src/ops/worker.ts:38-58` — build from constants.
- P: corpus churn: `exported_at` rewrites all 194 files each export (~1 MB/day).
- M: the stored script is rebuilt server-side, not the words shown (`DriverContactConsent.vue:41,58,89`,
  `driverVerbalConsent.ts:69-73`) — GET returns words + version, POST echoes it, mismatch refused; show the phone.
- M: two consent sources disagree and `driver_text_numbers` (keyed by phone, not driver) wins; training "agree"
  writes no consent row (`training/assignments.ts:74`, `driverLine.ts:110-116,222-227`) — gate sends on both.
- M: a STOP landing between the state read and `sendSms` is missed (`driverLine.ts:136-151`) — re-read before send.
- M: any pre-send DB error is `uncertain` (never retried) instead of `held` (`notifyDriver.ts:44-50`).
- M: 0713's guard lets any service-role update move a consent to another driver (`0713:123`) — only inside
  `merge_driver_v2`.

## What is solid

- Engine crash safety: steps written before effects, unique outbox key, a crash after "sent" ends `unverified` and
  is never resent; switches read before every action and fail closed; one failing run never stops the others.
- Handover (D-ORC45) is one-way and fails closed; tools read the ruled constants; no DPF reason; no figure in the
  prompt file.
- Consent evidence is append-only for the service role, in `RETENTION_FORBIDDEN`, org-scoped, role-gated; STOP is
  honoured on the next send in every category; unknown position = the strict all-US window.
- Migrations 0713/0714 (and #3008's 0715) are safe in the deploy window.

# 2026-12-06 — lane P: the call as the idling card's third step (ORC-V1 rung 3, D-ORC119)

Built on V's #3088 (calls keyed on the run) per V's handoff. Released with 40b6b64 (0726).

## What changes

- **Card version 3:** `messaging.call_driver` joins `actions`, `tools.action` and the `"call"` channel, after
  `notify_driver` (app + SMS). `maxToolCalls` + 1. Prompt v4 says when to ask for the call: after the worker's
  message, still idling, no reply, still not legitimate. It never says when the call may ring; that is the
  dialer's `callPreDial` (D-ORC51).
- **The call is planned in code** (`idlingCallTool.plan`):
  - `runId` = the run, no `caseId` (D-ORC119), `callId = idlingMessageId(run, "call")` (one per run, replay-safe),
    `templateKey` `idling.call` (the idling opt-out covers calls), `vehicleId` = the run's;
  - facts from `IdlingFacts`: truck, place (`idlingPlace`), idle minutes, first name;
  - the model's input is the empty object: it writes nothing and names nothing. An unknown name or place makes the
    call's own input invalid, so no call goes on a guess.
- **A held or refused call fails** (`opsExecutionOfCall`, V's) and is not retried. The worker is told why, and the run
  moves on to its escalation.
- **First name:** the roster's `readFleetIdentities` (already read for the fuel level) → the seat held by the run's
  driver → its display name's first word (`first_name` comes first), in title case. The roster placeholder
  `UNNAMED_DRIVER` is refused. Production 2026-12-06: 187 of 187 drivers on a truck have a first name.

## Recordings (D-ORC59), idling@4

All 36 labelled stops re-recorded on claude-opus-5-5: 36 messaged, 0 fallbacks, **0 calls asked for** (every stop is
recorded at its first point, before any message, where the prompt says never call), bar cleared, $1.53. The recorder
fails every call ("recorded, never dialled"), so a call never leaves a recording. This also re-records #3091's
`counts_as_at_stop_now`.

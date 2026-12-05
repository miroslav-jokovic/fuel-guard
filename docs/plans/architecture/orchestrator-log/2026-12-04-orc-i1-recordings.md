# 2026-12-04 — ORC-I1: the idling worker connected, and its first real recordings (lane P)

## What is connected

- **`idlingRuntime(readWorld, worker?)`:**
  - The declaration is now the worker's card, version 2. Its one action is `messaging.notify_driver`, which goes to
    the app and SMS together.
  - The code rule keeps its decisions and now sends through `notify_driver` too.
  - Harness check 1 refuses an action the declaration does not list, so the rule and the worker must agree on it.
- **`opsRegistry`** hands the runner the worker, with `gatherIdlingWorkerFacts` (#3033) as its per-turn reader.
- **What this does not change in production:**
  - The idling playbook's mode is Watch, so every message, the worker's or the rule's, is recorded as `would_act`
    and nothing is sent (D-ORC11).
  - IDLE-TEXTS stays the system of record.
  - No `notify_driver` executor is registered yet (lane M), so a mode above Watch would hold `no_executor`.
- **A host without `ANTHROPIC_API_KEY`** falls back to the code rule on every turn (D-ORC54).

## The recordings: the real engine, the real model, the anonymised corpus

- **The recorder** (`replay/recordTurns.ts`) runs each of the 36 labelled stops through the real engine and model:
  - `runOne` on the memory store
  - the gate and every rail
  - `runTurn`, the harness, and `claude-opus-5-5`
- **What it writes:**
  - one `recordings/<fixture>.json` per stop: the decision, the filled message, every tool call, each refusal with
    the words the model was told, and the usage
  - `baseline.json`, the labelled-set score (`labelScore.ts`)
- **The executor records and sends nothing**, and nothing reads or writes a database.
- **Its limit:** the corpus does not carry the worker's own facts (fuel, history, consent per channel …). The
  recordings measure judgement on the gate's facts only; the shadow week measures the rest.

## What the first runs found, and what was fixed (each one measured, then re-recorded)

| Run | Messaged | Refused by the harness | Cause | Fix |
|---|---|---|---|---|
| 1st call | 0 | — | the API refused `decide`'s schema (top-level `anyOf`): every turn failed `api_error` | #3038, merged |
| prompt v2 | 16 / 36 | 18 `frame_failed` | the model wrote `{place}` where the place was unknown, and was told "read vehicle_now first", which it had; 9 turns then ran out of tool calls | the harness now says "unknown, write it without {place}"; `maxToolCalls` = read tools + 2; prompt v3 |
| trial, prompt v2 | 0 / 1 | 1 | "Hi from Silvicom 360": the prompt said "Name the company", and the product name's digits fail the frame | prompt v3: the send path adds the carrier and the STOP line (B6), so the model writes the body only |
| **prompt v3** | **36 / 36** | **0** | — | — |

**The baseline (`idling@3`, cost about $1.00 for 36 turns, about $0.03 a turn):**
- **Held stops:** 0 of 158 messaged. A held stop never wakes the model (D-ORC68), so this is the engine's result,
  not the model's.
- **Fallbacks:** 0. Every turn ended in its own `decide`: 36 `waiting`.
- **Confirmed labels:** unmeasured. No person has confirmed any (D-ORC112 B7).
- **Contested cases:** the worker messaged all 8, as the rule does. On the corpus's facts it agrees with the rule on
  every stop.
  - The three draft "leave" cases (3, 23, 28) are stops the rule also messages. The worker found no policy reason in
    the gate's facts to leave them.
  - Whether a reason the corpus does not carry (history, consent, place) changes that is exactly what Shadow
    measures.
- **Messages:** at most 204 characters. Every one was written with slots and filled by the harness. Example:
  "Hi, truck T5419 has been idling for 39 minutes. If the engine isn't needed, could you please turn it off? If it is
  needed, just reply and let us know why."

## The gate (`lint:agent-fixtures`)

- **Triggered by `worker,` in `runtime.ts`.** From here it requires recordings and a baseline under `idling@3`.
- **New refusals** (privacy, since the repository is public):
  - a recording that is not of a labelled stop
  - a recording holding a UUID or a phone number
- Its self-test plants 15 violations, and each is refused.

## Engine changes on RED's behalf

- **A held action's `detail.why`** now keeps the words the harness told the model, so a review reads why a message
  was refused.
- **`frameMessage`** tells a slot that was not read apart from one read as unknown.

## Next

- Shadow from Tue 12-08: the worker decides on live stops, in Watch, with its own facts.
- A person confirms the labels; the confirmed part of the score becomes measurable.
- IDLE-TEXTS stays in Watch.

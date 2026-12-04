# 2026-12-04 — ORC-I0 anonymisation 2 and the labelled set's honest score (lane P; D-ORC112 P1 + B7)

Done first, per the coordinator's quality audit (PR #3016, D-ORC112).

## P1: the corpus's positions were recoverable. Now they are not.

**The finding (correct):** anonymisation 1 shifted longitude only, by 4–9°, and kept the exact latitude and the
state. Knowing the state and the latitude, a stop is a one-dimensional search away.

**Anonymisation 2 (`replay/corpus.ts`)** moves both co-ordinates and the state, while the gate's answers stay the
same:

| Fact | v1 | v2 |
|---|---|---|
| truck, stop and yard positions | longitude + keyed 4–9° | a keyed **rotation of the sphere** per run (axis uniform on the sphere, angle 30–150°), redrawn until no point of the run lands in North America |
| state | kept | a **stand-in with the same quiet-hours zones** (`standInState`: the first two-letter code `smsZonesFor` answers the same for). IL becomes the first Central code, not IL |
| `about` text | named the state | "a state answering as XX" |
| export time | in every fixture | once, in `fixtures/manifest.json` |

Why the gate cannot tell the difference:
- `metersBetween` is the haversine, which depends only on the angle between two points, and a rotation keeps every
  angle. So every "moved", "at the stop" and "at the yard" answer is unchanged.
- Quiet hours read only `smsZonesFor(state)`, and the stand-in has the same zones by construction.

**Re-exported, not re-labelled:**
- `orc:idling-replay` gained `--until`: only runs that had ended by that instant. It was run read-only against
  production with `--until 2026-12-04T14:59:06.695Z`, the first export's instant, and no `--sheet`, so HERE was not
  called and no names were written.
- The result is 194 runs → 194 fixtures, **the same 194 names**, and the same 36 would-text stops. So
  `labels.json` still names them, and the labelled set (D-ORC88) is unchanged.

**Proof:**
- **The replay test, on the new fixtures:** the gate reaches every recorded decision at every point. All 433 idling
  tests pass.
- **A scan of the corpus:** 2,817 positions, none inside the North America box. The state codes left are stand-ins.
- **`corpus.test.ts`:**
  - both co-ordinates leave North America, the latitude moves by more than 1°, and a truck-to-stop distance is
    kept to 10⁻⁶ m
  - IL's stand-in equals MN's (both Central) and differs from NY's
  - a new case shows a driver who has not agreed answers `no_consent` after anonymisation. The corpus has none,
    because Watch judges an unasked number as agreed

**The gate (`lint:agent-fixtures`)** reads `ANONYMISATION_VERSION`, `NORTH_AMERICA` and the placeholder from
`corpus.ts`, never restating them. It now refuses:
- a fixture under an older anonymisation
- any `"lat", "lng"` pair inside the box. This catches the class of leak, not just v1.
- `exported_at` repeated in a fixture
- a manifest that miscounts

Its self-test plants 11 violations, and each is refused.

**Test data made neutral (the repository is public):**
- The Elgin, IL point `42.0372, -88.2812` was used in six idling test files and the IDLE-TEXTS test. It is now
  `40, -100`, open country in Kansas.
- `+1 708 555-0123` is now `+1 555 555-0123`.
- "Airport Rd, Elgin, IL", "239 Wind Rd" and "Ana Petrovic" are gone, replaced by made-up values.
- `escalation.test.ts` named a real McLeod login. It is now "dispatcher-a".

## B7: the labels were Claude's draft, and the test did not run anything

- **`labels.json`:** all 36 cases are now `confirmed: false`, and its text says plainly that this is Claude's draft
  for the coordinator and no person has confirmed one.
- **`labelScore.ts`** is a new scorer. The fixed rule uses it today, and the worker's recorded turns will use it.
  It has three parts:
  - **Held:** the 158 stops the rule held throughout. A decider must message none. This is what stops an
    always-message worker.
  - **Confirmed:** labels a person confirmed. A decider's agreement must reach the rule's. With none confirmed this
    part is **unmeasured (null)**, never a default pass.
  - **Contested:** the 8 non-"message" labels, reported case by case.
- **`labels.test.ts` now runs things.** It replays the fixed rule over the corpus to decide each stop: the rule
  messages no held stop and messages all 8 contested ones. It also runs:
  - an **always-message worker**, which messages all 158 held stops and is refused
  - a decider that flips one confirmed case, which is refused once a person has confirmed that case

## SHOULD-FIX done here

- **The circular replay expectation:** `expect === "would_text"` is now checked against today's gate's replay, not
  against the recording it was exported from.
- **`exported_at`:** moved to one manifest.

## Still to do (order: before Mon 12-14)

- **B8:** the D-ORC92 escalation rung. #3013 is merged, so the rung is now reachable.
- **B9:** the `{place}` slot inside D-ORC52's marked data block; the frame check on the FILLED message; a cap on
  place length.
- **SHOULD-FIX:**
  - observed times per source for the weather, stop and equipment facts
  - tools that answer "unknown" on a closed stop instead of `f.gate!`
  - the "10 minutes", "9:00–20:00" and "320" strings built from constants
- IDLE-TEXTS stays in Watch until the worker is on.

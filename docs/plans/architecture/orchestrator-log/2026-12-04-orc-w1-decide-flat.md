# 2026-12-04: the worker's `decide` tool was refused by the API, so every real turn fell back (lane P, for RED)

This was found while recording the idling worker's first real turns (ORC-I1), and fixed in RED's files on their
behalf.

**What happened**
- The first real call returned `400 tools.N.custom.input_schema.type: Field required`.
- `decide`'s wire schema (`opsDecideWireSchema`) was a discriminated union, which `strictToolSchema` renders as a
  top-level `anyOf`. The Messages API accepts a tool's input only as an object at the top level.
- Wrapping the union in `{type: "object", anyOf: …}` is refused too: "input_schema does not support oneOf, allOf,
  or anyOf at the top level".
- So every turn on main fails with `api_error` and the code rule decides (D-ORC54).
- No worker is connected yet, so nothing in production has run a turn. It would have from the first worker's PR.

**Why the tests did not see it**
- `toolTurn.test.ts` and `runTurn.test.ts` script the client, so the schema never reaches the API.
- One test asserted the refused shape: "its union goes out as anyOf, which strict tools accept".

**The fix**
- **`opsDecideWireSchema` is one strict object:**
  - `outcome` is the enum of `OPS_DECIDE_OUTCOMES`
  - `summary`
  - each branch's own field, made nullable: `minutes`, `reason`, `factIds`
- **The strict check is unchanged.** `opsDecideSchema`, the union with its bounds, still validates what comes back.
  It picks the branch from `outcome` and drops the other branches' nulls. A branch missing its own field goes back to
  the model once, as before.
- **Measured against the API:** a `waiting` and an `escalate` came back in this shape, and both passed
  `opsDecideSchema`.
- **The `decide` description** now says which field each outcome fills, and that the rest are null.
- **`strictToolSchema` now refuses any input that is not one object at the top**, so this class fails in a unit test
  instead of on the first real call. A new test covers it.

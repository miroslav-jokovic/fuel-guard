# RW-F · F#11 — the completion is sent through its contract (lane F)

**Ruling:** MAIN's audit rulings 2026-12-09, lane F item 6 ("F#11").

**What was wrong:** `fleetpalWorkOrderFinishSchema` (`WorkOrderFinishRequest`) was declared and never used. `ensureCompleted` posted a literal `{}`, the only FleetPal write not parsed through its contract.

**What changes:**
- `steps.ts` parses the body through `fleetpalWorkOrderFinishSchema` before the POST, as every other write does.
- The body stays empty on purpose:
  - `completed` defaults to now on complete (spec);
  - `pms_to_reset`, `defects_to_resolve`, `issues_to_close` and the service-task fields are a person's choice, never ours.
- The test fake now records each JSON write's body (`bodies`).

**Test:** `actions.test.ts`, "completes with the finish contract's empty body … (F#11)".

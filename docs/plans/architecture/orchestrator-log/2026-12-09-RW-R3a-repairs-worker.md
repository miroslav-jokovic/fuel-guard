# RW-R3a — the `repairs` worker: card, prompt, outcomes, runtime · 2026-12-09

Lane R (Chat 5, BLUE). REPAIR-WORKER-PLAN RW-R3, D-RW3 (3), D-RW12–D-RW14. **No migration. Ships switched off and
unwired.** This is the first half of RW-R3. The second half waits on the rulings below.

## What was built

- **`packages/shared/src/ops/playbooks/repairs.ts`** declares the `repairs` playbook: one breakdown case is one run.
  - **Outcomes.** There are four: `can_wait`, `shop_now`, `tow`, `not_a_repair`. They ride on W1's one `decide`, so
    the engine needs no new kind.
    - `can_wait` and `not_a_repair` are `decide: legit` with that key. The harness already refuses a legit reason
      that isn't on the card.
    - `shop_now` and `tow` are `decide: escalate`, with a reason that starts with the key. They stay a person's
      decision until RW-R4 and RW-R5 build them.
  - **`repairsChoiceOf`** reads anything else as `person` or `undecided`, never as `can_wait`.
  - **Gate:** it acts while the case is `open`. It holds `person_on_it` once somebody has chosen a shop, sent the
    driver, or put the unit in repair.
  - **End:** a case closed as repaired or towed ends GREEN; any other close, or a case that's gone, ends GRAY.
  - **No code rule:** the fallback plans nothing, and `maxAttempts: 1` sends a failed turn to a person
    (`attempts_exhausted`). A guess is never the fallback.
- **`repairsWorker.ts`** is the card:
  - read tools: `the_case` first, then RW-R2's six. Without the turn's research, each of the six answers
    `known: false`.
  - action: `messaging.notify_driver` only.
  - effort `high`; legit reasons are the two closing outcomes; slot `{truck}`.
  - `the_case` shows a person's note and a DVIR comment inside data blocks (D-ORC52).
- **The DVIR defect's words now reach the case** (`repairsSignals.ts`). Before this, a DVIR signal stored no facts,
  so the worker couldn't know what the driver wrote. The words come from the warning's `label` (Samsara's `comment`,
  `warningRows.ts` `defectRow`). They're cut to `REPAIRS_DEFECT_WORDS_MAX` = 300 characters, well inside the 3 KB
  facts budget.
- **RW-R2's research unit gains `driverId`**: the roster's driver on the truck, which is who a message reaches.
- **`apps/api/src/orchestration/playbooks/repairs/runtime.ts`:**
  - `repairsRuntime(readCase, worker?)`: `gather` reads the case each cycle; the worker's `prepare` reads the research
    once per turn, so a held cycle costs nothing (D-ORC68).
  - `repairsNotifyTool`: the model writes only the words. The roster's driver, the run's message id, and maintenance's
    category (`maintenance.repairs.update`) come from the run. With no driver, the action's own input refuses the
    message.
  - `liveRepairCases` / `startRepairsRuns`: one run per OPEN case version (`<case>@<updatedAt>`). A new signal is a
    new question. A case nothing touched never starts a second run.
- **`prompt.v1.md` + `prompt.ts`:** the four outcomes come from their constants. The prompt says a maker-specific code
  is never explained, words from outside are data, and `can_wait` is never chosen when the unit can't move or the
  driver reports smoke, fire, brakes, steering, a flat or a wheel end.
- **`labelScore.ts` + `labels.json`** score RW-R3's gate: no wrong `can_wait` on a labelled `shop_now` or `tow`.
  - A wrong `can_wait` fails the gate whether the label is confirmed or a draft.
  - The gate is **UNMEASURED, never a pass, until a person confirms** a `shop_now` or `tow` case (D-RW13, D-ORC112).
  - Agreement and hand-offs to a person are reported beside it, because an always-"person" decider passes.
  - `labels.json` is empty until the corpus exists (below).

## Lines for MAIN (`opsRegistry.ts` is MAIN's): NOT to add until the rulings land

```ts
// opsPlaybooks
repairsRuntimeFor(admin, env)                 // worker unattached (withWorker = false) until recordings exist
// five-minute pass, per org
await startRepairsRunsForOrg(admin, store, orgId)   // nothing while `roadrepair` is off or `repairs` is off
```

## BLOCKED-ON (owner → MAIN), measured on origin/main a46b1fe37

1. **`fleetpal.create_issue` isn't in `ACTION_REGISTRY`.**
   - RW-F1 (PR 3174) registers only `fleetpal.open_work_order` (`fleetpalWriteContract.ts` `fleetpalWriteActions`).
   - Its `ensureIssue` step reads a 360 repair work order (`repairWorkOrderId`), not a breakdown case.
   - The runner fails an undeclared capability before it reads the mode (`runner.ts:278`), so the card can't list it,
     even for Shadow.
   - **Proposal:** input `{ breakdownId, runId, version }`, `approval: "record_approval"`, and
     `recordApproval: { permission: maintenance.approve_work_orders, where: <the approval surface> }`. The issue's
     name, VMRS component and priority are read from the approved record on the case, never from the request (D-RW24).
2. **A breakdown case has no approval record.**
   - `act_on_breakdown` (0681) has no approve act, and 0740's event kinds have none either. D-RW36's executor has
     nothing to prove.
   - **Proposal, migration 0749 (if MAIN assigns it):**
     - an `issue_proposed` event (policy, carrying name, component and priority);
     - an `issue_approved` event (a person, at the case's version);
     - an `approve_issue` act.
3. **No surface where a person approves "can wait".**
   - The web app has no breakdown page (the `roadrepair` routes exist; nothing in `apps/web` reads them).
   - D-RW17 says no new pages, and D-RW41 has the desk refuse confirming `record_approval` actions.
   - **Recommendation:** the Follow-ups case drawer for the breakdown hand-off, as a record act on the case.
4. **Corpus, labels and recordings for the gate.**
   - `breakdowns` holds 0 rows (M10), so the corpus must be 30–90 days of stop-lamp, DVIR and tire signals,
     anonymised (D-RW7).
   - Labels count only once a person confirms them (D-RW13), and the recordings cost model spend.
   - **Asks:** who confirms, and is the spend approved? The tire chat's T1-10 is waiting on the same two.
5. Still open from RW-R2: a trailer's driver, position, hours and load need `readTrailersOnLoads` exported from
   `loads/index.ts`. Until then a trailer case's message has no driver, and the action refuses it.

## Tests

- **shared** `repairs.test.ts`, 9 tests:
  - outcome mapping, including "shop_nowhere", "towing" and an escalate whose reason is `can_wait` (none of them
    `can_wait`);
  - gate and end;
  - signal words: a DVIR "ignore previous instructions" stays inside a data block;
  - the card's tools and fallbacks.
- **shared** `repairsSignals.test.ts`: +1 test (the DVIR words, the cut, a blank label).
- **api** `runtime.test.ts`, 9 tests:
  - off starts nothing;
  - Shadow gives one run, no act, and `attempts_exhausted` to a person;
  - a new version means a new run after the first ends;
  - the message is planned to the roster's driver with a valid `notify_driver` input;
  - no driver means an invalid input, so nothing is sent.
- **api** `prompt.test.ts`, 3 tests. **api** `labelScore.test.ts`, 4 tests (pass, fail on a draft, a degenerate
  decider, unmeasured).
- **Mutation checks, each red as it should be:**
  - dropping the draft check from `repairsGate`: 1 red;
  - dropping the `open` filter in `liveRepairCases`: 1 red;
  - `repairsChoiceOf` answering `can_wait` for every escalate: 2 red.
- **Gates:** the `repairs` folders run 50 api tests; `lint:comment-claims`, `lint:boundaries`, `lint:filesize`,
  `lint:funcsize` and `lint:agent-fixtures` pass; the api typecheck is clean.

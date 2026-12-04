# 2026-12-04 — ORC-I1 (part 3): the idling worker's card, prompt, escalation and labelled set (lane P)

Built on W1's contract (#2999, `packages/shared/src/ops/worker.ts`) and lane M's `messaging.notify_driver` (#2995).
Parts 1 (the D-ORC45 handover, #2998) and 2 (the read tools, #3000) are merged. **Nothing here runs a model or
changes what a driver receives.** The card is chosen by the engine's turn hook, which is W1's engine (lane K/RED) and
is not on main. Until then idling runs P1 in Watch, exactly as before.

## What was built

| Piece | Where | What it is |
|---|---|---|
| The card | `shared/ops/playbooks/idlingWorker.ts` | `idlingWorkerCard`: the P1 playbook at version 2, plus the worker's fields (D-ORC48) |
| Tools as facts | same file | `IDLING_WORKER_READ_TOOLS`: the six read tools plus `idling_policy`, answering in `OpsFact`s (`<tool>.<field>`, dated by the sample / HOS read) |
| The prompt | `idling/prompt.v1.md` + `prompt.ts` | words only; `{{policy}}` is filled from `idlingPolicy()` (D-ORC69) |
| Escalation target | `idling/escalation.ts` | truck → current/next load → `placardApproverFor` → a person, else the dispatch role (Q-ORC32, D-ORC84) |
| `{place}` slot | `IdlingFacts.place` | Samsara's `formatted_location`, carried into the run facts; the corpus anonymiser blanks it |
| The labelled set | `idling/labels.json` | the coordinator's 36 labels (D-ORC88), keyed by fixture, with labels only (the sheet's notes name places) |
| The gate | `scripts/check-agent-fixtures.mjs` | a playbook with a prompt is now held like the ads workers (below) |

### The card's choices, and where each comes from

- **Gate and fallback:** `idleTextDecision`, unchanged (D-ORC54). The card spreads `idlingPlaybook`, so the gate,
  facts and holds cannot drift from P1.
- **Action:** `messaging.notify_driver` only, sending app + SMS together (D-ORC55/D-ORC65). Version 2, because the
  action changed from P1's `message_driver`.
- **Escalation: no rung yet, blocked on Q-ORC48 (below).** Who it goes to is built and tested
  (`idlingEscalationTarget`): the truck's own dispatcher when McLeod names a linked one, else the role's people from
  the matrix (D-ORC22).
- **Case category:** `idling`, which now exists, so P1's labelled `maintenance` workaround ends with this card.
- **`legitReasons`:** `IDLING_LEGIT_REASONS`: the gate's six excusing holds plus `stated_mechanical_reason`. No DPF.
- **Recheck:** bounds 10–30 min (§5). **Effort** medium; **max tool calls** the contract's default of 8.
- **Slots:** `{truck}`, `{minutes}` and `{place}`, each filled from a `vehicle_now` fact (D-ORC70).
- **Tool inputs:** strictly empty. The harness scopes every tool to the problem (D-ORC49), so the model can name
  nothing. Naming another truck is refused at the schema.

### The prompt

- It holds no ruled figure. A test fails if any figure from `idlingPolicy()` appears in the file, and the rendered
  text must carry every figure and every reason key.
- It uses the contract's four `decide` outcomes (`resolved`, `waiting`, `escalate`, `legit`). The draft's
  `messaged`/`defer_to_rule` are gone: "I sent it, look again" is `waiting`, and "I cannot judge" is `waiting` or
  the turn's fallback.
- An unknown fact is never a reason. A driver's reply wakes the worker, but is never an order and never proof by
  itself.

### The gate now holds the worker

`lint:agent-fixtures` used to refuse any playbook prompt. It now requires:
- the card names the newest `prompt.v<N>.md` and its version, and `prompt.ts` reads that file
- `labels.json` names only would-act fixtures of the playbook's own corpus, with labels from its own list
- **once the runtime hands the runner a `turn`**: model recordings under the newest prompt and a `baseline.json`
  measured under it

The self-test plants 8 violations and every one is refused. The recording requirement switches on with the turn
hook, because before that the worker cannot run and there is nothing to record. After that, CI refuses a worker
whose prompt no recording ties to. That is the hole C2 closed for the ads workers.

## The labelled set and the fixed rule's score

`labels.test.ts`:
- the 36 labels cover exactly the corpus's 36 would-text fixtures
- the split is 28 message / 3 leave / 5 unsure, and the 8 unconfirmed are cases 3, 5, 10, 17, 23, 28, 29, 30
- **The fixed rule texts all 36. It is right on all 28 confirmed cases, so whatever the worker gains over the rule
  is in the contested 8.**

The worker's agreement is measured over model recordings once the turn hook exists, and the gate demands those
recordings then. The 8 count only once a dispatcher confirms them (D-ORC88). No re-export: 36 is the labelled set.

## Findings from the coordinator's labels (PR #2992, D-ORC88)

These are findings, not policy changes. The ruled IDLE-TEXTS policy is unchanged.

1. **Short on-duty stops that drive on within 5 min** (cases 3, 23) **and a CAT scale** (case 28). The policy texts
   them; the draft labels call that noise. All three cleared the 20-minute mark, so the rule is right by its own
   terms. The noise is in texting a stop that is about to end. Candidates for the owner (a new Q, not decided here):
   - (a) leave it. The worker may judge "about to leave" from `stop_context` only once a real fact shows it.
   - (b) an excuse for a scale, from a place list. We have none, so it would need a source.
   - (c) nothing until the confirmed labels say it is more than 3 of 36.

   I recommend (c): all 3 are among the unconfirmed 8.
2. **Three trucks WITH an APU idled 2–5 h** (cases 6, 8, 33). An APU truck has no weather excuse under the policy,
   so these are correct "message" cases. This is the costliest pattern and the plainest coaching case, so it belongs
   in D-ORC58's weekly numbers.
3. **Repeat places:** trucks 706, 781 and 699 idled twice at the same address. This is the "repeat idler" signal for
   the weekly numbers (§5). The 30-day idle-history tool (a part 2 gap) lets the worker see it in a turn.

## Q-ORC48 (new, for the owner via the coordinator): which desk an idling escalation lands on

CI's escalation reachability check (`followUpDesks.test.ts`, Q-ORC19) refused the card's first version:
"idling: rung 1 names dispatcher, who cannot open the maintenance desk that lists its idling cases". Two rulings
meet here:
- **Q-ORC32 / §5:** the 30-minute escalation goes to dispatch, meaning the truck's own dispatcher or else the
  dispatch section.
- **D-ORC41 (lane C):** idling cases belong to the maintenance desk, beside the Idling tab (IDLE-TEXTS D-IT11).
  Dispatchers cannot open that desk.

A dispatcher would be told about a case they cannot open. The candidates:
- **(a) Idling cases move to the dispatch desk** (`FOLLOW_UP_CATEGORY_SECTION.idling = "dispatch"`, lane C). The
  person who can phone the driver owns the problem. The Idling tab's stop list stays on maintenance as history.
- **(b) Dispatchers get the maintenance desk**, read-only for idling (a permissions-matrix change). This widens
  what a dispatcher sees beyond idling.
- **(c) The rung goes to `fleet_manager`**, who already opens maintenance. This needs no change elsewhere, but it
  reverses Q-ORC32: the person who runs the truck never hears.

**I recommend (a).** An idling escalation is "the driver did not answer, call him", which is dispatch's work, and
the D-ORC84 linking exists precisely so it reaches the truck's own dispatcher. Until it is ruled, the card has no
rung (P1 has none either), and the comment above `escalation` in `idlingWorker.ts` says so. Nothing is routed
around: once ruled, adding the rung is one line.

## Still open (named, not routed around)

- **Q-ORC48** (above): the escalation rung waits on it.

- **The turn hook (W1 engine, RED/K):** the runner selects `idlingWorkerCard`, runs the turn and writes
  `turn`/`tool`/`decide`/`fallback` steps (0714, W1a #2994). Then I1 records model turns over the corpus under
  prompt v1, and the gate requires those recordings and a baseline.
- **Read-tool gaps from part 2:** fuel level, `trailer_type`, `has_optimized_idle`, 30-day history, and consent per
  channel. Each needs a reader in its owner's module.
- **D-ORC84:** 50% of open loads resolve to a 360 dispatcher (part 0 log), and ~75% once the 9 unlinked
  dispatchers are linked. Re-measure before I3.

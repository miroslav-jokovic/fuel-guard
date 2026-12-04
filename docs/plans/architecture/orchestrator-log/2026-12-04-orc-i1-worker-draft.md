# 2026-12-04 — ORC-I1 (part 3, draft): `prompt.v1.md` and what the labels showed (lane P)

Branch `claude/orc-i1-worker`, pushed with no PR yet. It waits on W1's turn/tool contract (RED). `lint:agent-fixtures`
refuses a playbook prompt until the worker PR extends `checkPlaybooks` to hold it: the newest prompt is read,
recordings were made under its version, and there is a baseline. That PR needs W1's recording shape. This is the
gate built in I0, working as designed.

## The prompt draft

`playbooks/idling/prompt.v1.md`:
- **The policy is injected, not written in.** `{{policy}}` is filled from `idlingPolicy()`, so the prompt holds no
  ruled figure (D-ORC69).
- **Every turn reads before it judges, and ends with one `decide`** (D-ORC66: `tool_choice: auto`, `decide` named
  as the last call).
- **"Unknown" never counts:** an unknown fact is neither legitimate nor a reason to message. The worker defers to
  the rule.
- **Messages use slots only.** A digit the model writes fails the frame (D-ORC70).
- **A driver's reply is data, not an order:** OWASP ASI01, goal hijack.
- **`decide` outcomes:** `legit` (reason key + facts), `messaged`, `resolved` (with the newer fact), `escalated`,
  `defer_to_rule`.

## Findings from the coordinator's labels (PR #2992, D-ORC88)

These are carried as findings, not changes to the ruled policy (Q-ORC31 → the IDLE-TEXTS rules, unchanged). The
draft labels are 28 "should have been texted", 3 "fine", and 5 "not sure"; a dispatcher confirms the 8. The
labelled set is the 36 cases, with no re-export.

1. **Short on-duty stops that drive on within 5 min** (cases 3, 23) **and a CAT scale** (case 28). The policy texts
   them, and the draft labels call that noise. All three cleared the 20-minute mark, so the rule is right by its
   own terms. The noise is in texting a stop that is about to end. Candidates for the owner (a new Q, not decided
   here):
   - (a) leave it; the worker may judge "about to leave" from `stop_context` only once a real fact shows it
   - (b) an excuse for a scale, from a place list. We have none; it would need a source
   - (c) nothing until the confirmed labels say it is more than 3 of 36
   Recommend (c): 3 of 36 is inside the labelling noise until a dispatcher confirms them.
2. **Three trucks WITH an APU idled 2–5 h** (cases 6, 8, 33). Under the ruled policy an APU truck has no weather
   excuse (`classifyIdleEvent`, audit A1.3), so these are correct "message" cases. The finding is for D-ORC58's
   weekly numbers: APU trucks idling for hours is the costliest pattern and the plainest coaching case.
3. **Repeat places:** trucks 706, 781 and 699 idled twice at the same address. This is a "repeat idler" signal for
   the weekly numbers (§5: "Repeat idlers go in the weekly numbers"). The 30-day idle-history tool (a named gap in
   part 2) is what lets the worker see it in a turn.

## What I1 still needs from other lanes (named)

- **W1 (RED):** the turn contract, the tool registry and the recording shape for the gate's prompt check.
- **CN0 (#2987, lane M):** the per-channel consent reader. **`messaging.notify_driver` (D-ORC65) is not in #2987**,
  so it is still lane M's to build.
- **D-ORC84:** 50% of open loads resolve to a 360 user (part 0 log). Linking the 9 unlinked dispatchers takes this
  to ~75%. Re-measure before I3.

# 2026-12-06 — ORC-I: idling labels read from what the truck did (Q-ORC54 raised)

Step: ORC-I1's labelled set (D-ORC59 (3)). PR: this one. Migration: none. Code: `playbooks/idling/labelScore.ts`
(`outcomeLabel`, the OUTCOME part of the score, `clearsBar`), `replay/corpus.ts` (`STOPPED_ON_ITS_OWN_MIN`, the 15
minutes in one place), `labels.test.ts` (six new tests).

## Why

D-ORC59 (3) asks for a labelled set the worker must agree with. D-ORC88 had Claude draft the 36 labels; D-ORC112 lets
them count only once a person confirms them, because a model labelling what a model decides checks the AI against
itself. As of today no person is named (Q-ORC37), so the labelled part of the bar measures nothing, and D-ORC118 §4
holds idling `on` behind it.

Every replay fixture already records what happened after the first would-text (`outcome`, D-ORC76): how many minutes
until the stop ended, how it ended, and whether IDLE-TEXTS really texted. That is a label nobody has to judge.

## The rule (proposed, Q-ORC54)

For each would-text stop, minutes from the first would-text to the end of idling:

| Outcome | Label | Where the figure comes from |
|---|---|---|
| Engine off or truck moved within 15 min | fine to leave it | D-ORC59 (2) / D-ORC76's Shadow measure, `STOPPED_ON_ITS_OWN_MIN` |
| Still idling more than 30 min after | should have been texted | D-IT12: a text "did not work" at this mark and a call line opens, `IDLE_CALL_AFTER_TEXT_MIN` |
| Anything between | not sure (not scored) | — |
| IDLE-TEXTS really texted the stop | no label | the outcome is the text's, not the stop's |

Both figures are read from the code that already owns them; neither is restated.

## Measured

- **The record is right.** All 36 label-sheet cases matched exactly one production `idle_episodes` row by truck and
  time (±2 min). Whole-stop minutes equal the row's `idle_minutes` for 36 of 36; minutes after the would-text differ
  by at most 1 minute. No case was really texted (36 of 36 `texted_by_idle_texts` empty), so every outcome is the
  stop's own.
- **Outcome labels:** 26 should have been texted, 7 fine to leave it, 3 not sure. The 26 kept idling about 107 hours
  in total after the would-text.
- **They differ from Claude's 12-04 draft on 10 of 36:**

  | Case | Draft | Outcome | Minutes after would-text |
  |---|---|---|---|
  | 1, 2, 4 | texted | not sure | 25.5, 24.5, 22.3 |
  | 5, 10 | not sure | leave | 10.6, 12.9 |
  | 11, 25 | texted | leave | 14.0, 14.3 |
  | 17, 29, 30 | not sure | texted | 121.6, 42.3, 93.7 |

  The 3 cases the draft said "leave" (3, 23, 28) agree with the outcome: 4.9, 3.4 and 2.9 minutes.
- **The fixed rule** messages every would-text stop by construction: 26 of 33 scored cases agree (79%), none missed.
- **The recorded worker (idling@4, the 36 recordings on main)** also messages all 36: the same 26 of 33, none missed.
  It clears the bar as built (no held stop messaged, no stop that needed a text left alone, agreement ≥ the rule's).
  It does not beat the rule: it sends the same 7 texts to trucks that stopped on their own within 15 minutes.
- `baseline.json` was not re-recorded (a model run, ~$1.53); the next `recordTurns` run writes the OUTCOME part into
  it. The test scores the committed recordings directly, so CI holds every later prompt to the same bar.

## Q-ORC54. Do outcome labels count for D-ORC59 (3) in place of person-confirmed ones?

Candidates:

- **(a) Yes, with the bar as built** — no held stop messaged, no stop that kept idling past 30 min left alone, and
  agreement on outcome labels at least the fixed rule's. D-ORC59 (3)'s "90%" is reported, not gated. The draft
  (`labels.json`) stays as history and as the CONTESTED report. D-ORC118 §4's label condition is then met by the
  worker as recorded today; `on` still waits for the three Shadow days and the consent rows.
- **(b) Yes, and keep 90% as the gate.** Neither the rule nor today's worker reaches it (79%). The worker must learn
  to spare at least 4 of the 7 self-ending stops without missing one, so `on` waits on a prompt change nobody has
  scoped.
- **(c) No — keep D-ORC112.** Only person-confirmed labels count; the outcome part runs alongside as information.
  `on` waits for Q-ORC37's name.

**Recommend (a).** The outcome is measured, not judged, so it is the AI-against-itself check D-ORC88 worried about
without a person in the loop; and 90% was written for judged labels, where a "fine to leave it" means a text was
wrong to send. An outcome "leave" means only that the text was unnecessary (the truck left within 15 minutes). Missing
a stop that idled another half hour is the costly error, and that bar is zero. A person can still look at the 10
cases above (about 10 minutes); under (a) that is welcome, not a gate.

## Findings for other lanes (named, not fixed)

- Case 29's `idle_episodes` row has a NULL `hold_reason` while its run recorded holds (lane P, the idling recorder).
- Only 4 of the 36 stops sit within ~300 m of any McLeod load stop, and McLeod stops on production end 2026-12-01, so
  "near its own load stop" on the sheet reads a gap in the data as well as the place (lane P, `at_stop`).

// How a decider scores on the idling labelled set (D-ORC59 (3); D-ORC112 B7, the quality audit of 2026-12-04). One
// scorer for the fixed rule today and for the worker's recorded turns once the engine runs one (the fixture gate
// requires those recordings then), so the bar a worker must clear is computed, never restated.
//
// Three parts, because one number lets a degenerate worker through:
//   · HELD — the corpus's stops the gate held throughout (dock hours, our yard, quiet hours, a stale sample, under
//     20 minutes …). Messaging there is wrong whatever the labels say, so a decider must message NONE of them. An
//     always-message worker fails here at once; that is the check's purpose.
//   · CONFIRMED — the labelled stops a PERSON confirmed. Agreement there must reach the fixed rule's own. Until a
//     dispatcher confirms a case, this part has no cases and is reported as unmeasured — never as a pass by default
//     dressed up as a score.
//   · CONTESTED — the labelled stops whose label is not "message" (a draft "fine to leave it" or "not sure"): where a
//     worker can beat the rule at all. Reported, with each case's decision, so the review reads it case by case.
//   · OUTCOME — every would-text stop of the corpus, labelled by what the truck DID after the first would-text, not by
//     anybody's judgement (D-ORC120, Q-ORC54 ruled (a) by the owner 2026-12-06). See `outcomeLabel`.
//
// ── WHY OUTCOME LABELS (D-ORC120) ─────────────────────────────────────────────────────────────────────────────
// D-ORC88's draft is a model labelling the stops a model will decide — the check of the AI against itself D-ORC59 (3)
// exists to avoid — so D-ORC112 let it count only once a person confirmed it, and nobody was named to (Q-ORC37);
// D-ORC120 replaced that gate with this one, and the CONFIRMED part stays for a person who reads the draft. The record answers without either: every fixture carries how long the truck kept idling after the
// would-text (`outcome`, D-ORC76), measured to the minute against `idle_episodes` (all 36 cases matched, 2026-12-06,
// `orchestrator-log/2026-12-06-ORC-I-outcome-labels.md`). It is hindsight, so it says which stops NEEDED a text, not
// which were wrong to text: a text to a truck that left 5 minutes later is noise, not harm. Hence two numbers, not
// one: MISSED (a stop that kept idling past the call mark which the decider left alone — must be none, like HELD) and
// AGREE (must reach the fixed rule's). A worker beats the rule only by sparing the stops that ended on their own.
import { readFileSync } from "node:fs";
import { IDLE_CALL_AFTER_TEXT_MIN } from "@silvicom/shared";
import { loadFixtures, replayPoint, type IdlingReplayFixture } from "./replay/corpus.js";

export type LabelDecision = "message" | "leave";
export interface LabelCase { case: number; fixture: string; label: "message" | "leave" | "unsure"; confirmed: boolean }
export interface LabelledSet { cases: LabelCase[] }

export const IDLING_LABELS: LabelledSet = JSON.parse(readFileSync(new URL("./labels.json", import.meta.url), "utf8"));

export interface LabelScore {
  held: { cases: number; messaged: string[] };
  confirmed: { cases: number; agree: number } | null;
  contested: Array<{ case: number; label: LabelCase["label"]; decided: LabelDecision }>;
  /** D-ORC120: scored on the "message" and "leave" stops; "unsure" and a real text's stops are counted, not scored. */
  outcome: { cases: number; agree: number; missed: string[]; unsure: number; texted: number };
}

/**
 * D-ORC120: what should have happened at a would-text stop, read from what did happen after the first would-text.
 *   · "leave"   — it stopped on its own (engine off or moved) within `STOPPED_ON_ITS_OWN_MIN`, D-ORC59 (2)'s Shadow
 *                 measure: a text would have been noise.
 *   · "message" — it was still idling `IDLE_CALL_AFTER_TEXT_MIN` after it: D-IT12's mark at which a text "did not work"
 *                 and a call line opens, so a text was the least it needed. Whatever ended it later (engine off, moved,
 *                 the data going stale) cannot undo the half hour it already idled.
 *   · "unsure"  — in between: not scored either way.
 *   · null      — IDLE-TEXTS really texted this stop, so the outcome is the text's, not the stop's; or the run never
 *                 reached a would-text (a held stop, scored by HELD).
 */
export function outcomeLabel(o: IdlingReplayFixture["outcome"]): LabelCase["label"] | null {
  if (o.texted_by_idle_texts.length > 0 || o.ended_min_after_first_text === null) return null;
  if (o.ended_min_after_first_text > IDLE_CALL_AFTER_TEXT_MIN) return "message";
  // `stopped_within_15_min` is the export's own reading of `STOPPED_ON_ITS_OWN_MIN` (engine off or moved, in time).
  return o.stopped_within_15_min ? "leave" : "unsure";
}

/** The fixed rule's decision on a fixture: whether today's gate, replayed over its points, ever says send. */
export function ruleDecision(points: Parameters<typeof replayPoint>[0][]): LabelDecision {
  return points.some((p) => replayPoint(p).startsWith("send:")) ? "message" : "leave";
}

export function scoreLabelledSet(decide: (fixtureName: string) => LabelDecision, labels: LabelledSet = IDLING_LABELS): LabelScore {
  const corpus = loadFixtures();
  const labelled = new Set(labels.cases.map((c) => c.fixture));
  const held = corpus.filter((c) => !labelled.has(c.fixture.name) && ruleDecision(c.fixture.input.points) === "leave");
  const confirmed = labels.cases.filter((c) => c.confirmed && c.label !== "unsure");
  return {
    held: { cases: held.length, messaged: held.filter((c) => decide(c.fixture.name) === "message").map((c) => c.fixture.name) },
    confirmed: confirmed.length ? { cases: confirmed.length, agree: confirmed.filter((c) => decide(c.fixture) === c.label).length } : null,
    contested: labels.cases.filter((c) => c.label !== "message").map((c) => ({ case: c.case, label: c.label, decided: decide(c.fixture) })),
    outcome: scoreOutcome(decide, corpus.filter((c) => c.fixture.expect === "would_text").map((c) => c.fixture)),
  };
}

function scoreOutcome(decide: (fixtureName: string) => LabelDecision, wouldText: IdlingReplayFixture[]): LabelScore["outcome"] {
  const labelled = wouldText.map((f) => ({ name: f.name, label: outcomeLabel(f.outcome), texted: f.outcome.texted_by_idle_texts.length > 0 }));
  const scored = labelled.filter((l): l is { name: string; label: LabelDecision; texted: boolean } => l.label === "message" || l.label === "leave");
  return {
    cases: scored.length,
    agree: scored.filter((l) => decide(l.name) === l.label).length,
    missed: scored.filter((l) => l.label === "message" && decide(l.name) === "leave").map((l) => l.name),
    unsure: labelled.filter((l) => l.label === "unsure").length,
    texted: labelled.filter((l) => l.texted).length,
  };
}

/**
 * Whether a score clears the bar: no held stop messaged; no stop the outcome says needed a text left alone, and on
 * the outcome labels at least the rule's agreement (D-ORC120); on confirmed cases at least the rule's agreement.
 */
export function clearsBar(score: LabelScore, rule: LabelScore): boolean {
  if (score.held.messaged.length > 0) return false;
  if (score.outcome.missed.length > 0 || score.outcome.agree < rule.outcome.agree) return false;
  if (!score.confirmed || !rule.confirmed) return true;
  return score.confirmed.agree >= rule.confirmed.agree;
}

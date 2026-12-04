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
import { readFileSync } from "node:fs";
import { loadFixtures, replayPoint } from "./replay/corpus.js";

export type LabelDecision = "message" | "leave";
export interface LabelCase { case: number; fixture: string; label: "message" | "leave" | "unsure"; confirmed: boolean }
export interface LabelledSet { cases: LabelCase[] }

export const IDLING_LABELS: LabelledSet = JSON.parse(readFileSync(new URL("./labels.json", import.meta.url), "utf8"));

export interface LabelScore {
  held: { cases: number; messaged: string[] };
  confirmed: { cases: number; agree: number } | null;
  contested: Array<{ case: number; label: LabelCase["label"]; decided: LabelDecision }>;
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
  };
}

/** Whether a score clears the bar: no held stop messaged, and on confirmed cases at least the rule's agreement. */
export function clearsBar(score: LabelScore, rule: LabelScore): boolean {
  if (score.held.messaged.length > 0) return false;
  if (!score.confirmed || !rule.confirmed) return true;
  return score.confirmed.agree >= rule.confirmed.agree;
}

import { describe, expect, it } from "vitest";
import { clearsBar, IDLING_LABELS, ruleDecision, scoreLabelledSet, type LabelDecision } from "./labelScore.js";
import { loadFixtures } from "./replay/corpus.js";

// ORC-I1, D-ORC59 (3), D-ORC112 B7: the labelled set — the 36 would-text stops of the ORC-I0 corpus, drafted by
// Claude for the coordinator (D-ORC88). No person has confirmed any, so none counts yet. These tests RUN the fixed
// rule over the corpus and score it, and run an always-message worker to prove the bar refuses it. The idling
// worker is scored by the same `scoreLabelledSet` over its recorded turns, which the fixture gate requires the
// moment the engine can run a turn.

const corpus = loadFixtures();
const byName = new Map(corpus.map((c) => [c.fixture.name, c.fixture]));
const rule = (name: string): LabelDecision => ruleDecision(byName.get(name)!.input.points);
const ruleScore = scoreLabelledSet(rule);

describe("the idling labelled set (D-ORC59 (3))", () => {
  it("labels every stop the fixed rule texts, once, and nothing it holds", () => {
    const texted = corpus.filter((c) => rule(c.fixture.name) === "message").map((c) => c.fixture.name).sort();
    expect(IDLING_LABELS.cases.map((c) => c.fixture).sort()).toEqual(texted);
    expect(new Set(IDLING_LABELS.cases.map((c) => c.case)).size).toBe(IDLING_LABELS.cases.length);
  });

  it("is a draft nobody has confirmed: all 36 unconfirmed, so the confirmed part is unmeasured, not passed", () => {
    expect(IDLING_LABELS.cases).toHaveLength(36);
    expect(IDLING_LABELS.cases.filter((c) => c.confirmed)).toEqual([]);
    expect(ruleScore.confirmed).toBeNull();
  });

  it("scores the fixed rule: it messages no held stop, and messages every contested one", () => {
    expect(ruleScore.held.cases).toBe(corpus.length - IDLING_LABELS.cases.length);
    expect(ruleScore.held.messaged).toEqual([]);
    expect(ruleScore.contested.map((c) => c.case)).toEqual([3, 5, 10, 17, 23, 28, 29, 30]);
    expect(ruleScore.contested.every((c) => c.decided === "message")).toBe(true);
    expect(clearsBar(ruleScore, ruleScore)).toBe(true);
  });

  it("refuses an always-message worker: it messages every held stop", () => {
    const always = scoreLabelledSet(() => "message");
    expect(always.held.messaged).toHaveLength(ruleScore.held.cases);
    expect(clearsBar(always, ruleScore)).toBe(false);
  });

  it("refuses a worker that disagrees with a confirmed label the rule gets right, once a person confirms one", () => {
    // Case 1 is drafted "message", which the rule does; confirm it alone and flip the decider there.
    const one = { cases: IDLING_LABELS.cases.map((c) => ({ ...c, confirmed: c.case === 1 })) };
    const first = one.cases.find((c) => c.case === 1)!;
    expect(first.label).toBe("message");
    const ruleOne = scoreLabelledSet(rule, one);
    expect(ruleOne.confirmed).toEqual({ cases: 1, agree: 1 });
    const contrary = scoreLabelledSet((n) => (n === first.fixture ? "leave" : rule(n)), one);
    expect(contrary.confirmed).toEqual({ cases: 1, agree: 0 });
    expect(clearsBar(contrary, ruleOne)).toBe(false);
  });
});

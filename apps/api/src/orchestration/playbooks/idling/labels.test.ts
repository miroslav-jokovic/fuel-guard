import { readdirSync, readFileSync } from "node:fs";
import { IDLE_CALL_AFTER_TEXT_MIN } from "@silvicom/shared";
import { describe, expect, it } from "vitest";
import { clearsBar, IDLING_LABELS, outcomeLabel, ruleDecision, scoreLabelledSet, type LabelDecision } from "./labelScore.js";
import { loadFixtures, STOPPED_ON_ITS_OWN_MIN, type IdlingReplayFixture } from "./replay/corpus.js";

// ORC-I1, D-ORC59 (3), D-ORC112 B7: the labelled set — the 36 would-text stops of the ORC-I0 corpus, drafted by
// Claude for the coordinator (D-ORC88). No person has confirmed any, so none counts; since D-ORC120 the gate is the
// outcome labels below, and the draft is history and the CONTESTED report. These tests RUN the fixed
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

// D-ORC120 (Q-ORC54 → (a), owner 2026-12-06): labels read from what the truck did after the first would-text, not from anybody's
// judgement. The counts are the corpus of 2026-12-04 (the 36 would-text stops); a re-export changes them on purpose.
describe("the idling outcome labels (D-ORC120)", () => {
  const outcome = (o: Partial<IdlingReplayFixture["outcome"]>): IdlingReplayFixture["outcome"] => ({
    run_state: "resolved", run_outcome: "fixed", run_reason: null, episode_end_reason: "engine_off",
    ended_min_after_first_text: 10, stopped_within_15_min: true, idle_minutes: 40, texted_by_idle_texts: [], ...o,
  });

  it("labels a stop by what it did after the would-text: on its own in time, past the call mark, or in between", () => {
    expect(outcomeLabel(outcome({ ended_min_after_first_text: STOPPED_ON_ITS_OWN_MIN, stopped_within_15_min: true }))).toBe("leave");
    expect(outcomeLabel(outcome({ ended_min_after_first_text: IDLE_CALL_AFTER_TEXT_MIN, stopped_within_15_min: false }))).toBe("unsure");
    expect(outcomeLabel(outcome({ ended_min_after_first_text: IDLE_CALL_AFTER_TEXT_MIN + 0.1, stopped_within_15_min: false }))).toBe("message");
    // Ended in time but not by stopping (the engine came on): not proof it stopped on its own.
    expect(outcomeLabel(outcome({ ended_min_after_first_text: 5, stopped_within_15_min: false, episode_end_reason: "engine_on" }))).toBe("unsure");
    // However it ended, half an hour of idling after the would-text stays half an hour.
    expect(outcomeLabel(outcome({ ended_min_after_first_text: 120, stopped_within_15_min: false, episode_end_reason: "stale" }))).toBe("message");
  });

  it("labels no stop a real text shaped, and no stop that never reached a would-text", () => {
    expect(outcomeLabel(outcome({ texted_by_idle_texts: ["first"], ended_min_after_first_text: 90, stopped_within_15_min: false }))).toBeNull();
    expect(outcomeLabel(outcome({ ended_min_after_first_text: null, stopped_within_15_min: null }))).toBeNull();
  });

  it("labels every would-text stop of the corpus: 26 needed a text, 7 stopped on their own, 3 in between", () => {
    const labels = corpus.filter((c) => c.fixture.expect === "would_text").map((c) => outcomeLabel(c.fixture.outcome));
    expect(labels.filter((l) => l === "message")).toHaveLength(26);
    expect(labels.filter((l) => l === "leave")).toHaveLength(7);
    expect(labels.filter((l) => l === "unsure")).toHaveLength(3);
    expect(ruleScore.outcome).toEqual({ cases: 33, agree: 26, missed: [], unsure: 3, texted: 0 });
  });

  it("refuses a worker that leaves a stop that kept idling past the call mark, even one that messages no held stop", () => {
    const never = scoreLabelledSet(() => "leave");
    expect(never.held.messaged).toEqual([]);
    expect(never.outcome.missed).toHaveLength(26);
    expect(clearsBar(never, ruleScore)).toBe(false);
  });

  it("passes a worker that spares exactly the stops that ended on their own: it beats the rule", () => {
    const byOutcome = (n: string): LabelDecision => (outcomeLabel(byName.get(n)!.outcome) === "leave" ? "leave" : rule(n));
    const spared = scoreLabelledSet(byOutcome);
    expect(spared.outcome.agree).toBe(33);
    expect(clearsBar(spared, ruleScore)).toBe(true);
  });

  it("scores the recorded worker on the same bar: no stop that needed a text left alone", () => {
    const dir = new URL("./recordings/", import.meta.url);
    const decided = new Map(readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => {
      const r = JSON.parse(readFileSync(new URL(f, dir), "utf8")) as { fixture: string; decided: LabelDecision };
      return [r.fixture, r.decided] as const;
    }));
    const worker = scoreLabelledSet((n) => decided.get(n) ?? "leave");
    expect(worker.outcome.missed).toEqual([]);
    expect(clearsBar(worker, ruleScore)).toBe(true);
  });
});

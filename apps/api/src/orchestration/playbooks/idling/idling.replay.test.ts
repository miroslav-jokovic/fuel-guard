import { describe, expect, it } from "vitest";
import { agrees, loadFixtures, replayPoint } from "./replay/corpus.js";

// ORC-I0 (OPERATIONS-ORCHESTRATOR-PLAN D-ORC76): the idling replay corpus — every ended idling run production
// recorded since P1, anonymised (replay/corpus.ts). Today's gate, run over every recorded decision point, must reach
// the decision the engine recorded. A point that stops agreeing is a policy or gate change made since the recording,
// and the PR that made it says so (re-export, or name the change) — the corpus is never edited to pass.
// I1 replays the WORKER over the same points: it must never be woken on a point the gate held (D-ORC68).

const corpus = loadFixtures();

describe("idling replay corpus (ORC-I0)", () => {
  it("holds the recorded runs, and both kinds of stop", () => {
    expect(corpus.length).toBeGreaterThan(0);
    expect(corpus.some((c) => c.fixture.expect === "would_text")).toBe(true);
    expect(corpus.some((c) => c.fixture.expect === "held")).toBe(true);
  });

  it.each(corpus.map((c) => [c.file, c.fixture] as const))("%s: the gate reaches every recorded decision", (_file, fx) => {
    const disagree = fx.input.points.flatMap((p) => {
      const replayed = replayPoint(p);
      return agrees(p.recorded, replayed) === false ? [`${p.at} recorded ${p.recorded}, replayed ${replayed}`] : [];
    });
    expect(disagree).toEqual([]);
  });

  // Against the REPLAY, not the recording: "would_text because a send was recorded" restated the export, and would
  // pass on a gate that no longer sends anywhere (the quality audit's circular expectation, D-ORC112).
  it.each(corpus.map((c) => [c.file, c.fixture] as const))("%s: today's gate says send somewhere exactly when the run is would_text", (_file, fx) => {
    expect(fx.expect === "would_text").toBe(fx.input.points.some((p) => replayPoint(p).startsWith("send:")));
  });
});

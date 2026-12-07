import { describe, expect, it } from "vitest";
import { airLossBands, loadFixtures, replayFixture, scoreFixture } from "./replay/corpus.js";

// ORC-T1 v2 T1-7: the tire replay corpus — trucks around the shop's own tire jobs and trucks the shop never touched,
// anonymised (replay/corpus.ts), replayed through today's collector fold. The shop's work order is the label (D-ORC112:
// a person looked at the tire). A fixture that stops scoring the way it does is a fold or threshold change: the PR
// that makes it says so and re-quotes the table in the plan log — the corpus is never edited to pass.

const corpus = loadFixtures().map(({ file, fixture }) => ({ file, fixture, replay: replayFixture(fixture) }));

describe("tire replay corpus (ORC-T1 v2, T1-7)", () => {
  it("holds trucks around a flat, around other tire work, and trucks with no tire job", () => {
    for (const kind of ["flat", "shop", "clean"] as const) expect(corpus.filter((c) => c.fixture.expect === kind).length).toBeGreaterThan(0);
  });

  it.each(corpus.filter((c) => c.fixture.expect === "flat").map((c) => [c.file, c] as const))("%s: every flat the shop wrote was a flat episode around its job", (_f, c) => {
    expect(scoreFixture(c.fixture, c.replay).flatJobs.filter((j) => !j.seen)).toEqual([]);
  });

  it.each(corpus.map((c) => [c.file, c] as const))("%s: no flat episode the shop's record does not explain", (_f, c) => {
    expect(scoreFixture(c.fixture, c.replay).unexplainedFlats).toBe(0);
  });

  // T1-Q1's evidence (plan §6): air loss against the truck, by its peak, on trucks whose shop job followed within a
  // week, on job trucks otherwise, and on trucks with no tire job at all. Pinned so a change to it is named.
  it("air loss by band is the table the plan quotes", () => {
    expect(airLossBands(corpus.map((c) => ({ fx: c.fixture, r: c.replay })))).toEqual([
      { band: 0.1, beforeJob: 10, otherwise: 6, clean: 6 },
      { band: 0.15, beforeJob: 4, otherwise: 1, clean: 5 },
      { band: 0.2, beforeJob: 4, otherwise: 0, clean: 0 },
      { band: 0.3, beforeJob: 4, otherwise: 0, clean: 0 },
    ]);
  });
});

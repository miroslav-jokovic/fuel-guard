import { describe, expect, it } from "vitest";
import { airLossBands, corpusVerdicts, loadFixtures, replayFixture, scoreFixture, shopKindTable } from "./replay/corpus.js";

// ORC-T1 v2 T1-7: the tire replay corpus — trucks around the shop's own tire jobs and trucks the shop never touched,
// anonymised (replay/corpus.ts), replayed through today's collector fold. The shop's work order is the label (D-ORC112:
// a person looked at the tire). A fixture that stops scoring the way it does is a fold or threshold change: the PR
// that makes it says so and re-quotes the table in the plan log — the corpus is never edited to pass.

/** T1-8's verdicts over the corpus of 2026-12-06 (plan §7): 7 texts, every one explained by the shop's record. */
const PINNED = { texts: 7, textsUnexplained: 0, textsOnUntouchedTrucks: 0, flatsTexted: 4, heldTireJob: 4, shopOnly: 16 };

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

  // HQ3–HQ5 of the shop hand-off (orchestrator-log 2026-12-08-ORC-T1-shop-kinds-score.md): the kinds that never text,
  // scored like air loss above. Slow leak sits at the ≥ 15 % air-loss noise level (5 of 11 on untouched trucks), so it
  // is not handed to the shop; pinned so a fold change that moves it is named.
  it("the shop-only kinds against the shop's tire jobs are the table the hand-off log quotes", () => {
    expect(shopKindTable(corpus.map((c) => ({ fx: c.fixture, r: c.replay })))).toEqual([
      { kind: "slow_leak", beforeJob: 4, otherwise: 2, clean: 5, afterJob: 3, trucks: 8 },
      { kind: "dead_sensor", beforeJob: 5, otherwise: 5, clean: 0, afterJob: 5, trucks: 7 },
      { kind: "hot_wheel", beforeJob: 10, otherwise: 9, clean: 4, afterJob: 16, trucks: 6 },
    ]);
  });

  // T1-8: today's gate (tires v2) over every flat and air-loss episode the corpus opens, judged as each one opens. Every
  // text is on a truck whose shop record explains it; the two the tire-job hold removes are 842's old sensor and 800's
  // tire being mounted, both on the day of their job. Pinned so a gate change says what it moves.
  it("today's gate texts only what the shop's record explains, and holds the tires the shop was working on", () => {
    const verdicts = corpus.flatMap((c) => corpusVerdicts(c.fixture, c.replay).map((v) => ({ ...v, expect: c.fixture.expect })));
    const count = (pred: (v: (typeof verdicts)[number]) => boolean) => verdicts.filter(pred).length;
    expect({
      texts: count((v) => v.verdict === "text"),
      textsUnexplained: count((v) => v.verdict === "text" && !v.explained),
      textsOnUntouchedTrucks: count((v) => v.verdict === "text" && v.expect === "clean"),
      flatsTexted: count((v) => v.kind === "flat" && v.verdict === "text"),
      heldTireJob: count((v) => v.verdict === "tire_job"),
      shopOnly: count((v) => v.verdict === "shop_only"),
    }).toEqual(PINNED);
  });
});


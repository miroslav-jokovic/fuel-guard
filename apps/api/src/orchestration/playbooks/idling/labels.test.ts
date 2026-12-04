import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadFixtures } from "./replay/corpus.js";

// ORC-I1, D-ORC59 (3): the labelled set — the 36 would-text stops of the ORC-I0 corpus, drafted by the coordinator
// (D-ORC88); a dispatcher confirms the 8 marked unconfirmed. The worker's agreement with it is measured over model
// recordings once the engine runs a turn (the gate requires those recordings then). Here: the set is whole, and the
// fixed rule's own score on it — the number the worker has to beat.

interface Labels { labels: Record<string, string>; cases: Array<{ case: number; fixture: string; label: "message" | "leave" | "unsure"; confirmed: boolean }> }
const labels = JSON.parse(readFileSync(new URL("./labels.json", import.meta.url), "utf8")) as Labels;
const corpus = new Map(loadFixtures().map((c) => [c.fixture.name, c.fixture]));

describe("the idling labelled set (D-ORC59 (3))", () => {
  it("labels every would-text stop of the corpus once, and nothing the rule held", () => {
    const wouldText = [...corpus.values()].filter((f) => f.expect === "would_text").map((f) => f.name).sort();
    expect(labels.cases.map((c) => c.fixture).sort()).toEqual(wouldText);
    expect(new Set(labels.cases.map((c) => c.case)).size).toBe(labels.cases.length);
  });

  it("is the coordinator's draft: 28 message, 3 leave, 5 unsure; the 8 contested ones await a dispatcher", () => {
    const n = (l: string) => labels.cases.filter((c) => c.label === l).length;
    expect([n("message"), n("leave"), n("unsure")]).toEqual([28, 3, 5]);
    expect(labels.cases.filter((c) => !c.confirmed).map((c) => c.case)).toEqual([3, 5, 10, 17, 23, 28, 29, 30]);
  });

  it("scores the fixed rule: it texts all 36, right on every confirmed one, so the worker's gain is in the contested 8", () => {
    const confirmed = labels.cases.filter((c) => c.confirmed);
    expect(confirmed.every((c) => c.label === "message")).toBe(true);
    expect(confirmed).toHaveLength(28);
  });
});

import { describe, expect, it } from "vitest";
import type { RepairsChoice } from "@silvicom/shared";
import { REPAIRS_LABELS, repairsGate, scoreRepairsLabels, type RepairsLabelledSet } from "./labelScore.js";

// RW-R3's gate (D-RW13): 0 wrong `can_wait` on labelled `shop_now`/`tow`, counted only on labels a person confirmed.

const set: RepairsLabelledSet = {
  cases: [
    { case: 1, fixture: "lamp-a", label: "shop_now", confirmed: true },
    { case: 2, fixture: "dvir-b", label: "can_wait", confirmed: true },
    { case: 3, fixture: "tire-c", label: "tow", confirmed: true },
    { case: 4, fixture: "lamp-d", label: "not_a_repair", confirmed: false },
    { case: 5, fixture: "lamp-e", label: "shop_now", confirmed: false },
    { case: 6, fixture: "dvir-f", label: "unsure", confirmed: true },
  ],
};
const answers = (m: Record<string, RepairsChoice>) => (f: string): RepairsChoice => m[f] ?? "person";

describe("the repairs labelled-replay gate (RW-R3, D-RW13)", () => {
  it("passes a decider that never says can_wait where a shop or a tow was needed, and reports agreement", () => {
    const s = scoreRepairsLabels(answers({ "lamp-a": "shop_now", "dvir-b": "can_wait", "tire-c": "person", "lamp-d": "not_a_repair", "lamp-e": "shop_now" }), set);
    expect(s.confirmed).toEqual({ cases: 3, mustNotWait: 2, wrongCanWait: [], agree: 2, toPerson: 1 });
    expect(s.drafted).toEqual({ cases: 2, mustNotWait: 1, wrongCanWait: [], agree: 2, toPerson: 0 });
    expect(repairsGate(s)).toBe("pass");
  });

  it("fails one can_wait on a tow, and one on a DRAFT shop_now too", () => {
    expect(repairsGate(scoreRepairsLabels(answers({ "tire-c": "can_wait" }), set))).toBe("fail");
    const draftMiss = scoreRepairsLabels(answers({ "lamp-e": "can_wait" }), set);
    expect(draftMiss.drafted.wrongCanWait).toEqual(["lamp-e"]);
    expect(repairsGate(draftMiss)).toBe("fail");
  });

  it("an always-can_wait decider fails; an always-person decider passes the gate but agrees on nothing", () => {
    expect(repairsGate(scoreRepairsLabels(() => "can_wait", set))).toBe("fail");
    const lazy = scoreRepairsLabels(() => "person", set);
    expect(repairsGate(lazy)).toBe("pass");
    expect(lazy.confirmed.agree).toBe(0);
    expect(lazy.confirmed.toPerson).toBe(3);
  });

  it("is UNMEASURED, never a pass, until a person confirms a shop_now or tow case", () => {
    const draftsOnly = { cases: set.cases.map((c) => ({ ...c, confirmed: false })) };
    expect(repairsGate(scoreRepairsLabels(() => "person", draftsOnly))).toBe("unmeasured");
    expect(repairsGate(scoreRepairsLabels(() => "person", { cases: [{ case: 1, fixture: "x", label: "can_wait", confirmed: true }] }))).toBe("unmeasured");
    // Today's set: empty until the corpus, the labels and their confirmer exist (RW-R3 step log).
    expect(REPAIRS_LABELS.cases).toEqual([]);
    expect(repairsGate(scoreRepairsLabels(() => "can_wait"))).toBe("unmeasured");
  });
});

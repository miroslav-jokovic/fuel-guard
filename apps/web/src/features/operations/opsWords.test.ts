import { describe, expect, it } from "vitest";
import { OPS_PROMOTION_RULES, wilsonLowerBound } from "@silvicom/shared";
import { decisionSent, decisionWords, factLines, keyWords, rateWords, refusalWords } from "./opsWords";

describe("the settings and review screens' words (ORC-R2b)", () => {
  it("states each threshold from the rule itself, so the sentence moves when the rule does", () => {
    expect(refusalWords("too_few_reviewed")).toContain(String(OPS_PROMOTION_RULES.watchToConfirm.minReviewed));
    expect(refusalWords("span_too_short")).toContain(`${OPS_PROMOTION_RULES.watchToConfirm.minSpanDays} calendar days`);
    expect(refusalWords("evidence_not_recorded")).toBe("No reviews are recorded yet.");
  });

  it("shows a refusal it has no words for as its key, never as nothing", () => {
    expect(refusalWords("a_new_refusal")).toBe("a_new_refusal");
  });

  it("rounds the lower bound DOWN, so 95 of 100 reads at least 88%, which is true, not 89%", () => {
    expect(rateWords(95, 100, wilsonLowerBound(95, 100))).toBe("95% (95 of 100), at least 88%");
    expect(rateWords(0, 0, null)).toBe("—");
  });

  it("reads any playbook's facts in its keys' own words, nested as parent · child, lists counted", () => {
    expect(factLines({ unitNumber: "1204", open: true, gate: { hos: null, idleTextsToday: ["a", "b"], stops: [{ x: 1 }, { x: 2 }] } })).toEqual([
      { label: "Unit number", value: "1204" },
      { label: "Open", value: "Yes" },
      { label: "Gate · Hos", value: "—" },
      { label: "Gate · Idle texts today", value: "a, b" },
      { label: "Gate · Stops", value: "2 records" },
    ]);
    expect(keyWords("stale_position")).toBe("Stale position");
  });

  it("says what a decision did, and only a send can carry a harm", () => {
    expect(decisionWords({ decision: "hold", outcome: "held", holdReason: "at_yard" })).toBe("Held: At yard");
    expect(decisionWords({ decision: "act", outcome: "would_act", holdReason: null })).toContain("in Watch nothing is sent");
    expect(decisionSent({ outcome: "would_act" })).toBe(false);
    expect(decisionSent({ outcome: "acted" })).toBe(true);
  });
});

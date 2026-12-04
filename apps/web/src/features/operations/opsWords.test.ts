import { describe, expect, it } from "vitest";
import { decisionSent, decisionWords, factLines, keyWords, OPS_MODE_WORDS } from "./opsWords";

describe("the settings and review screens' words (ORC-R2b)", () => {
  it("names the switch's positions as the office says them: Off, Shadow, On (D-ORC50)", () => {
    expect([OPS_MODE_WORDS.off.label, OPS_MODE_WORDS.watch.label, OPS_MODE_WORDS.act.label]).toEqual(["Off", "Shadow", "On"]);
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
    expect(decisionWords({ decision: "act", outcome: "would_act", holdReason: null })).toContain("in Shadow nothing is sent");
    expect(decisionSent({ outcome: "would_act" })).toBe(false);
    expect(decisionSent({ outcome: "acted" })).toBe(true);
  });
});

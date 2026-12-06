import { describe, expect, it } from "vitest";
import { OPS_STEP_KINDS } from "./actionState.js";
import { OPS_DECIDE_OUTCOMES, OPS_HARNESS_CHECKS, OPS_HARNESS_WORDS, OPS_TURN_STEP_KINDS, opsDecideSchema, opsDecideWireSchema, opsWorkerRiskClass } from "./worker.js";

/** ORC-W1's published contract (D-ORC51, D-ORC63, D-ORC65, D-ORC69). */
describe("the AI worker contract", () => {
  it("names the four turn kinds 0714 added, and the step vocabulary carries them", () => {
    for (const k of OPS_TURN_STEP_KINDS) expect(OPS_STEP_KINDS).toContain(k);
  });

  it("has words for every harness check and no others, each a valid hold reason", () => {
    expect(Object.keys(OPS_HARNESS_WORDS).sort()).toEqual([...OPS_HARNESS_CHECKS].sort());
    // 0691: hold_reason ~ '^[a-z_]{2,40}$'
    for (const c of OPS_HARNESS_CHECKS) expect(c).toMatch(/^[a-z_]{2,40}$/);
  });

  it("starts the harness with the card and the subject, and ends with the person (D-ORC51 order)", () => {
    expect(OPS_HARNESS_CHECKS.slice(0, 3)).toEqual(["tool_not_on_card", "wrong_subject", "switched_off"]);
    expect(OPS_HARNESS_CHECKS.at(-1)).toBe("needs_approval");
    expect(OPS_HARNESS_CHECKS.indexOf("driving")).toBeLessThan(OPS_HARNESS_CHECKS.indexOf("no_consent"));
  });

  it("maps approval to risk class: none runs inside the harness, anything else waits for a person (D-ORC65)", () => {
    expect(opsWorkerRiskClass("none")).toBe("auto");
    expect(opsWorkerRiskClass("user_confirm")).toBe("approve");
    expect(opsWorkerRiskClass("second_approver")).toBe("approve");
  });

  it("refuses a resolved or legit decide that cites no facts (D-ORC69)", () => {
    expect(opsDecideSchema.safeParse({ outcome: "resolved", factIds: [], summary: "engine off" }).success).toBe(false);
    expect(opsDecideSchema.safeParse({ outcome: "resolved", factIds: ["f1"], summary: "engine off" }).success).toBe(true);
    expect(opsDecideSchema.safeParse({ outcome: "legit", reason: "sleeper_cold", factIds: [], summary: "x" }).success).toBe(false);
    expect(opsDecideSchema.safeParse({ outcome: "waiting", minutes: 0, summary: "x" }).success).toBe(false);
  });

  it("shows the model the same four decide branches as the contract validates, without strict's refused bounds", () => {
    expect(opsDecideWireSchema.shape.outcome.options).toEqual([...OPS_DECIDE_OUTCOMES]);
    expect(opsDecideSchema.options.map((o) => o.shape.outcome.value).sort()).toEqual([...OPS_DECIDE_OUTCOMES].sort());
    // Every branch's fields are on the wire object, so whatever branch the model picks it can fill.
    const wire = Object.keys(opsDecideWireSchema.shape);
    for (const o of opsDecideSchema.options) for (const k of Object.keys(o.shape)) expect(wire).toContain(k);
  });

  it("a wire answer, nulls and all, is held to the contract's branch", () => {
    expect(opsDecideSchema.safeParse({ outcome: "waiting", summary: "recheck", minutes: 15, reason: null, factIds: null })).toMatchObject({ success: true, data: { outcome: "waiting", minutes: 15 } });
    expect(opsDecideSchema.safeParse({ outcome: "resolved", summary: "gone", minutes: null, reason: null, factIds: null }).success).toBe(false);
  });
});

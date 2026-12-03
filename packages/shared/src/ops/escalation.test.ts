import { describe, expect, it } from "vitest";
import { effectiveEscalation, escalationMinutesProblem } from "./escalation.js";
import type { OpsEscalationRung } from "./playbookContract.js";

const ladder: OpsEscalationRung[] = [
  { afterMin: 30, toRole: "fleet_manager" },
  { afterMin: 120, toRole: "admin" },
];

describe("effectiveEscalation (ORC-K4a, D-ORC22, Q-ORC8)", () => {
  it("no owner minutes: the playbook's declared ladder", () => {
    expect(effectiveEscalation(ladder, null)).toEqual({ rungs: ladder, source: "declared", ignored: null });
  });

  it("the owner's minutes replace the declared minutes rung by rung; the roles stay the playbook's", () => {
    expect(effectiveEscalation(ladder, [15, 45])).toEqual({
      rungs: [{ afterMin: 15, toRole: "fleet_manager" }, { afterMin: 45, toRole: "admin" }],
      source: "owner",
      ignored: null,
    });
  });

  it.each([
    ["a rung more than the ladder has", [15, 45, 90], "rung_count"],
    ["a rung fewer", [15], "rung_count"],
    ["a zero", [0, 45], "not_whole_minutes"],
    ["a fraction", [15.5, 45], "not_whole_minutes"],
    ["minutes that do not rise", [45, 45], "not_rising"],
  ] as const)("minutes with %s fall back to the declared ladder and say why", (_why, minutes, problem) => {
    expect(escalationMinutesProblem(ladder, minutes)).toBe(problem);
    expect(effectiveEscalation(ladder, minutes)).toEqual({ rungs: ladder, source: "declared", ignored: problem });
  });

  it("never hands back the declaration itself, so a caller cannot edit a playbook's ladder through it", () => {
    const out = effectiveEscalation(ladder, null);
    out.rungs[0]!.afterMin = 1;
    expect(ladder[0]!.afterMin).toBe(30);
  });
});

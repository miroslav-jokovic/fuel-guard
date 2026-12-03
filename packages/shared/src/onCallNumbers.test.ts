import { describe, expect, it } from "vitest";
import { alertMemberCanReceive, type AlertMember } from "./alertRouting.js";
import { FOLLOW_UP_ON_CALL_ROLES } from "./followUpEscalation.js";
import { followUpOnCallDoor } from "./followUpDesks.js";
import { onCallCodeNumber, onCallMembers, onCallTextGaps, type OnCallContact } from "./onCallNumbers.js";

const m = (userId: string, role: AlertMember["role"], over: Partial<AlertMember> = {}): AlertMember => ({ userId, role, ...over });
const names = new Map([["ada", "Ada Admin"], ["sam", "Sam Safety"], ["sue", "Sue Safety"], ["dan", "Dan Dispatch"], ["tom", "Tom Safety"]]);

describe("onCallTextGaps — Q-ORC21", () => {
  const members = [m("ada", "admin"), m("sam", "safety_manager"), m("sue", "safety_manager"), m("dan", "dispatcher"), m("tom", "safety_manager")];

  it("is the members through the urgent alert's on-call door — the roles of Q-ORC12, on the carrier's own answers", () => {
    expect(onCallMembers(members).map((x) => x.userId)).toEqual(["ada", "sam", "sue", "tom"]);
    for (const x of members) expect(onCallMembers([x]).length === 1).toBe(FOLLOW_UP_ON_CALL_ROLES.includes(x.role) && alertMemberCanReceive(x, followUpOnCallDoor()));
    // A safety manager the carrier took the safety section from is not on call.
    expect(onCallMembers([m("sam", "safety_manager", { sections: { safety: "none" } })])).toEqual([]);
  });

  it("names everyone on call without a confirmed, unstopped number, and why, with where a code would go", () => {
    const contacts = new Map<string, OnCallContact>([
      ["ada", { phone: "+17085550100", verified: true, stopped: false }],
      ["sam", { phone: "+17085550111", verified: false, stopped: false }],
      ["sue", { phone: "+17085550122", verified: true, stopped: true }],
    ]);
    const roster = new Map([["tom", "(708) 555-0133"]]);
    expect(onCallTextGaps(members, contacts, roster, names)).toEqual([
      { userId: "sam", name: "Sam Safety", role: "safety_manager", reason: "not_confirmed", codeTo: "0111" },
      { userId: "sue", name: "Sue Safety", role: "safety_manager", reason: "stopped", codeTo: null },
      { userId: "tom", name: "Tom Safety", role: "safety_manager", reason: "no_number", codeTo: "0133" },
    ]);
  });

  it("never offers a code to a STOP, and has none to offer without a number on file", () => {
    expect(onCallCodeNumber({ phone: "+17085550100", verified: true, stopped: true }, "7085550199")).toBeNull();
    expect(onCallCodeNumber(undefined, undefined)).toBeNull();
    expect(onCallCodeNumber(undefined, "not a phone")).toBeNull();
    expect(onCallCodeNumber(undefined, "708-555-0199")).toBe("+17085550199");
  });
});

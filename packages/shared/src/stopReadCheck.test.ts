import { describe, expect, it } from "vitest";
import { stopReadState } from "./stopReadCheck.js";

describe("stopReadState — what the driver is told about a paper they sent (W7c)", () => {
  it("is still reading until the read is done", () => {
    expect(stopReadState(null, null)).toEqual({ state: "reading" });
    expect(stopReadState("running", null)).toEqual({ state: "reading" });
  });

  it("asks for pages by number, or for a signed POD, and says read when accepted", () => {
    expect(stopReadState("done", { kind: "retake", pages: [2, 3], reason: "pages_missing" })).toEqual({ state: "retake", pages: [2, 3], reason: "pages_missing" });
    expect(stopReadState("done", { kind: "retake", pages: [], reason: "no_receiver_signature" }).reason).toBe("no_receiver_signature");
    expect(stopReadState("done", { kind: "accepted" })).toEqual({ state: "accepted" });
  });

  it("hands the office's questions to the office — never a reason the driver cannot fix", () => {
    expect(stopReadState("done", { kind: "needs_person", reasons: ["readers_disagree"] })).toEqual({ state: "office_checking" });
    expect(stopReadState("failed", null)).toEqual({ state: "office_checking" });
  });
});

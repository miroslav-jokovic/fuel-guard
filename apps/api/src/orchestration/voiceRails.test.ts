import { describe, expect, it } from "vitest";
import { opsExecutionOfCall } from "./voiceRails.js";

describe("messaging.call_driver in the runner's words (ORC-V1)", () => {
  it("a hold is a failure for this step, never a deferral — the run's next rung decides, never a redial loop", () => {
    expect(opsExecutionOfCall({ outcome: "dialled", communicationId: "c", callSid: "s" })).toMatchObject({ kind: "succeeded" });
    expect(opsExecutionOfCall({ outcome: "uncertain", communicationId: "c" }).kind).toBe("unknown");
    expect(opsExecutionOfCall({ outcome: "opted_out", communicationId: null })).toEqual({ kind: "held", reason: "opted_out" });
    expect(opsExecutionOfCall({ outcome: "held", reason: "quiet_hours", communicationId: null })).toEqual({ kind: "failed", error: "held: quiet_hours" });
    expect(opsExecutionOfCall({ outcome: "refused", reason: "no_calls_consent", communicationId: null })).toEqual({ kind: "failed", error: "refused: no_calls_consent" });
  });
});

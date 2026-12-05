import { describe, expect, it } from "vitest";
import { timelineDetail } from "./runTimeline.js";
import { OPS_WAKE_EVENT_KINDS, OPS_WAKE_LOOKBACK_MIN } from "./wake.js";

describe("what wakes a run (ORC-W2)", () => {
  it("a STOP is never a wake kind: opted_out is not in the list", () => {
    expect(OPS_WAKE_EVENT_KINDS as readonly string[]).not.toContain("opted_out");
    expect(OPS_WAKE_EVENT_KINDS).toContain("replied");
  });

  it("the look-back overlaps many ticks and stays under 0719's one-day ceiling", () => {
    expect(OPS_WAKE_LOOKBACK_MIN * 60).toBeGreaterThanOrEqual(10 * 30);
    expect(OPS_WAKE_LOOKBACK_MIN).toBeLessThan(24 * 60);
  });

  it("the desk timeline shows why a worker escalated, what it concluded and what woke the run", () => {
    expect(timelineDetail({ playbook: "idling", reason: "driver says the reefer needs the engine" })).toEqual({ reason: "driver says the reefer needs the engine" });
    expect(timelineDetail({ playbook: "idling", decision: { outcome: "waiting" }, summary: "texted; waiting 15 min" })).toEqual({ summary: "texted; waiting 15 min" });
    expect(timelineDetail({ playbook: "idling", woke: "replied", eventId: "e", communicationId: "c" })).toEqual({ woke: "replied" });
  });
});

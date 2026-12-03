import { describe, expect, it } from "vitest";
import { CASE_COLOURS, type FollowUpCommunication } from "@silvicom/shared";
import { CASE_COLOUR_TONE, caseBadge, caseFacts, messageHeading, messageStatusText, messageTone, runRows, runStateText } from "./caseRows";

/** ORC-C3: a follow-up read as a case — colour with its reason, its source and ladder, its messages. */
const msg = (o: Partial<FollowUpCommunication> = {}): FollowUpCommunication => ({
  id: "m", channel: "sms", direction: "outbound", address: "+15125550134", tagged: true, subject: null, excerpt: "x",
  author: "Mira Desk", at: "2026-12-03T10:00:00Z", status: "delivered", statusAt: "2026-12-03T10:00:05Z", ...o,
});

describe("caseBadge", () => {
  it("gives every colour a tone, and says the reason beside the colour's name", () => {
    expect(Object.keys(CASE_COLOUR_TONE).sort()).toEqual([...CASE_COLOURS].sort());
    expect(caseBadge({ colour: "red", colourReason: "attempts_exhausted" })).toEqual({ tone: "danger", text: "Unresolved", reason: "The automatic check ran out of attempts" });
    expect(caseBadge({ colour: "gray", colourReason: "held_on_data" })).toEqual({ tone: "neutral", text: "False or no data", reason: "Not enough data to confirm" });
  });
});

describe("caseFacts", () => {
  it("says nothing for a Samsara rule line: no source, no ladder, no playbook close", () => {
    expect(caseFacts({ source: null, escalationLevel: 0, escalatedAt: null, closedByPolicy: null })).toEqual([]);
  });

  it("names the source, the rung and a playbook's close", () => {
    const facts = caseFacts({ source: { kind: "fuel_exception", id: "x" }, escalationLevel: 2, escalatedAt: "2026-12-03T10:00:00Z", closedByPolicy: "policy:low_fuel" });
    expect(facts.map((f) => f.key)).toEqual(["source", "ladder", "closed"]);
    expect(facts[0]!.text).toBe("Opened from: Fuel exception");
    expect(facts[1]!.text).toMatch(/^Escalated: rung 2, /);
    expect(facts[2]!.text).toBe("Closed by Automatic check · low fuel");
  });
});

describe("a message's words", () => {
  it("names the channel and the writer, and a reply as a reply", () => {
    expect(messageHeading(msg())).toBe("Text · Mira Desk");
    expect(messageHeading(msg({ direction: "inbound", author: "Angel Perez" }))).toBe("Reply · Text · Angel Perez");
  });

  it("says what became of it, with when; no receipt yet has no time", () => {
    expect(messageStatusText(msg())).toMatch(/^Delivered \d{2}\/\d{2}\/\d{4}/);
    expect(messageStatusText(msg({ status: "unknown", statusAt: null }))).toBe("No receipt yet");
  });

  it("marks failed and opted out for a person, read and replied as done", () => {
    expect([messageTone("failed"), messageTone("opted_out"), messageTone("read"), messageTone("replied"), messageTone("sent")]).toEqual(["danger", "danger", "success", "success", "neutral"]);
  });
});

describe("the run's history (ORC-K4a's timeline)", () => {
  it("says where the run stands, and why it ended when it did", () => {
    expect(runStateText({ state: "waiting", reason: null })).toBe("Waiting");
    expect(runStateText({ state: "held", reason: "attempts_exhausted" })).toBe("Held — Ran out of attempts");
    expect(runStateText({ state: "held", reason: "stale_fact: position" })).toBe("Held — Data too old: position");
  });

  it("folds a run of identical re-checks into one row with its count and span", () => {
    const step = (kind: "detect" | "verify", outcome: "done" | "held", holdReason: string | null, createdAt: string) => ({
      id: createdAt, kind, outcome, holdReason, stepKey: kind, attempt: 1, mode: null, principal: null, actionId: null, createdAt, detail: {},
    });
    const rows = runRows({
      steps: [step("detect", "done", null, "2026-12-03T10:00:00Z"), step("verify", "held", "counting", "2026-12-03T10:01:00Z"), step("verify", "held", "counting", "2026-12-03T10:02:00Z")],
    });
    expect(rows.map((r) => r.text)).toEqual(["Noticed · done", "Checked · held: counting (×2)"]);
    expect(rows[1]!.when).toContain(" – ");
  });
});

import { describe, expect, it } from "vitest";
import type { IdleEpisodeLine } from "@silvicom/shared";
import { idleDecisionBadge, idleDecisionSummary, idleRunningLabel, idleDecisionNote, idleMinutesLabel, idlePlaceHref, matchesIdleSearch } from "./idleEpisodeRows";

/** Follow-ups › Idling — how one stop reads (IDLE-TEXTS-PLAN IT4, D-IT11). */
const line = (over: Partial<IdleEpisodeLine> = {}): IdleEpisodeLine => ({
  id: "e1", unit: "816", driverName: "Ana Diaz", driverPhone: null, state: "IL", lat: 42.0372, lng: -88.2812,
  idleSince: "2026-12-01T18:00:00Z", endedAt: null, endReason: null, idleMinutes: 25, decision: "held",
  holdReason: "at_stop", samsaraIncidentUrl: null, texts: [], ...over,
});

describe("Follow-ups › Idling rows", () => {
  it("names the decision in the contract's words, and why it is held", () => {
    expect(idleDecisionBadge(line())).toEqual({ tone: "caution", text: "Held" });
    expect(idleDecisionNote(line())).toBe("Waiting at a pickup or delivery");
    expect(idleDecisionBadge(line({ decision: "would_text" })).text).toBe("Would text");
    expect(idleDecisionBadge(line({ decision: "watching", holdReason: "counting" })).text).toBe("Idling");
    expect(idleDecisionNote(line({ decision: "watching", holdReason: "counting" }))).toBeNull();
  });

  it("says when the first text was decided, how many, and how the stop ended", () => {
    const texts = [
      { kind: "first" as const, mode: "watch" as const, at: "2026-12-01T18:20:00Z", body: "x" },
      { kind: "second" as const, mode: "watch" as const, at: "2026-12-01T19:00:00Z", body: "y" },
    ];
    const note = idleDecisionNote(line({ decision: "would_text", holdReason: "not_due", texts, endReason: "engine_off" }));
    expect(note).toMatch(/^First text 12\/01\/2026 /);
    expect(note).toContain("Next text not due yet · 2 texts · Engine off");
  });

  it("reads minutes as hours past the hour", () => {
    expect(idleMinutesLabel(25)).toBe("25 min");
    expect(idleMinutesLabel(60)).toBe("1 h");
    expect(idleMinutesLabel(85.7)).toBe("1 h 25 min");
  });

  it("links the place to a map and finds a stop by unit, driver, state or reason", () => {
    expect(idlePlaceHref(line())).toBe("https://www.google.com/maps/search/?api=1&query=42.03720,-88.28120");
    expect(matchesIdleSearch(line(), "816")).toBe(true);
    expect(matchesIdleSearch(line(), "diaz")).toBe(true);
    expect(matchesIdleSearch(line(), "pickup")).toBe(true);
    expect(matchesIdleSearch(line(), "texas")).toBe(false);
  });

  it("counts decisions in the contract's order and leaves out the ones with none", () => {
    const list = [line({ decision: "held" }), line({ decision: "would_text" }), line({ decision: "held" })];
    expect(idleDecisionSummary(list)).toEqual([
      { decision: "would_text", label: "Would text", count: 1 },
      { decision: "held", label: "Held", count: 2 },
    ]);
  });

  it("says a stop still going is still idling, and an ended one nothing more", () => {
    expect(idleRunningLabel(line({ endedAt: null }))).toBe("Still idling");
    expect(idleRunningLabel(line({ endedAt: "2026-12-01T19:00:00Z", endReason: "engine_off" }))).toBeNull();
  });
});

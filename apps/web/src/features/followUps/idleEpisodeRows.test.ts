import { describe, expect, it } from "vitest";
import type { IdleEpisodeLine } from "@silvicom/shared";
import { idleDecisionLabel, idleOverdue, idleRowTone, idleUrgencyNote, idleDecisionSummary, idleRunningLabel, idleDecisionNote, idleMinutesLabel, idlePlaceHref, matchesIdleSearch } from "./idleEpisodeRows";

/** Follow-ups › Idling — how one stop reads (IDLE-TEXTS-PLAN IT4, D-IT11). */
const line = (over: Partial<IdleEpisodeLine> = {}): IdleEpisodeLine => ({
  id: "e1", unit: "816", driverName: "Ana Diaz", driverPhone: null, state: "IL", lat: 42.0372, lng: -88.2812,
  idleSince: "2026-12-01T18:00:00Z", endedAt: null, endReason: null, idleMinutes: 25, decision: "held",
  holdReason: "at_stop", samsaraIncidentUrl: null, texts: [], ...over,
});

describe("Follow-ups › Idling rows", () => {
  it("names the decision in the contract's words, and why it is held", () => {
    expect(idleDecisionLabel(line())).toBe("Held");
    expect(idleDecisionNote(line())).toBe("Waiting at a pickup or delivery");
    expect(idleDecisionLabel(line({ decision: "would_text" }))).toBe("Would text");
    expect(idleDecisionLabel(line({ decision: "watching", holdReason: "counting" }))).toBe("Idling");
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
      { decision: "would_text", label: "Would text", count: 1, tone: "info" },
      { decision: "held", label: "Held", count: 2, tone: "caution" },
    ]);
  });

  it("says a stop still going is still idling, and an ended one nothing more", () => {
    expect(idleRunningLabel(line({ endedAt: null }))).toBe("Still idling");
    expect(idleRunningLabel(line({ endedAt: "2026-12-01T19:00:00Z", endReason: "engine_off" }))).toBeNull();
  });
});

describe("the row's colour (2026-12-01, the badge's colours over the whole row)", () => {
  const at = (iso: string) => Date.parse(iso);
  const text = (mode: "watch" | "sent" | "failed", iso: string) => ({ kind: "first" as const, mode, at: iso, body: "x" });
  const late = at("2026-12-01T23:00:00Z");

  it("wears the decision's badge colour: Would text blue, Texted green, Held orange, Idling plain", () => {
    const ended = { endedAt: "2026-12-01T19:00:00Z" };
    expect(idleRowTone(line({ decision: "would_text", ...ended }), late)).toBe("info");
    expect(idleRowTone(line({ decision: "texted", ...ended }), late)).toBe("success");
    expect(idleRowTone(line({ decision: "held", holdReason: "at_stop" }), late)).toBe("caution");
    expect(idleRowTone(line({ decision: "watching", holdReason: "counting" }), late)).toBeNull();
  });

  it("turns red a stop still idling 30 minutes after the text, and says so in words", () => {
    const e = line({ decision: "texted", holdReason: "not_due", texts: [text("sent", "2026-12-01T18:20:00Z")] });
    expect(idleRowTone(e, at("2026-12-01T18:49:59Z"))).toBe("success");
    expect(idleRowTone(e, at("2026-12-01T18:50:00Z"))).toBe("danger");
    expect(idleUrgencyNote(e, at("2026-12-01T18:50:00Z"))).toBe("Still idling 30+ min after the text");
    expect(idleUrgencyNote(e, at("2026-12-01T18:49:59Z"))).toBeNull();
  });

  it("reads Watch's would-be text the same way, in words that say nothing was sent", () => {
    const e = line({ decision: "would_text", texts: [text("watch", "2026-12-01T18:20:00Z")] });
    expect(idleRowTone(e, at("2026-12-01T19:00:00Z"))).toBe("danger");
    expect(idleUrgencyNote(e, at("2026-12-01T19:00:00Z"))).toBe("Still idling 30+ min after the text would have gone");
  });

  it("never turns red from a text the line could not deliver, nor a stop that ended", () => {
    expect(idleOverdue(line({ decision: "texted", texts: [text("failed", "2026-12-01T18:20:00Z")] }), late)).toBe(false);
    expect(idleOverdue(line({ decision: "texted", endedAt: "2026-12-01T19:00:00Z", texts: [text("sent", "2026-12-01T18:20:00Z")] }), late)).toBe(false);
  });
});

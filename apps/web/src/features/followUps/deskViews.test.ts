import { describe, expect, it } from "vitest";
import { FOLLOW_UP_SNOOZE_MAX_DAYS, FOLLOW_UPS_ALL_OPEN_VIEW, type FollowUpLine } from "@silvicom/shared";
import { callBackAt, DESK_VIEWS, linesByPerson, linesOfView, snoozeUntil, SNOOZE_FOR, todayGroup, todaySummary } from "./deskViews";

/** How the desk is read (WARNING-DESK-V2-PLAN C2, D-WD23/25/26/27). */
const line = (id: string, o: Partial<FollowUpLine> = {}): FollowUpLine => ({
  id, ruleKey: "atis", ruleLabel: "Trailer tire losing air (ATIS lamp)", windowDays: 7,
  category: "maintenance", severity: "normal", status: "new", outcome: null, subjectKind: "trailer", subjectName: "R535973", inRoster: true,
  truck: null, trailer: null, driver: { id: null, name: `Driver ${id}`, phone: null, source: "samsara" },
  warningCount: 3, firstAt: "2026-11-24T10:00:00Z", lastAt: "2026-11-26T10:00:00Z", contactedAt: null, closedAt: null, mine: false,
  looksFixed: false, warnedAgain: false, version: 1,
  assignee: null, dueAt: null, callBackDue: false, cantReach: false, snoozedUntil: null, snoozeReason: null, snoozed: false, outcomeCode: null, personKey: null,
    colour: "yellow", colourReason: "waiting", source: null, runId: null, escalationLevel: 0, escalatedAt: null, closedByPolicy: null, ...o,
});

describe("todayGroup — what needs somebody today (D-WD27)", () => {
  it("puts urgent and high lines nobody called, and lines warned again after a call, under Needs a call", () => {
    expect(todayGroup(line("a", { severity: "high" }))).toBe("call");
    expect(todayGroup(line("a", { severity: "urgent" }))).toBe("call");
    expect(todayGroup(line("a", { status: "called", warnedAgain: true }))).toBe("call");
  });

  it("puts a due call-back under Call back, and keeps one not due yet out of Today", () => {
    expect(todayGroup(line("a", { severity: "high", dueAt: "2026-11-26T09:00:00Z", callBackDue: true }))).toBe("callback");
    expect(todayGroup(line("a", { severity: "high", dueAt: "2026-11-26T15:00:00Z", callBackDue: false }))).toBeNull();
  });

  it("puts a line that looks fixed under Confirm & close, and leaves a normal new line to All open", () => {
    expect(todayGroup(line("a", { status: "called", looksFixed: true }))).toBe("confirm");
    expect(todayGroup(line("a"))).toBeNull();
  });

  it("never shows a snoozed or closed line", () => {
    expect(todayGroup(line("a", { severity: "urgent", snoozed: true }))).toBeNull();
    expect(todayGroup(line("a", { severity: "urgent", status: "closed" }))).toBeNull();
  });
});

describe("linesOfView", () => {
  const lines = [
    line("confirm", { looksFixed: true, status: "called", lastAt: "2026-11-26T12:00:00Z" }),
    line("plain"),
    line("call-old", { severity: "high", lastAt: "2026-11-25T10:00:00Z" }),
    line("call-new", { severity: "high", lastAt: "2026-11-26T11:00:00Z" }),
    line("aside", { snoozed: true }),
  ];
  it("orders Today by group, then newest first, and leaves out what is not Today's", () => {
    expect(linesOfView(lines, "today").map((l) => l.id)).toEqual(["call-new", "call-old", "confirm"]);
  });
  it("shows every open line not set aside under All open, and only the set-aside ones under Snoozed", () => {
    expect(linesOfView(lines, "all").map((l) => l.id)).toEqual(["confirm", "plain", "call-old", "call-new"]);
    expect(linesOfView(lines, "snoozed").map((l) => l.id)).toEqual(["aside"]);
  });
});

describe("todaySummary", () => {
  it("counts each group and names its longest-waiting line's moment", () => {
    const s = todaySummary([
      line("a", { severity: "high", firstAt: "2026-11-20T10:00:00Z" }),
      line("b", { severity: "high", firstAt: "2026-11-22T10:00:00Z" }),
      line("c", { dueAt: "2026-11-26T09:00:00Z", callBackDue: true }),
    ]);
    expect(s).toEqual([
      { group: "call", count: 2, oldestSince: "2026-11-20T10:00:00Z" },
      { group: "callback", count: 1, oldestSince: "2026-11-26T09:00:00Z" },
      { group: "confirm", count: 0, oldestSince: null },
    ]);
  });
});

describe("linesByPerson — one call per person (D-WD26)", () => {
  it("groups by the person a call reaches, most lines first, and leaves out lines with nobody to call", () => {
    const g = linesByPerson([
      line("1", { personKey: "driver:a", driver: { id: "a", name: "Ana", phone: null, source: "samsara" } }),
      line("2", { personKey: "driver:b", driver: { id: "b", name: "Bo", phone: "+1555", source: "samsara" } }),
      line("3", { personKey: "driver:b", driver: { id: "b", name: "Bo", phone: null, source: "samsara" } }),
      line("4", { personKey: null }),
    ]);
    expect(g.map((p) => [p.name, p.lines.map((l) => l.id), p.phone])).toEqual([["Bo", ["2", "3"], "+1555"], ["Ana", ["1"], null]]);
  });
});

describe("call-back and snooze times (D-WD23, D-WD25)", () => {
  const NOW = Date.parse("2026-11-26T22:30:00Z"); // 4:30 PM in Chicago
  it("calls back in an hour, three hours, or at 8:00 tomorrow on the carrier's clock", () => {
    expect(callBackAt("1h", NOW, "America/Chicago")).toBe("2026-11-26T23:30:00.000Z");
    expect(callBackAt("3h", NOW, "America/Chicago")).toBe("2026-11-27T01:30:00.000Z");
    expect(callBackAt("tomorrow", NOW, "America/Chicago")).toBe("2026-11-27T14:00:00.000Z");
  });
  it("snoozes to 8:00 on the morning it ends, never past the 30-day ceiling", () => {
    expect(snoozeUntil("1", NOW, "America/Chicago")).toBe("2026-11-27T14:00:00.000Z");
    const longest = Math.max(...SNOOZE_FOR.map((o) => Date.parse(snoozeUntil(o.value, NOW, "America/Chicago"))));
    expect(longest - NOW).toBeLessThanOrEqual(FOLLOW_UP_SNOOZE_MAX_DAYS * 86_400_000);
  });
});

describe("the link contract's All open view", () => {
  // ⌘K's truck links open on it (`followUpsLinkContract.ts`); a view the desk does not have reads as Today.
  it("is one of the desk's views", () => {
    expect(DESK_VIEWS).toContain(FOLLOW_UPS_ALL_OPEN_VIEW);
  });
});

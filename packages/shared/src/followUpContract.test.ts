import { describe, expect, it } from "vitest";
import { cantReachDriver, compareFollowUps, followUpActionRequestSchema, followUpBulkActionRequestSchema, followUpTimesLabel, isSnoozed } from "./followUpContract.js";

/** The desk's order and words (WARNING-DESK-PLAN D-WD18, §4). */
describe("compareFollowUps — the order the desk works in", () => {
  const line = (o: Partial<Parameters<typeof compareFollowUps>[0]> = {}) => ({
    severity: "normal" as const, lastAt: "2026-11-20T00:00:00Z", status: "new" as const, closedAt: null, ...o,
  });

  it("puts the line warned most recently first, whatever its severity", () => {
    const urgentOld = line({ severity: "urgent", lastAt: "2026-11-27T21:31:00Z" });
    const normalNew = line({ lastAt: "2026-11-28T00:23:00Z" });
    const highMid = line({ severity: "high", lastAt: "2026-11-27T23:00:00Z" });
    expect([urgentOld, normalNew, highMid].sort(compareFollowUps)).toEqual([normalNew, highMid, urgentOld]);
  });

  it("breaks a tie in time by severity", () => {
    const normal = line();
    const urgent = line({ severity: "urgent" });
    expect([normal, urgent].sort(compareFollowUps)).toEqual([urgent, normal]);
  });

  it("orders closed lines by the newest close", () => {
    const a = line({ status: "closed", closedAt: "2026-11-20T00:00:00Z" });
    const b = line({ status: "closed", closedAt: "2026-11-26T00:00:00Z" });
    expect([a, b].sort(compareFollowUps)).toEqual([b, a]);
  });
});

describe("followUpTimesLabel", () => {
  it("says once, or N times over the days the warnings span", () => {
    expect(followUpTimesLabel(1, "2026-11-26T08:00:00Z", "2026-11-26T08:00:00Z")).toBe("once");
    expect(followUpTimesLabel(3, "2026-11-26T08:00:00Z", "2026-11-26T09:00:00Z")).toBe("3 times in 1 day");
    expect(followUpTimesLabel(5, "2026-11-24T10:00:00Z", "2026-11-26T11:00:00Z")).toBe("5 times in 3 days");
  });
});

describe("followUpActionRequestSchema", () => {
  it("requires a note to close as not a problem, and for a note", () => {
    expect(followUpActionRequestSchema.safeParse({ action: "closed_not_a_problem", version: 1 }).success).toBe(false);
    expect(followUpActionRequestSchema.safeParse({ action: "note", note: "  ", version: 1 }).success).toBe(false);
    expect(followUpActionRequestSchema.safeParse({ action: "closed_not_a_problem", note: "Sensor fault, shop knows", outcomeCode: "false_alert", version: 1 }).success).toBe(true);
    expect(followUpActionRequestSchema.safeParse({ action: "called", version: 1 }).success).toBe(true);
  });

  it("requires every close to say what was done, from its own family (D-WD24, since C2)", () => {
    const close = (o: object) => followUpActionRequestSchema.safeParse({ action: "closed_fixed", version: 1, ...o });
    expect(close({}).success).toBe(false);
    expect(close({ outcomeCode: "false_alert" }).success).toBe(false);
    expect(close({ outcomeCode: "part_replaced" }).success).toBe(true);
    expect(followUpActionRequestSchema.safeParse({ action: "closed_not_a_problem", note: "Sensor", version: 1 }).success).toBe(false);
  });

  it("refuses an action the database does not know", () => {
    expect(followUpActionRequestSchema.safeParse({ action: "reopened", version: 1 }).success).toBe(false);
  });
});

describe("the workflow's derived states (WARNING-DESK-V2-PLAN D-WD23, D-WD25)", () => {
  const NOW = Date.parse("2026-11-28T12:00:00Z");
  const line = { snoozedUntil: "2026-11-30T00:00:00Z", snoozedAt: "2026-11-28T08:00:00Z", severity: "normal" as const, lastAt: "2026-11-28T10:00:00Z", status: "new" as const };

  it("keeps a line aside until its date, and an urgent warning after it was set aside ends it", () => {
    expect(isSnoozed(line, NOW)).toBe(true);
    expect(isSnoozed({ ...line, snoozedUntil: "2026-11-28T11:00:00Z" }, NOW)).toBe(false);
    expect(isSnoozed({ ...line, severity: "urgent" }, NOW)).toBe(false);
    expect(isSnoozed({ ...line, severity: "urgent", lastAt: "2026-11-28T07:00:00Z" }, NOW)).toBe(true);
    expect(isSnoozed({ ...line, status: "closed" }, NOW)).toBe(false);
  });

  it("says the driver can't be reached after two No answers since the last call that got through, inside a day", () => {
    const at = (h: number) => new Date(NOW - h * 3_600_000).toISOString();
    expect(cantReachDriver([{ action: "no_answer", at: at(3) }, { action: "no_answer", at: at(1) }], NOW)).toBe(true);
    expect(cantReachDriver([{ action: "no_answer", at: at(3) }], NOW)).toBe(false);
    expect(cantReachDriver([{ action: "no_answer", at: at(3) }, { action: "called", at: at(2) }, { action: "no_answer", at: at(1) }], NOW)).toBe(false);
    expect(cantReachDriver([{ action: "no_answer", at: at(30) }, { action: "no_answer", at: at(26) }], NOW)).toBe(false);
  });

  it("refuses a bulk act that lists a line twice, and a close coded from the other family", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    expect(followUpBulkActionRequestSchema.safeParse({ action: "called", items: [{ id, version: 1 }, { id, version: 1 }] }).success).toBe(false);
    expect(followUpActionRequestSchema.safeParse({ action: "closed_not_a_problem", version: 1, note: "x", outcomeCode: "part_replaced" }).success).toBe(false);
    expect(followUpActionRequestSchema.safeParse({ action: "closed_not_a_problem", version: 1, note: "x", outcomeCode: "false_alert" }).success).toBe(true);
  });
});

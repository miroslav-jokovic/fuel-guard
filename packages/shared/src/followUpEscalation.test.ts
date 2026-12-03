import { describe, expect, it } from "vitest";
import {
  escalationDedupeKey,
  escalationRelations,
  FOLLOW_UP_ON_CALL_ROLES,
  ladderInForce,
  nextRung,
  playbookOfRuleKey,
  playbookRuleKey,
  type LadderCase,
} from "./followUpEscalation.js";
import type { CaseColourRun } from "./followUpCaseColour.js";
import { ALERT_CATALOGUE, alertDefinition, alertRolesFor, resolveAlertRecipients, type AlertMember } from "./alertRouting.js";
import type { OpsEscalationRung } from "./ops/playbookContract.js";

/** OPERATIONS-ORCHESTRATOR-PLAN D-ORC22, Q-ORC8, Q-ORC12 (ORC-C3): the ladder as a pure step. */
const OPENED = "2026-12-03T10:00:00Z";
const at = (min: number) => Date.parse(OPENED) + min * 60_000;
const LADDER: OpsEscalationRung[] = [
  { afterMin: 30, toRole: "fleet_manager" },
  { afterMin: 120, toRole: "admin" },
];
const kase = (o: Partial<LadderCase> = {}): LadderCase => ({
  status: "new", outcome: null, severity: "normal", dueAt: null, escalationLevel: 0, snoozed: false, firstAt: OPENED, ...o,
});
const run = (o: Partial<CaseColourRun> = {}): CaseColourRun => ({ state: "waiting", outcome: null, recheckDueAt: null, stillPresent: null, ...o });

describe("playbook rule keys", () => {
  it("names a playbook's case play:<key> and reads it back; a Samsara rule line has no playbook", () => {
    expect(playbookRuleKey("idling")).toBe("play:idling");
    expect(playbookOfRuleKey("play:low_fuel")).toBe("low_fuel");
    expect(playbookOfRuleKey("atis")).toBeNull();
    expect(playbookOfRuleKey("alert:123")).toBeNull();
    expect(playbookOfRuleKey("play:Not-A-Key")).toBeNull();
  });
});

describe("ladderInForce — the owner sets the minutes, the declaration the roles (Q-ORC8)", () => {
  it("uses the declaration when the owner saved nothing", () => {
    expect(ladderInForce(LADDER, null)).toEqual({ rungs: LADDER, ownerMinutesRefused: false });
    expect(ladderInForce(LADDER, [])).toEqual({ rungs: LADDER, ownerMinutesRefused: false });
  });

  it("puts the owner's minutes over the declared ones, rung by rung, keeping each rung's role", () => {
    expect(ladderInForce(LADDER, [15, 60]).rungs).toEqual([{ afterMin: 15, toRole: "fleet_manager" }, { afterMin: 60, toRole: "admin" }]);
    expect(ladderInForce(LADDER, [20]).rungs).toEqual([{ afterMin: 20, toRole: "fleet_manager" }, { afterMin: 120, toRole: "admin" }]);
  });

  it("a longer owner list cannot add a rung: a rung with no declared role has nobody to go to", () => {
    expect(ladderInForce(LADDER, [10, 20, 30]).rungs).toHaveLength(2);
  });

  it("refuses minutes that cannot be a ladder, whole, and says so", () => {
    for (const bad of [[0, 60], [60, 30], [30, 30], [1.5, 60], [200]]) {
      expect(ladderInForce(LADDER, bad), JSON.stringify(bad)).toEqual({ rungs: LADDER, ownerMinutesRefused: true });
    }
  });
});

describe("nextRung — each rung once, on an open unresolved case", () => {
  it("takes nothing before the first rung's minutes", () => {
    expect(nextRung(kase(), null, LADDER, at(29))).toEqual({ take: false, why: "not_due" });
  });

  it("takes rung 1 at its minutes, to its role, and the case is then red — so it rings", () => {
    const step = nextRung(kase(), null, LADDER, at(30));
    expect(step).toMatchObject({ take: true, level: 1, toRole: "fleet_manager", afterMin: 30, ring: true });
    expect(step.take && step.colourAfter).toEqual({ colour: "red", reason: "escalated" });
  });

  it("takes the NEXT rung only, so a missed tick never skips rung 1's people", () => {
    expect(nextRung(kase(), null, LADDER, at(500))).toMatchObject({ take: true, level: 1 });
    expect(nextRung(kase({ escalationLevel: 1 }), null, LADDER, at(500))).toMatchObject({ take: true, level: 2, toRole: "admin" });
  });

  it("a rung already taken is not taken again (the case's level says so)", () => {
    expect(nextRung(kase({ escalationLevel: 1 }), null, LADDER, at(60))).toEqual({ take: false, why: "not_due" });
    expect(nextRung(kase({ escalationLevel: 2 }), null, LADDER, at(5000))).toEqual({ take: false, why: "top_of_ladder" });
  });

  it("a playbook that declares no ladder never escalates", () => {
    expect(nextRung(kase(), null, [], at(5000))).toEqual({ take: false, why: "top_of_ladder" });
  });

  it("never climbs on a closed case, or on one a person set aside (D-ORC10)", () => {
    expect(nextRung(kase({ status: "closed", outcome: "fixed" }), null, LADDER, at(500))).toEqual({ take: false, why: "closed" });
    expect(nextRung(kase({ snoozed: true }), null, LADDER, at(500))).toEqual({ take: false, why: "snoozed" });
  });

  it("never climbs on a case its run already settled: fixed by the recheck, or held on the data", () => {
    expect(nextRung(kase(), run({ state: "resolved", outcome: "fixed" }), LADDER, at(500))).toEqual({ take: false, why: "settled" });
    expect(nextRung(kase(), run({ state: "held", reason: "stale_fact: position" }), LADDER, at(500))).toEqual({ take: false, why: "settled" });
  });

  it("a run held attempts_exhausted pulls rung 1 forward — due at once — and only rung 1", () => {
    const exhausted = run({ state: "held", reason: "attempts_exhausted" });
    expect(nextRung(kase(), exhausted, LADDER, at(5))).toMatchObject({ take: true, level: 1, ring: true, colourAfter: { colour: "red", reason: "attempts_exhausted" } });
    expect(nextRung(kase({ escalationLevel: 1 }), exhausted, LADDER, at(5))).toEqual({ take: false, why: "not_due" });
  });

  it("a run held at a limit climbs on the clock; one with no executor climbs but stays yellow, so its rung is written without a ring", () => {
    expect(nextRung(kase(), run({ state: "held", reason: "driver_limit" }), LADDER, at(29))).toEqual({ take: false, why: "not_due" });
    expect(nextRung(kase(), run({ state: "held", reason: "driver_limit" }), LADDER, at(30))).toMatchObject({ take: true, level: 1 });
    expect(nextRung(kase(), run({ state: "held", reason: "no_executor" }), LADDER, at(30))).toMatchObject({ take: true, ring: false, colourAfter: { colour: "yellow", reason: "no_executor" } });
  });

  it("climbs on a case already red for another reason (critical, past due), and still rings", () => {
    expect(nextRung(kase({ severity: "urgent" }), null, LADDER, at(30))).toMatchObject({ take: true, level: 1, ring: true });
    expect(nextRung(kase({ dueAt: "2026-12-03T10:05:00Z" }), run(), LADDER, at(30))).toMatchObject({ take: true, ring: true });
  });
});

describe("recipients are derived (D-ORC22, Q-ORC12)", () => {
  const members: AlertMember[] = [
    { userId: "fm", role: "fleet_manager" },
    { userId: "ad", role: "admin" },
    { userId: "sm", role: "safety_manager" },
    { userId: "tech", role: "technician" },
    { userId: "disp", role: "dispatcher" },
  ];

  it("names the rung's role holders, and the on-call roles only for a critical case", () => {
    expect(escalationRelations("fleet_manager", "normal", members)).toEqual({ escalation_role: ["fm"], on_call: null });
    expect(escalationRelations("technician", "urgent", members)).toEqual({ escalation_role: ["tech"], on_call: ["ad", "sm"] });
    expect(FOLLOW_UP_ON_CALL_ROLES).toEqual(["safety_manager", "admin"]);
  });

  it("the one resolver reaches only people who can open the desk: a rung naming a role without it reaches nobody", () => {
    const routes: never[] = [];
    // A dispatcher cannot view maintenance (SECTION_ACCESS), so the desk's screen is shut to them.
    expect(resolveAlertRecipients("follow_up_urgent", routes, members, escalationRelations("dispatcher", "normal", members)).size).toBe(0);
    const fm = resolveAlertRecipients("follow_up_urgent", routes, members, escalationRelations("fleet_manager", "normal", members));
    expect([...fm.keys()]).toEqual(["fm"]);
    expect([...fm.get("fm")!]).toEqual(["bell"]);
  });

  it("a critical case also reaches the on-call admins by bell and text; a safety manager without the desk is not reached", () => {
    const got = resolveAlertRecipients("follow_up_urgent", [], members, escalationRelations("fleet_manager", "urgent", members));
    expect(Object.fromEntries([...got].map(([u, c]) => [u, [...c].sort()]))).toEqual({ fm: ["bell"], ad: ["bell", "sms"] });
  });

  it("a carrier can add a person on Settings › Notifications, and cannot switch the derived recipients off (mandatory)", () => {
    const added = resolveAlertRecipients("follow_up_urgent", [{ recipientKind: "user", recipientKey: "tech", channel: "email", enabled: true }], members, escalationRelations("fleet_manager", "normal", members));
    expect([...added.keys()].sort()).toEqual(["fm", "tech"]);
    const off = resolveAlertRecipients("follow_up_urgent", [{ recipientKind: "relation", recipientKey: "escalation_role", channel: "bell", enabled: false }], members, escalationRelations("fleet_manager", "normal", members));
    expect([...off.keys()]).toEqual(["fm"]);
  });

  it("is in the alert catalogue with the desk as its screen, and no role default (the rung decides)", () => {
    const def = alertDefinition("follow_up_urgent");
    expect(ALERT_CATALOGUE.map((a) => a.key)).toContain("follow_up_urgent");
    expect(def.surface).toBe("maintenance.follow-ups");
    expect(def.defaults.every((r) => r.recipientKind === "relation")).toBe(true);
    expect(alertRolesFor(def, {})).not.toContain("dispatcher");
  });

  it("one key per case and rung, so a rung rings each person once", () => {
    expect(escalationDedupeKey("c1", 2)).toBe("follow_up:c1:rung:2");
  });
});

import { describe, expect, it } from "vitest";
import {
  escalationDedupeKey,
  escalationRelations,
  FOLLOW_UP_ON_CALL_ROLES,
  nextRung,
  ownerFirst,
  playbookOfRuleKey,
  playbookRuleKey,
  type LadderCase,
} from "./followUpEscalation.js";
import type { CaseColourRun } from "./followUpCaseColour.js";
import { ALERT_CATALOGUE, alertDefinition, alertRolesFor, resolveAlertRecipients, type AlertMember } from "./alertRouting.js";
import { followUpAlertAudience } from "./followUpDesks.js";
import { alertsForMember } from "./alertRoutingView.js";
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

  it("a run an AI worker escalated (worker_escalated) pulls rung 1 forward too, red under its own reason (ORC-C5)", () => {
    const handed = run({ state: "held", reason: "worker_escalated" });
    expect(nextRung(kase(), handed, LADDER, at(1))).toMatchObject({ take: true, level: 1, ring: true, colourAfter: { colour: "red", reason: "worker_escalated" } });
    expect(nextRung(kase({ escalationLevel: 1 }), handed, LADDER, at(1))).toEqual({ take: false, why: "not_due" });
  });

  it("a run held at a limit climbs on the clock; one with no executor climbs but stays yellow, so its rung is written without a ring", () => {
    expect(nextRung(kase(), run({ state: "held", reason: "driver_limit" }), LADDER, at(29))).toEqual({ take: false, why: "not_due" });
    expect(nextRung(kase(), run({ state: "held", reason: "driver_limit" }), LADDER, at(30))).toMatchObject({ take: true, level: 1 });
    expect(nextRung(kase(), run({ state: "held", reason: "no_executor" }), LADDER, at(30))).toMatchObject({ take: true, ring: false, colourAfter: { colour: "yellow", reason: "no_executor" } });
  });

  it("a rung whose text reached nobody pulls the next rung forward, and never past the top (Q-ORC21)", () => {
    expect(nextRung(kase({ escalationLevel: 1 }), null, LADDER, at(31))).toEqual({ take: false, why: "not_due" });
    expect(nextRung(kase({ escalationLevel: 1 }), null, LADDER, at(31), { pullForward: true })).toMatchObject({ take: true, level: 2, toRole: "admin" });
    expect(nextRung(kase({ escalationLevel: 2 }), null, LADDER, at(31), { pullForward: true })).toEqual({ take: false, why: "top_of_ladder" });
    // It pulls a rung forward, never past a person's own decision or a settled run.
    expect(nextRung(kase({ escalationLevel: 1, snoozed: true }), null, LADDER, at(31), { pullForward: true })).toEqual({ take: false, why: "snoozed" });
  });

  it("climbs on a case already red for another reason (critical, past due), and still rings", () => {
    expect(nextRung(kase({ severity: "urgent" }), null, LADDER, at(30))).toMatchObject({ take: true, level: 1, ring: true });
    expect(nextRung(kase({ dueAt: "2026-12-03T10:05:00Z" }), run(), LADDER, at(30))).toMatchObject({ take: true, ring: true });
  });
});

describe("D-ORC117 — the truck's own dispatcher first, then the role", () => {
  const IDLING = ownerFirst([{ afterMin: 30, toRole: "dispatcher" }]);
  const atLevel1 = (o: Partial<LadderCase> = {}) => kase({ escalationLevel: 1, escalatedAt: new Date(at(30)).toISOString(), ...o });

  it("splits the first rung into the owner and the widening, same role and minutes; later rungs keep theirs", () => {
    expect(ownerFirst(LADDER)).toEqual([
      { afterMin: 30, toRole: "fleet_manager", audience: "owner" },
      { afterMin: 30, toRole: "fleet_manager", audience: "widen" },
      { afterMin: 120, toRole: "admin" },
    ]);
    expect(ownerFirst([])).toEqual([]);
  });

  it("tells the owner at the first rung's minutes, the owner only", () => {
    expect(nextRung(kase(), run(), IDLING, at(29))).toEqual({ take: false, why: "not_due" });
    expect(nextRung(kase(), run(), IDLING, at(30))).toMatchObject({ take: true, level: 1, audience: "owner", ring: true, answered: false });
  });

  it("widens to the role the first rung's minutes after the owner was told — not after first sight", () => {
    // The worker handed it over at minute 50: the owner is told at once, and the role 30 minutes after THAT.
    const handed = atLevel1({ escalatedAt: new Date(at(50)).toISOString() });
    const held = run({ state: "held", reason: "worker_escalated" });
    expect(nextRung(handed, held, IDLING, at(79))).toEqual({ take: false, why: "not_due" });
    expect(nextRung(handed, held, IDLING, at(80))).toMatchObject({ take: true, level: 2, toRole: "dispatcher", audience: "widen", ring: true });
  });

  it("does not widen once a person acted after the owner was told: the rung is taken, rung to nobody", () => {
    expect(nextRung(atLevel1({ actedSinceRung: true }), run(), IDLING, at(60))).toMatchObject({ take: true, level: 2, audience: "widen", answered: true, ring: false });
  });

  it("widens at once when the owner rung reached nobody (no own dispatcher, no login, or not signed in for 14 days)", () => {
    expect(nextRung(atLevel1({ actedSinceRung: true }), run(), IDLING, at(30), { pullForward: true })).toMatchObject({ take: true, level: 2, answered: false, ring: true });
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
    const shop = followUpAlertAudience("maintenance", "normal");
    // A dispatcher cannot view maintenance (SECTION_ACCESS), so the shop's desk is shut to them.
    expect(resolveAlertRecipients("follow_up_urgent", routes, members, escalationRelations("dispatcher", "normal", members), shop).size).toBe(0);
    const fm = resolveAlertRecipients("follow_up_urgent", routes, members, escalationRelations("fleet_manager", "normal", members), shop);
    expect([...fm.keys()]).toEqual(["fm"]);
    expect([...fm.get("fm")!]).toEqual(["bell"]);
  });

  it("each case's own desk is its audience: an urgent case reaches the on-call safety manager, a route case its dispatcher (ORC-K6b)", () => {
    const urgent = resolveAlertRecipients("follow_up_urgent", [], members, escalationRelations("fleet_manager", "urgent", members), followUpAlertAudience("maintenance", "urgent"));
    expect(Object.fromEntries([...urgent].map(([u, c]) => [u, [...c].sort()]))).toEqual({ fm: ["bell"], ad: ["bell", "sms"], sm: ["bell", "sms"] });
    const route = resolveAlertRecipients("follow_up_urgent", [], members, escalationRelations("dispatcher", "normal", members), followUpAlertAudience("route", "normal"));
    expect([...route.keys()]).toEqual(["disp"]);
    expect(followUpAlertAudience("safety", "urgent")).toEqual([{ section: "safety", surface: "safety.follow-ups" }]);
    expect(followUpAlertAudience("route", "urgent")[1]).toEqual({ section: "safety", surface: "safety.follow-ups", roles: ["safety_manager", "admin"] });
  });

  it("the on-call door is the on-call ROLES on the safety desk: a carrier's role route never tells another holder of it about a shop case", () => {
    // An auditor views every section, so holds the safety desk; a normal shop case is still his to read, an
    // urgent shop case reaches him through the shop's desk — but a recruiter given the safety desk alone is not on call.
    const withRecruiter: AlertMember[] = [...members, { userId: "rec", role: "recruiter", sections: { safety: "view" } }];
    const recruiterRoute = [{ recipientKind: "role" as const, recipientKey: "recruiter", channel: "bell" as const, enabled: true }];
    const got = resolveAlertRecipients("follow_up_urgent", recruiterRoute, withRecruiter, escalationRelations("fleet_manager", "urgent", withRecruiter), followUpAlertAudience("maintenance", "urgent"));
    expect([...got.keys()]).not.toContain("rec");
    // …and on the safety desk's own case, the same recruiter is told: it is his desk.
    const own = resolveAlertRecipients("follow_up_urgent", recruiterRoute, withRecruiter, escalationRelations("safety_manager", "urgent", withRecruiter), followUpAlertAudience("safety", "urgent"));
    expect([...own.keys()]).toContain("rec");
  });

  it("as a whole the alert is every desk's: the Settings card and My alerts include the safety manager and the dispatcher", () => {
    const def = alertDefinition("follow_up_urgent");
    expect(def.section).toBeNull();
    expect(alertRolesFor(def, {})).toEqual(expect.arrayContaining(["dispatcher", "safety_manager", "technician", "fleet_manager", "admin"]));
    expect(alertsForMember("follow_up_urgent", [], { userId: "sm", role: "safety_manager" }).whenMine.map((w) => w.relation)).toEqual(["truck_dispatcher", "escalation_role", "on_call"]);
  });

  it("a carrier can add a person on Settings › Notifications, and cannot switch the derived recipients off (mandatory)", () => {
    const added = resolveAlertRecipients("follow_up_urgent", [{ recipientKind: "user", recipientKey: "tech", channel: "email", enabled: true }], members, escalationRelations("fleet_manager", "normal", members));
    expect([...added.keys()].sort()).toEqual(["fm", "tech"]);
    const off = resolveAlertRecipients("follow_up_urgent", [{ recipientKind: "relation", recipientKey: "escalation_role", channel: "bell", enabled: false }], members, escalationRelations("fleet_manager", "normal", members));
    expect([...off.keys()]).toEqual(["fm"]);
  });

  it("is in the alert catalogue with every desk as its doors, and no role default (the rung decides)", () => {
    const def = alertDefinition("follow_up_urgent");
    expect(ALERT_CATALOGUE.map((a) => a.key)).toContain("follow_up_urgent");
    expect(def.doors?.map((d) => d.surface)).toEqual(["maintenance.follow-ups", "safety.follow-ups", "dispatch.route-follow-ups"]);
    expect(def.defaults.every((r) => r.recipientKind === "relation")).toBe(true);
  });

  it("one key per case and rung, so a rung rings each person once", () => {
    expect(escalationDedupeKey("c1", 2)).toBe("follow_up:c1:rung:2");
  });
});

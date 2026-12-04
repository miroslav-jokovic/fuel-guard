import { describe, expect, it } from "vitest";
import { canViewSection, canManageSection } from "./auth.js";
import type { UserRole } from "./constants.js";
import { USER_ROLES } from "./constants.js";
import { FOLLOW_UP_CATEGORIES } from "./followUpRules.js";
import { FOLLOW_UP_ON_CALL_ROLES } from "./followUpEscalation.js";
import {
  canSeeCase,
  caseAccess,
  deskCategories,
  IDLE_STOPS_DESK,
  deskView,
  escalationReachProblems,
  FOLLOW_UP_CATEGORY_SECTION,
  FOLLOW_UP_DESK_SECTIONS,
  FOLLOW_UP_DESK_SURFACES,
  FOLLOW_UP_ON_CALL_DESK,
  followUpAlertAudience,
  type CanReceiveCaseAlert,
  type DeskCaller,
  type FollowUpDeskSection,
  type ReachablePlaybook,
} from "./followUpDesks.js";
import { SURFACES } from "./surfaceCatalogue.js";
import { surfaceAllowed } from "./surfaces.js";
import * as playbookDeclarations from "./ops/playbooks/index.js";
import { ACTION_REGISTRY } from "./capabilities/index.js";
import { openCaseAction, openCaseRuleKey, playbookCaseLabel } from "./followUpCaseAction.js";
import { alertMemberCanReceive } from "./alertRouting.js";

/** The shipped default: the section matrix and the catalogue's own gate, no carrier's changes (D-SURF2). */
const canOpenDesk = (role: UserRole, desk: FollowUpDeskSection): boolean => {
  const s = SURFACES.find((x) => x.key === FOLLOW_UP_DESK_SURFACES[desk]);
  return !!s && surfaceAllowed(s, role, null, null);
};
/** The sender's own question, on the shipped matrix: may a member with this role receive the alert about this case? */
const canReceive: CanReceiveCaseAlert = (role, c) => followUpAlertAudience(c.category, c.severity).some((door) => alertMemberCanReceive({ userId: "u", role }, door));
const caller = (role: UserRole): DeskCaller => ({ role, holdsDesk: (d) => canOpenDesk(role, d), manages: (s) => canManageSection(role, s) });

/**
 * Every playbook declaration shared exports (ops/playbooks/index.ts) — read from the module, never listed here,
 * so a new playbook is checked the day it is declared.
 */
const DECLARED: ReachablePlaybook[] = (Object.values(playbookDeclarations) as unknown[]).filter(
  (v): v is ReachablePlaybook =>
    !!v && typeof v === "object" && "caseCategory" in v && "escalation" in v && Array.isArray((v as { escalation: unknown }).escalation) && "gate" in v,
);

describe("FOLLOW_UP_CATEGORY_SECTION — every category has one owning section and a desk (D-ORC41)", () => {
  it("maps each category as ruled, and idling cases are the dispatch desk's (D-ORC92)", () => {
    expect(FOLLOW_UP_CATEGORY_SECTION).toEqual({ maintenance: "maintenance", idling: "dispatch", safety: "safety", compliance: "safety", route: "dispatch" });
    expect(FOLLOW_UP_DESK_SECTIONS).toEqual(["maintenance", "safety", "dispatch"]);
    expect(deskCategories("maintenance")).toEqual(["maintenance"]);
    expect(deskCategories("safety")).toEqual(["safety", "compliance"]);
    expect(deskCategories("dispatch")).toEqual(["route", "idling"]);
    // The stops stay on the shop's desk (D-ORC92); the stops' route and the desk's tab both read this.
    expect(IDLE_STOPS_DESK).toBe("maintenance");
    expect(FOLLOW_UP_DESK_SECTIONS.flatMap(deskCategories).sort()).toEqual([...FOLLOW_UP_CATEGORIES].sort());
  });

  it("each desk's screen is in the catalogue, gated on the section that owns its categories", () => {
    for (const desk of FOLLOW_UP_DESK_SECTIONS) {
      const s = SURFACES.find((x) => x.key === FOLLOW_UP_DESK_SURFACES[desk]);
      expect(s, desk).toBeDefined();
      expect(s!.gate).toMatchObject({ kind: "section", section: desk });
    }
  });
});

describe("deskView / caseAccess — seeing needs the desk, acting needs manage on its section", () => {
  it("a safety manager sees the safety desk, acts on it, and is on call there; the shop desk stays closed to them", () => {
    const sm = caller("safety_manager");
    expect(deskView("safety", sm)).toEqual({ categories: ["safety", "compliance"], actsOn: ["safety", "compliance"], onCall: true });
    expect(deskView("maintenance", sm)).toEqual({ categories: [], actsOn: [], onCall: false });
  });

  it("an auditor reads every desk and acts on none; a technician works the shop desk alone, without idling cases, and is never on call", () => {
    const auditor = caseAccess(caller("auditor"));
    expect(auditor.categories.sort()).toEqual([...FOLLOW_UP_CATEGORIES].sort());
    expect(auditor.actsOn).toEqual([]);
    expect(auditor.onCallUrgent).toBe(false);
    expect(caseAccess(caller("technician"))).toEqual({ categories: ["maintenance"], actsOn: ["maintenance"], onCallUrgent: false });
  });

  it("an on-call safety manager may open an URGENT case of any desk, and only an urgent one", () => {
    const sm = caseAccess(caller("safety_manager"));
    expect(canSeeCase(sm, { category: "maintenance", severity: "urgent" })).toBe(true);
    expect(canSeeCase(sm, { category: "route", severity: "urgent" })).toBe(true);
    expect(canSeeCase(sm, { category: "maintenance", severity: "high" })).toBe(false);
    expect(sm.actsOn).not.toContain("maintenance");
    // A dispatcher is not on call (Q-ORC12): Route alone, urgent or not.
    const d = caseAccess(caller("dispatcher"));
    expect(canSeeCase(d, { category: "maintenance", severity: "urgent" })).toBe(false);
    expect(canSeeCase(d, { category: "route", severity: "normal" })).toBe(true);
  });
});

describe("escalation reachability — CI fails when an escalation would reach nobody (D-ORC41, Q-ORC19)", () => {
  it("finds the playbook declarations it checks", () => {
    expect(DECLARED.map((p) => p.key)).toContain("idling");
  });

  it("every declared rung names a role that can open the desk listing its category, and every on-call role can open the on-call desk", () => {
    expect(escalationReachProblems(DECLARED, canOpenDesk, canReceive)).toEqual([]);
  });

  it("every declared rung's role and every on-call role can RECEIVE the urgent alert for the desk that lists the case", () => {
    // A rung on each desk, so the check covers every desk even before a playbook declares one there.
    const everyDesk: ReachablePlaybook[] = [
      { key: "shop", caseCategory: "maintenance", escalation: [{ afterMin: 30, toRole: "fleet_manager" }, { afterMin: 60, toRole: "technician" }] },
      { key: "safe", caseCategory: "safety", escalation: [{ afterMin: 30, toRole: "safety_manager" }] },
      { key: "road", caseCategory: "route", escalation: [{ afterMin: 30, toRole: "dispatcher" }] },
    ];
    expect(escalationReachProblems([...DECLARED, ...everyDesk], canOpenDesk, canReceive)).toEqual([]);
    for (const category of FOLLOW_UP_CATEGORIES) for (const role of FOLLOW_UP_ON_CALL_ROLES) expect(canReceive(role, { category, severity: "urgent" }), `${role} ${category}`).toBe(true);
  });

  it("names a rung whose role cannot open its desk, and an on-call role that lost the on-call desk", () => {
    const bad: ReachablePlaybook = { key: "tires", caseCategory: "maintenance", escalation: [{ afterMin: 30, toRole: "fleet_manager" }, { afterMin: 60, toRole: "dispatcher" }] };
    expect(escalationReachProblems([bad], canOpenDesk, canReceive)).toEqual(["tires: rung 2 names dispatcher, who cannot open the maintenance desk that lists its maintenance cases"]);
    const noSafety = (role: UserRole, desk: FollowUpDeskSection) => !(role === "safety_manager" && desk === FOLLOW_UP_ON_CALL_DESK) && canOpenDesk(role, desk);
    expect(escalationReachProblems([], noSafety, canReceive)).toEqual(["on call: safety_manager cannot open the safety desk, where the urgent cases of every category are listed"]);
  });

  it("names a rung that opens its desk but would never be told, and an on-call role the alert drops — the defect of the maintenance-only audience", () => {
    // The audience before 2026-12-03: one section, maintenance, for every case.
    const maintenanceOnly: CanReceiveCaseAlert = (role) => alertMemberCanReceive({ userId: "u", role }, { section: "maintenance", surface: "maintenance.follow-ups" });
    const safe: ReachablePlaybook = { key: "hos", caseCategory: "safety", escalation: [{ afterMin: 15, toRole: "safety_manager" }] };
    const problems = escalationReachProblems([safe], canOpenDesk, maintenanceOnly);
    expect(problems).toContain("hos: rung 1 names safety_manager, who cannot receive the alert about its safety cases");
    expect(problems).toContain("on call: safety_manager cannot receive the alert about an urgent maintenance case");
  });

  it("the on-call roles are exactly the ones the section matrix lets view the on-call desk's section among Q-ORC12's list", () => {
    for (const role of FOLLOW_UP_ON_CALL_ROLES) expect(canViewSection(role, FOLLOW_UP_ON_CALL_DESK)).toBe(true);
    expect(USER_ROLES.filter((r) => canOpenDesk(r, "safety"))).toEqual(expect.arrayContaining([...FOLLOW_UP_ON_CALL_ROLES]));
  });
});

describe("followups.open_case — the capability a playbook opens its case through (D-ORC40)", () => {
  it("is in the registry: reversible, no approval, idempotency required", () => {
    expect(ACTION_REGISTRY["followups.open_case"]).toBe(openCaseAction);
    expect(openCaseAction).toMatchObject({ risk: "reversible", approval: "none", idempotency: "required", module: "followups" });
  });

  it("names the playbook's case play:<key>, and an engine case play:<key>:<kind>, so each kind dedupes on its own", () => {
    expect(openCaseRuleKey({ playbookKey: "idling", engineCase: null })).toBe("play:idling");
    expect(openCaseRuleKey({ playbookKey: "idling", engineCase: "limit_breach" })).toBe("play:idling:limit_breach");
    expect(playbookCaseLabel("play:idling")).toBe("Automatic check · idling");
    expect(playbookCaseLabel("play:low_fuel:limit_breach")).toBe("Automatic check · low fuel · limit breach");
    expect(playbookCaseLabel("alert:123")).toBeNull();
  });

  it("refuses an input it does not know, field by field", () => {
    const ok = {
      playbookKey: "idling", category: "idling", severity: "normal", subjectKind: "truck", subjectKey: "s-765", subjectName: "765",
      source: { kind: "idle_episode", id: "ep-1" }, runId: null, at: "2026-12-03T15:00:00Z", windowDays: 3,
    };
    expect(openCaseAction.input.safeParse(ok).success).toBe(true);
    expect(openCaseAction.input.safeParse({ ...ok, category: "fuel" }).success).toBe(false);
    expect(openCaseAction.input.safeParse({ ...ok, playbookKey: "Idling!" }).success).toBe(false);
    expect(openCaseAction.input.safeParse({ ...ok, policy: "policy:admin" }).success).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import {
  briefingAutomationsWindow,
  briefingDue,
  briefingShadowDaysWindow,
  briefingFacts,
  briefingPeriod,
  briefingViewFor,
  briefingViewSignature,
  proseQuotesOnlyFacts,
  type BriefingOrgFigures,
} from "./briefings.js";
import { renderBriefingEmail } from "./briefingEmail.js";
import { alertDefinition, resolveAlertRecipients, type AlertMember } from "./alertRouting.js";
import type { FleetIdleVerdict } from "./idleBreakdown.js";
import { briefingViewSchema, type BriefingRecord } from "./briefingsContract.js";

/**
 * ORC-R1 — the pure half of the operations briefing: which days, what each reader may see, and that the
 * prose quotes nothing that is not a figure.
 */

const verdict = (over: Partial<FleetIdleVerdict> = {}): FleetIdleVerdict =>
  ({
    engineOnH: 900, driveH: 600, idleH: 412.3, offH: 0, drivePct: 66, idlePct: 31, avoidableH: 120.5, avoidableUsd: 8210.55,
    reducibleH: 200, reducibleUsd: 12000, reducibleTrucks: 40, confidentTrucks: 151, totalTrucks: 195, rangeDays: 1, thinTrucks: 44,
    throughDay: "2026-12-01", avoidablePricing: { pricedDays: 1, unpricedDays: 0 }, reduciblePricing: { pricedDays: 1, unpricedDays: 0 },
    ...over,
  }) as FleetIdleVerdict;

const FIGURES: BriefingOrgFigures = {
  idle: { current: verdict(), previous: verdict({ idleH: 380.1, avoidableH: 99.9, avoidableUsd: 7001.2 }) },
  fuelProblemsByRole: {
    admin: { open: 23, recoveredThisQuarter: 1450, quarterFrom: "2026-10-01" },
    fleet_manager: { open: 21, recoveredThisQuarter: 1450, quarterFrom: "2026-10-01" },
    dispatcher: { open: 9, recoveredThisQuarter: null, quarterFrom: "2026-10-01" },
  },
  followUpsOpen: { maintenance: 12, safety: 3, compliance: 0, route: 5, idling: 0 },
  connectors: [
    { id: "stats", label: "Vehicle stats", state: "fresh", ageMinutes: 4, targetMinutes: 60, targetSource: "ruling", needsAttention: false, lead: "Vehicle stats are current." },
    { id: "identity", label: "Vehicles and drivers", state: "late", ageMinutes: 1600, targetMinutes: 1440, targetSource: "ruling", needsAttention: true, lead: "Vehicles and drivers last arrived 26 hours ago." },
  ],
  onCallWithoutNumber: [],
  idleTrucks: [
    { unit: "812", drivers: ["Ana Road"], idleH: 12.34, avoidableH: 6.04, avoidableUsd: 31.6, idlePct: 61.2, judged: true },
    { unit: "790", drivers: [], idleH: 4.2, avoidableH: 0, avoidableUsd: 0, idlePct: 30, judged: false },
    { unit: "701", drivers: ["Bo Lane"], idleH: 0.4, avoidableH: 0.1, avoidableUsd: 1, idlePct: 5, judged: true },
    { unit: "702", drivers: ["Cy Moss"], idleH: 0, avoidableH: 0, avoidableUsd: 0, idlePct: 0, judged: true },
  ],
  tires: {
    trucks: 1,
    trailers: 1,
    stillOn: 1,
    rows: [
      { kind: "trailer", unit: "R535973", truck: "812", driver: "Ana Road", episodes: 3, hoursOn: 2.5, stillOn: true },
      { kind: "truck", unit: "764", truck: null, driver: "Dee Hill", episodes: 1, hoursOn: null, stillOn: false },
    ],
  },
  automations: { from: "2026-11-25", to: "2026-12-01", workers: [] },
  shadow: { from: "2026-12-01", to: "2026-12-01", workers: [] },
};

const member = (role: AlertMember["role"], over: Partial<AlertMember> = {}): AlertMember => ({ userId: `u-${role}`, role, ...over });

describe("briefingPeriod — the carrier's calendar", () => {
  it("daily is yesterday, with the day before it", () => {
    expect(briefingPeriod("daily", "2026-12-02")).toMatchObject({ from: "2026-12-01", to: "2026-12-01", previous: { from: "2026-11-30", to: "2026-11-30" }, label: "Tuesday 12/01/2026" });
  });

  it("weekly is the last whole Monday-to-Sunday week, on any day it is asked", () => {
    for (const today of ["2026-11-30", "2026-12-02", "2026-12-06"]) {
      expect(briefingPeriod("weekly", today), today).toMatchObject({ from: "2026-11-23", to: "2026-11-29", previous: { from: "2026-11-16", to: "2026-11-22" } });
    }
    expect(briefingPeriod("weekly", "2026-11-30").label).toBe("Week of 11/23/2026 – 11/29/2026");
  });
});

describe("briefingDue — 07:00 to 11:59, the weekly on Mondays (Q-ORC11)", () => {
  it("is due from 7 through 11 and not outside", () => {
    expect(briefingDue("daily", { hour: 6 }, "2026-12-02")).toBe(false);
    expect(briefingDue("daily", { hour: 7 }, "2026-12-02")).toBe(true);
    expect(briefingDue("daily", { hour: 11 }, "2026-12-02")).toBe(true);
    expect(briefingDue("daily", { hour: 12 }, "2026-12-02")).toBe(false);
  });

  it("sends the weekly only on Monday", () => {
    expect(briefingDue("weekly", { hour: 7 }, "2026-11-30")).toBe(true);
    expect(briefingDue("weekly", { hour: 7 }, "2026-12-01")).toBe(false);
  });
});

describe("briefingViewFor — what one reader's own sign-in may see", () => {
  it("copies the page figures for an admin, dollars included", () => {
    const v = briefingViewFor(member("admin"), FIGURES);
    expect(v.idle).toMatchObject({ idleHours: 412.3, avoidableHours: 120.5, avoidableUsd: 8211, trucksJudged: 151, trucksTotal: 195, previous: { idleHours: 380.1, avoidableUsd: 7001 } });
    expect(v.fuelProblems).toEqual({ open: 23, recoveredThisQuarter: 1450, quarterFrom: "2026-10-01" });
    expect(v.followUps).toEqual({ total: 20, byCategory: { maintenance: 12, safety: 3, compliance: 0, route: 5, idling: 0 } });
    expect(v.connectors.needingAttention).toBe(1);
  });

  it("shows no dollars to a reader who cannot view accounting — hours and counts stay (Q-LM-F1)", () => {
    const v = briefingViewFor(member("fleet_manager", { sections: { accounting: "none" } }), FIGURES);
    expect(v.idle?.avoidableUsd).toBeNull();
    expect(v.idle?.previous?.avoidableUsd).toBeNull();
    expect(v.idle?.idleHours).toBe(412.3);
    expect(v.fuelProblems?.recoveredThisQuarter).toBeNull();
    expect(v.fuelProblems?.open).toBe(21);
  });

  it("leaves out a block whose page the reader cannot open, rather than showing a zero", () => {
    const v = briefingViewFor(member("fleet_manager", { sections: { maintenance: "none", safety: "none" } }), FIGURES);
    expect(v.followUps).toBeNull();
    expect(v.idle).toBeNull();
    expect(briefingFacts(briefingPeriod("daily", "2026-12-02"), v).join(" ")).not.toMatch(/Follow-ups|Idling/);
  });

  it("says 'no idle data' when the Idling page would, never 0 h", () => {
    const v = briefingViewFor(member("admin"), { ...FIGURES, idle: { current: null, previous: null } });
    expect(v.idle?.noData).toBe(true);
    expect(briefingFacts(briefingPeriod("daily", "2026-12-02"), v).find((f) => f.startsWith("Idling"))).toBe("Idling: no idle data for that day.");
  });

  it("gives two readers shown the same figures the same signature, and different figures different ones", () => {
    const a = briefingViewSignature(briefingViewFor(member("admin"), FIGURES));
    expect(briefingViewSignature(briefingViewFor({ ...member("admin"), userId: "other" }, FIGURES))).toBe(a);
    expect(briefingViewSignature(briefingViewFor(member("fleet_manager", { sections: { accounting: "none" } }), FIGURES))).not.toBe(a);
  });
});

describe("briefingFacts and proseQuotesOnlyFacts — prose around the figures, never new ones", () => {
  const facts = briefingFacts(briefingPeriod("daily", "2026-12-02"), briefingViewFor(member("admin"), FIGURES));

  it("states each figure once, in words a page uses", () => {
    expect(facts).toEqual([
      "Period: Tuesday 12/01/2026.",
      "Idling: 412.3 h idle, of which 120.5 h avoidable, $8,211, on 151 of 195 trucks judged.",
      "Idling the day before: 380.1 h idle, 99.9 h avoidable, $7,001.",
      "Trucks that idled: 3; 2 of them for 1.0 h or more.",
      "Most idle: truck 812 (Ana Road) 12.3 h; truck 790 (driver not known) 4.2 h.",
      "Tire pressure: 1 truck with a low tire pressure alert and 1 trailer with the tire lamp on. 1 still on now.",
      "Fuel problems: 23 open. $1,450 recovered since 10/01/2026.",
      "Follow-ups: 20 open (12 maintenance, 3 safety, 5 route).",
      "Samsara data feeds: 1 need attention — Vehicles and drivers last arrived 26 hours ago.",
    ]);
  });

  it("accepts prose that copies the facts' numbers", () => {
    expect(proseQuotesOnlyFacts(["Idling rose to 412.3 h, with $8,211 avoidable. 20 follow-ups are open."], facts)).toBe(true);
  });

  it("refuses a number the model worked out — a difference, a percentage, a rounding", () => {
    expect(proseQuotesOnlyFacts(["Idle hours rose by 32.2 h."], facts)).toBe(false);
    expect(proseQuotesOnlyFacts(["Avoidable idle was 29% of idle."], facts)).toBe(false);
    expect(proseQuotesOnlyFacts(["About 412 hours idle."], facts)).toBe(false);
  });
});

describe("the on-call people an urgent text cannot reach (Q-ORC21)", () => {
  const withGap: BriefingOrgFigures = { ...FIGURES, onCallWithoutNumber: ["Ada Admin", "Sam Safety"] };
  const period = briefingPeriod("daily", "2026-12-02");

  it("names them, every day until each confirms, to a reader who can open Settings › Notifications", () => {
    const view = briefingViewFor(member("admin"), withGap);
    expect(view.onCallWithoutNumber).toEqual(["Ada Admin", "Sam Safety"]);
    expect(briefingFacts(period, view).at(-1)).toBe(
      "On call without a confirmed mobile number, so urgent texts cannot reach them: Ada Admin, Sam Safety. Send each a confirmation code from Settings › Notifications.",
    );
  });

  it("says nothing of it to a reader who cannot open Settings › Notifications, or when everybody on call can be texted", () => {
    expect(briefingViewFor(member("dispatcher"), withGap).onCallWithoutNumber).toBeNull();
    expect(briefingFacts(period, briefingViewFor(member("admin"), FIGURES)).some((f) => f.startsWith("On call"))).toBe(false);
  });
});

describe("the AI workers' week in the email (D-ORC58, ORC-R5)", () => {
  const IDLING = { key: "idling", label: "Idling", position: "shadow" as const, closedAlone: 12, closedLegit: 3, escalated: 2, reopened: 1, fallbackTurns: 1, aiCostUsd: 4.2137 };
  const withWorker: BriefingOrgFigures = { ...FIGURES, automations: { from: "2026-11-25", to: "2026-12-01", workers: [IDLING] } };
  const period = briefingPeriod("daily", "2026-12-02");

  it("covers the seven carrier days ending on the period's last day, for the daily and the weekly alike", () => {
    expect(briefingAutomationsWindow(period)).toEqual({ from: "2026-11-25", to: "2026-12-01" });
    expect(briefingAutomationsWindow(briefingPeriod("weekly", "2026-11-30"))).toEqual({ from: "2026-11-23", to: "2026-11-29" });
  });

  it("states the six figures in one sentence per worker, with its switch position and the cost to the cent", () => {
    const view = briefingViewFor(member("admin"), withWorker);
    expect(view.automations?.workers[0]?.aiCostUsd).toBe(4.21);
    expect(briefingFacts(period, view)).toContain(
      "Idling worker (in Shadow, sending nothing), 11/25/2026 – 12/01/2026: 12 problems closed on its own, 3 closed as needing no action, 2 escalated to a person, 1 reopened within 24 hours, 1 turn decided by the fixed rule instead of the AI, AI cost $4.21.",
    );
  });

  it("goes only to a reader who can open Settings › Automations — the admin, who switches the workers", () => {
    for (const role of ["fleet_manager", "dispatcher", "safety_manager"] as const) expect(briefingViewFor(member(role), withWorker).automations, role).toBeNull();
    expect(briefingFacts(period, briefingViewFor(member("fleet_manager"), withWorker)).join(" ")).not.toContain("worker");
  });

  it("says nothing when the runner has no worker", () => {
    expect(briefingViewFor(member("admin"), FIGURES).automations).toBeNull();
  });

  it("links Settings › Automations beside the figures it sent", () => {
    const view = briefingViewFor(member("admin"), withWorker);
    const record: BriefingRecord = {
      version: 1, kind: "daily", period: { from: "2026-12-01", to: "2026-12-01", label: "Tuesday 12/01/2026" }, view, facts: briefingFacts(period, view), paragraphs: ["x"],
      prose: { source: "template", promptVersion: "v", model: null, inputHash: null, requestId: null, inputTokens: null, outputTokens: null, fallbackReason: null }, generatedAt: "2026-12-02T13:00:00Z",
    };
    expect(renderBriefingEmail(record, "https://app.example.com", "/operations/briefings").text).toContain("Automations: https://app.example.com/settings/operations");
  });

  it("reads a briefing stored before the block existed as having none", () => {
    const { automations: _gone, ...old } = briefingViewFor(member("admin"), FIGURES);
    expect(briefingViewSchema.parse(old).automations).toBeNull();
  });
});

describe("the Shadow comparison in the email (ORC-I2, D-ORC59 (2), D-ORC111)", () => {
  const SHADOW: BriefingOrgFigures["shadow"]["workers"][number] = { key: "idling", label: "Idling", comparison: { agreed: 14, workerOnly: 3, ruleOnly: 2, wrongFacts: null, dangerousMisses: null }, fallbackTurns: 1, aiCostUsd: 0.8449, shadowDays: null };
  const daily = briefingPeriod("daily", "2026-12-10");
  const withShadow = (w: Partial<typeof SHADOW> = {}): BriefingOrgFigures => ({ ...FIGURES, shadow: { from: "2026-12-09", to: "2026-12-09", workers: [{ ...SHADOW, ...w }] } });

  it("Q14: the road worker counts cases against a person, with its dangerous misses beside them — bar zero, nothing when unset", () => {
    const repairs = (dangerousMisses: number | null) => briefingFacts(daily, briefingViewFor(member("admin"), withShadow({ key: "repairs", label: "Road repairs", comparison: { agreed: 3, workerOnly: 1, ruleOnly: 2, wrongFacts: null, dangerousMisses } })));
    expect(repairs(0).join(" ")).toContain("3 cases where it and a person decided alike, 1 case where only it would have acted, 2 cases where only a person acted; dangerous misses: 0 (clean); ");
    expect(repairs(1).join(" ")).toContain("only a person acted; dangerous misses: 1; ");
    expect(repairs(null).join(" ")).not.toContain("dangerous misses");
    expect(repairs(null).join(" ")).not.toContain("stops");
    expect(briefingFacts(daily, briefingViewFor(member("admin"), withShadow({ comparison: null }))).join(" ")).toContain("no comparison with the old rule yet");
  });

  it("says, per stop, where the worker and the old rule agreed and where only one acted, with its fallbacks and cost", () => {
    expect(briefingFacts(daily, briefingViewFor(member("admin"), withShadow()))).toContain(
      "Idling worker in Shadow, 12/09/2026: 14 stops where it and the old rule decided alike, 3 stops where only it would have acted, 2 stops where only the old rule acted; 1 turn decided by the fixed rule instead of the AI, AI cost $0.84.",
    );
  });

  it("says there is no comparison yet, never zeros, while the worker has no comparison reader", () => {
    const facts = briefingFacts(daily, briefingViewFor(member("admin"), withShadow({ comparison: null }))).join(" ");
    expect(facts).toContain("Idling worker in Shadow, 12/09/2026: no comparison with the old rule yet; 1 turn decided");
    expect(facts).not.toContain("0 stops");
  });

  it("the weekly line counts the Shadow days against the 3 needed before On, and says when they are done", () => {
    const weekly = briefingPeriod("weekly", "2026-12-14");
    expect(briefingShadowDaysWindow(weekly)).toEqual({ from: "2026-11-16", to: "2026-12-13" });
    const week = (shadowDays: { counted: number; since: string | null; wrongFactOn: string | null }) => ({ ...FIGURES, shadow: { from: "2026-12-07", to: "2026-12-13", workers: [{ ...SHADOW, shadowDays }] } });
    const line = (sd: { counted: number; since: string | null; wrongFactOn?: string | null }) => briefingFacts(weekly, briefingViewFor(member("admin"), week({ wrongFactOn: null, ...sd })));
    expect(line({ counted: 2, since: "2026-12-05" })).toContain("Idling worker: 2 days in Shadow on production since the release of 12/05/2026, of the 3 needed before it may be switched On.");
    expect(line({ counted: 4, since: "2026-12-05" })).toContain("Idling worker: 4 days in Shadow on production since the release of 12/05/2026, so the 3 days needed before it may be switched On are done.");
    expect(line({ counted: 0, since: null })).toContain(
      "Idling worker: its Shadow days are not counted yet, because no release is named as the one that put it in Shadow; 3 are needed before it may be switched On.",
    );
    expect(briefingFacts(daily, briefingViewFor(member("admin"), withShadow())).join(" ")).not.toContain("days in Shadow");
  });

  it("says the wrong facts beside the comparison — 0 is clean — and nothing while the reader does not check them (D-ORC118)", () => {
    const facts = (wrongFacts: number | null) => briefingFacts(daily, briefingViewFor(member("admin"), withShadow({ comparison: { ...SHADOW.comparison!, wrongFacts } })));
    expect(facts(0).join(" ")).toContain("2 stops where only the old rule acted; wrong facts: 0 (clean); 1 turn decided by the fixed rule");
    expect(facts(4).join(" ")).toContain("2 stops where only the old rule acted; wrong facts: 4; 1 turn decided by the fixed rule");
    expect(facts(null).join(" ")).toContain("2 stops where only the old rule acted; 1 turn decided by the fixed rule");
    expect(facts(null).join(" ")).not.toContain("wrong facts");
    // The number is a fact the prose may quote.
    expect(proseQuotesOnlyFacts(["The idling worker had 4 wrong facts."], facts(4))).toBe(true);
  });

  it("the weekly line says the Shadow day count restarted, naming the day of the wrong fact, and counts from the fix's release (D-ORC118)", () => {
    const weekly = briefingPeriod("weekly", "2026-12-14");
    const view = briefingViewFor(member("admin"), { ...FIGURES, shadow: { from: "2026-12-07", to: "2026-12-13", workers: [{ ...SHADOW, shadowDays: { counted: 0, since: "2026-12-05", wrongFactOn: "2026-12-05" } }] } });
    const facts = briefingFacts(weekly, view).join(" ");
    expect(facts).toContain("Idling worker: Shadow day count restarted — wrong fact on 12/05/2026; it counts again from the release that fixes it, 3 days needed before it may be switched On.");
    expect(facts).not.toContain("days in Shadow on production");
  });

  it("goes only to the readers of Settings › Automations, and the cost only to one who sees money", () => {
    for (const role of ["fleet_manager", "dispatcher", "safety_manager"] as const) expect(briefingViewFor(member(role), withShadow()).shadow, role).toBeNull();
    expect(briefingViewFor(member("admin"), FIGURES).shadow).toBeNull();
  });

  it("reads a briefing stored before the block existed as having none", () => {
    const { shadow: _gone, ...old } = briefingViewFor(member("admin"), withShadow());
    expect(briefingViewSchema.parse(old).shadow).toBeNull();
  });

  it("every number in the comparison is a fact the prose may quote", () => {
    const facts = briefingFacts(daily, briefingViewFor(member("admin"), withShadow()));
    expect(proseQuotesOnlyFacts(["The idling worker agreed with the old rule on 14 stops and acted alone on 3."], facts)).toBe(true);
  });
});

describe("the briefing alerts — routed, not listed", () => {
  it("defaults the daily to admins and fleet managers by email, readers decided by the routing alone (ORC-W0)", () => {
    const members: AlertMember[] = [member("admin"), member("fleet_manager"), member("dispatcher"), member("safety_manager")];
    const out = resolveAlertRecipients("ops_briefing_daily", [], members, {});
    expect([...out.keys()].sort()).toEqual(["u-admin", "u-fleet_manager"]);
    expect([...out.get("u-admin")!]).toEqual(["email"]);
    // The Briefings page left the product (D-ORC57), so its grant no longer picks the email's readers.
    expect(alertDefinition("ops_briefing_daily").surface).toBeUndefined();
  });

  it("lets the carrier name the owner on the weekly and switch the role off (Q-ORC11)", () => {
    const members: AlertMember[] = [member("admin"), { userId: "owner", role: "admin" }, { userId: "miki", role: "admin" }];
    const saved = [
      { recipientKind: "role" as const, recipientKey: "admin", channel: "email" as const, enabled: false },
      { recipientKind: "user" as const, recipientKey: "owner", channel: "email" as const, enabled: true },
      { recipientKind: "user" as const, recipientKey: "miki", channel: "email" as const, enabled: true },
    ];
    expect([...resolveAlertRecipients("ops_briefing_weekly", saved, members, {}).keys()].sort()).toEqual(["miki", "owner"]);
  });
});

describe("renderBriefingEmail", () => {
  const view = briefingViewFor(member("fleet_manager", { sections: { maintenance: "none" } }), FIGURES);
  const record: BriefingRecord = {
    version: 1, kind: "daily", period: { from: "2026-12-01", to: "2026-12-01", label: "Tuesday 12/01/2026" }, view,
    facts: briefingFacts(briefingPeriod("daily", "2026-12-02"), view), paragraphs: ["Idling <rose> a little."],
    prose: { source: "model", promptVersion: "v", model: "m", inputHash: null, requestId: null, inputTokens: null, outputTokens: null, fallbackReason: null },
    generatedAt: "2026-12-02T13:00:00Z",
  };
  const email = renderBriefingEmail(record, "https://app.example.com/", "/operations/briefings");

  it("links only the pages the reader was shown figures from, and the Briefings page", () => {
    expect(email.text).toContain("Idling: https://app.example.com/idling");
    expect(email.text).toContain("Fuel problems: https://app.example.com/fuel-problems");
    expect(email.text).not.toContain("/shop/follow-ups");
    expect(email.text).toContain("Past briefings: https://app.example.com/operations/briefings");
  });

  it("escapes the prose in the HTML and names the period in the subject", () => {
    expect(email.html).toContain("Idling &lt;rose&gt; a little.");
    expect(email.subject).toBe("Daily operations briefing — Tuesday 12/01/2026");
  });
});

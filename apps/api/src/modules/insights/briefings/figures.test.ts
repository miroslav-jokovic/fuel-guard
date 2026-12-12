import { beforeEach, describe, expect, it, vi } from "vitest";
import { FOLLOW_UP_CATEGORIES, briefingFacts, briefingPeriod, briefingViewFor, samsaraFeedPulse, type FleetIdleVerdict } from "@silvicom/shared";
import { loadEnv } from "../../../env.js";

/**
 * ORC-R1 / D-AIN4 — "a briefing figure must equal the page figure".
 *
 * Each page's figure is mocked at its ONE reader (the function its route serves it from), and the test
 * asserts two things: the briefing asks that reader the page's own question (same days, same role, every
 * category), and what reaches the email is that reader's answer, unchanged. A briefing that recomputed a
 * figure — summed rollup rows itself, counted `follow_ups` with its own filter — would have to stop
 * calling these readers, and these tests would fail.
 */
const readers = vi.hoisted(() => ({
  readFleetIdleVerdict: vi.fn(),
  readIdleTruckBoard: vi.fn(),
  readBriefingTires: vi.fn(),
  readFindingsSummary: vi.fn(),
  countOpenByCategory: vi.fn(),
  readSamsaraFeedHealth: vi.fn(),
  readOnCallTextGaps: vi.fn(),
  readWorkerWeeks: vi.fn(),
  readShadowCount: vi.fn(),
}));
vi.mock("../../idle/index.js", () => ({ readFleetIdleVerdict: readers.readFleetIdleVerdict, readIdleTruckBoard: readers.readIdleTruckBoard }));
vi.mock("./tireFigures.js", () => ({ readBriefingTires: readers.readBriefingTires }));
vi.mock("../../fuel-spend/index.js", () => ({ readFindingsSummary: readers.readFindingsSummary }));
vi.mock("../../followups/index.js", () => ({ countOpenByCategory: readers.countOpenByCategory }));
vi.mock("../../samsara/index.js", () => ({ readSamsaraFeedHealth: readers.readSamsaraFeedHealth }));
vi.mock("../../messaging/index.js", () => ({ readOnCallTextGaps: readers.readOnCallTextGaps }));
vi.mock("../../ops/index.js", () => ({ readWorkerWeeks: readers.readWorkerWeeks, readShadowCount: readers.readShadowCount }));
vi.mock("../../org/index.js", () => ({ orgTimezone: async () => "America/Chicago" }));
const { readBriefingFigures, BriefingFiguresError } = await import("./figures.js");

const env = loadEnv({ NODE_ENV: "test", SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64") } as NodeJS.ProcessEnv);
const admin = {} as never;
const ORG = "org-1";
const NOW = new Date("2026-12-02T13:05:00Z");
const period = briefingPeriod("daily", "2026-12-02");

const IDLE_PAGE = { idleH: 412.3, avoidableH: 120.5, avoidableUsd: 8210, confidentTrucks: 151, totalTrucks: 195, throughDay: "2026-12-01" } as FleetIdleVerdict;
const IDLE_BEFORE = { idleH: 380.1, avoidableH: 99.9, avoidableUsd: 7001, confidentTrucks: 150, totalTrucks: 195, throughDay: "2026-11-30" } as FleetIdleVerdict;
const TRUCK_812 = { vehicleId: "v-812", unit: "812", idleH: 12.3, avoidableH: 6.1, avoidableUsd: 31, idlePct: 61.2, confident: true };
const TIRES = { trucks: 1, trailers: 0, stillOn: 0, rows: [{ kind: "truck", unit: "764", truck: null, driver: "Dee Hill", episodes: 1, hoursOn: null, stillOn: false }] };
const WEEK = { mode: "watch", closedAlone: 12, closedLegit: 3, escalated: 2, reopened: 1, fallbackTurns: 1, aiCostMicroUsd: 4_210_000 };
const IDLING = [{ key: "idling", label: "Idling" }];
/** The idling worker with the release that put it in Shadow named (opsRegistry.ts OPS_SHADOW_COUNTS_FROM). */
const IDLING_SINCE = [{ key: "idling", label: "Idling", shadowSince: "2026-11-03T12:17:31.926Z" }];
const FEEDS = [
  { id: "stats", label: "Vehicle stats", what: "", cadenceMs: 0, targetMs: 0, targetSource: "ruling", lastSuccessAt: null, ageMinutes: 4, targetMinutes: 60, cadenceMinutes: 1, lastError: "secret vendor text", state: "fresh", targetUnreachable: false, alertable: true, needsAttention: false, lead: "Vehicle stats are current." },
];

beforeEach(() => {
  for (const fn of Object.values(readers)) fn.mockReset();
  readers.readFleetIdleVerdict.mockResolvedValue(IDLE_BEFORE);
  readers.readIdleTruckBoard.mockResolvedValue({ fleet: IDLE_PAGE, trucks: [TRUCK_812], driversByVehicle: new Map([["v-812", ["Ana Road"]]]) });
  readers.readBriefingTires.mockResolvedValue(TIRES);
  readers.readFindingsSummary.mockImplementation(async (_a: unknown, _o: string, role: string) => ({ open: role === "admin" ? 23 : 21, recoveredThisQuarter: 1450, quarterFrom: "2026-10-01", oldestOpenOn: null }));
  readers.countOpenByCategory.mockResolvedValue({ maintenance: 12, safety: 3, compliance: 0, route: 5 });
  readers.readSamsaraFeedHealth.mockResolvedValue({ feeds: FEEDS, alerting: [], error: null });
  readers.readWorkerWeeks.mockResolvedValue(new Map([["idling", WEEK]]));
  readers.readShadowCount.mockResolvedValue({ counted: 2, since: "2026-11-03", wrongFactOn: null });
  readers.readOnCallTextGaps.mockResolvedValue([{ userId: "u-sam", name: "Sam Safety", role: "safety_manager", reason: "no_number", codeTo: null }]);
});

describe("readBriefingFigures — each figure is its page's reader, asked the page's question", () => {
  it("asks the Idling page's verdict for the period and the window before it", async () => {
    await readBriefingFigures(admin, env, ORG, period, ["admin"], NOW);
    expect(readers.readIdleTruckBoard).toHaveBeenCalledWith(admin, ORG, "2026-12-01", "2026-12-01");
    expect(readers.readFleetIdleVerdict).toHaveBeenCalledWith(admin, ORG, "2026-11-30", "2026-11-30");
  });

  it("lists the Trucks tab's rows with the drivers their idle was attributed to, from the same read as the headline", async () => {
    const f = await readBriefingFigures(admin, env, ORG, period, ["admin"], NOW);
    expect(f.idle.current).toBe(IDLE_PAGE);
    expect(f.idleTrucks).toEqual([{ unit: "812", drivers: ["Ana Road"], idleH: 12.3, avoidableH: 6.1, avoidableUsd: 31, idlePct: 61.2, judged: true }]);
  });

  it("reads the tire list for the briefing's days", async () => {
    const f = await readBriefingFigures(admin, env, ORG, period, ["admin"], NOW);
    expect(readers.readBriefingTires).toHaveBeenCalledWith(admin, ORG, period, NOW);
    expect(f.tires).toBe(TIRES);
  });

  it("asks Fuel problems' summary once per recipient ROLE, as its route answers per role", async () => {
    const f = await readBriefingFigures(admin, env, ORG, period, ["admin", "fleet_manager", "admin"], NOW);
    expect(readers.readFindingsSummary).toHaveBeenCalledTimes(2);
    expect(readers.readFindingsSummary).toHaveBeenCalledWith(admin, ORG, "admin", NOW);
    expect(readers.readFindingsSummary).toHaveBeenCalledWith(admin, ORG, "fleet_manager", NOW);
    expect(f.fuelProblemsByRole.admin?.open).toBe(23);
    expect(f.fuelProblemsByRole.fleet_manager?.open).toBe(21);
  });

  it("asks the desk's badge counts over every category, and the feed pulse without the vendor's error text", async () => {
    const f = await readBriefingFigures(admin, env, ORG, period, ["admin"], NOW);
    // Every category the desk has, read from the contract (ORC-C4 added `idling`), never a copied list.
    expect(readers.countOpenByCategory).toHaveBeenCalledWith(admin, ORG, [...FOLLOW_UP_CATEGORIES]);
    expect(f.connectors).toEqual(samsaraFeedPulse(FEEDS as never));
    expect(JSON.stringify(f.connectors)).not.toContain("secret vendor text");
  });

  it("names the on-call people Settings › Notifications lists, from its own reader (Q-ORC21)", async () => {
    const f = await readBriefingFigures(admin, env, ORG, period, ["admin"], NOW);
    expect(readers.readOnCallTextGaps).toHaveBeenCalledWith(admin, ORG);
    expect(f.onCallWithoutNumber).toEqual(["Sam Safety"]);
  });

  it("reads D-ORC58's figures for the runner's workers over the seven carrier days to the period's last day (ORC-R5)", async () => {
    const f = await readBriefingFigures(admin, env, ORG, period, ["admin"], NOW, IDLING);
    // 11/25 00:00 to 12/02 00:00 in Chicago (CST, UTC−6): the window is the carrier's days, never UTC's.
    expect(readers.readWorkerWeeks).toHaveBeenCalledWith(admin, ORG, ["idling"], "2026-11-25T06:00:00.000Z", "2026-12-02T06:00:00.000Z");
    expect(f.automations).toEqual({
      from: "2026-11-25",
      to: "2026-12-01",
      workers: [{ key: "idling", label: "Idling", position: "shadow", closedAlone: 12, closedLegit: 3, escalated: 2, reopened: 1, fallbackTurns: 1, aiCostUsd: 4.21 }],
    });
  });

  it("copies a Shadow worker's own comparison for the period, with its fallbacks and AI cost from the same reader (ORC-I2)", async () => {
    const compare = vi.fn(async () => ({ agreed: 9, workerOnly: 2, ruleOnly: 1 }));
    const f = await readBriefingFigures(admin, env, ORG, period, ["admin"], NOW, [{ ...IDLING[0]!, compare }]);
    // The daily period is yesterday, 12/01, in Chicago: the comparison and the fallbacks read the same instants.
    expect(compare).toHaveBeenCalledWith(ORG, "2026-12-01T06:00:00.000Z", "2026-12-02T06:00:00.000Z");
    expect(readers.readWorkerWeeks).toHaveBeenCalledWith(admin, ORG, ["idling"], "2026-12-01T06:00:00.000Z", "2026-12-02T06:00:00.000Z");
    expect(f.shadow).toEqual({ from: "2026-12-01", to: "2026-12-01", workers: [{ key: "idling", label: "Idling", comparison: { agreed: 9, workerOnly: 2, ruleOnly: 1, wrongFacts: null, dangerousMisses: null }, fallbackTurns: 1, aiCostUsd: 4.21, shadowDays: null }] });
    expect(readers.readShadowCount).not.toHaveBeenCalled(); // the day count is the weekly line
  });

  it("the weekly briefing counts the Shadow days from the worker's named release, over the four weeks to its Sunday, and a worker without a reader has no comparison", async () => {
    const f = await readBriefingFigures(admin, env, ORG, briefingPeriod("weekly", "2026-11-30"), ["admin"], NOW, IDLING_SINCE);
    expect(readers.readShadowCount).toHaveBeenCalledWith(admin, ORG, "idling", "2026-11-02", "2026-11-29", "America/Chicago", "2026-11-03T12:17:31.926Z", undefined);
    expect(f.shadow.workers).toEqual([{ key: "idling", label: "Idling", comparison: null, fallbackTurns: 1, aiCostUsd: 4.21, shadowDays: { counted: 2, since: "2026-11-03", wrongFactOn: null } }]);
  });

  it("a worker with no release named is not counted — no read, and no zero passed off as a count", async () => {
    const f = await readBriefingFigures(admin, env, ORG, briefingPeriod("weekly", "2026-11-30"), ["admin"], NOW, IDLING);
    expect(readers.readShadowCount).not.toHaveBeenCalled();
    expect(f.shadow.workers[0]?.shadowDays).toEqual({ counted: 0, since: null, wrongFactOn: null });
  });

  it("a worker not in Shadow is not compared", async () => {
    readers.readWorkerWeeks.mockResolvedValue(new Map([["idling", { ...WEEK, mode: "act" }]]));
    const compare = vi.fn();
    const f = await readBriefingFigures(admin, env, ORG, period, ["admin"], NOW, [{ ...IDLING[0]!, compare }]);
    expect(compare).not.toHaveBeenCalled();
    expect(f.shadow.workers).toEqual([]);
  });

  it("asks nothing of the engine when the runner has no worker", async () => {
    const f = await readBriefingFigures(admin, env, ORG, period, ["admin"], NOW);
    expect(readers.readWorkerWeeks).not.toHaveBeenCalled();
    expect(f.automations.workers).toEqual([]);
    expect(f.shadow.workers).toEqual([]);
  });

  it("puts the page's own numbers in the email, unchanged", async () => {
    const f = await readBriefingFigures(admin, env, ORG, period, ["admin"], NOW);
    const view = briefingViewFor({ userId: "u", role: "admin" }, f);
    expect(view.idle).toMatchObject({ idleHours: IDLE_PAGE.idleH, avoidableHours: IDLE_PAGE.avoidableH, avoidableUsd: IDLE_PAGE.avoidableUsd, trucksJudged: 151, trucksTotal: 195 });
    expect(view.fuelProblems?.open).toBe(23);
    expect(view.followUps?.byCategory).toEqual({ maintenance: 12, safety: 3, compliance: 0, route: 5 });
    const facts = briefingFacts(period, view).join("\n");
    for (const shown of ["412.3 h", "120.5 h", "$8,210", "23 open", "20 open"]) expect(facts).toContain(shown);
  });
});

describe("readBriefingFigures — a figure that fails stops the briefing, and says which", () => {
  it.each([
    ["idle", () => readers.readIdleTruckBoard.mockRejectedValue(new Error("timeout"))],
    ["tires", () => readers.readBriefingTires.mockRejectedValue(new Error("samsara_warnings tires (atis): boom"))],
    ["fuel problems", () => readers.readFindingsSummary.mockRejectedValue(new Error("timeout"))],
    ["follow-ups", () => readers.countOpenByCategory.mockRejectedValue(new Error("follow_ups counts: boom"))],
    ["data feeds", () => readers.readSamsaraFeedHealth.mockResolvedValue({ feeds: [], alerting: [], error: "jobs: permission denied" })],
    ["on-call numbers", () => readers.readOnCallTextGaps.mockRejectedValue(new Error("notification_contacts: boom"))],
    ["automations", () => readers.readWorkerWeeks.mockRejectedValue(new Error("ops week: runs closed failed: boom"))],
    ["shadow comparison", () => readers.readShadowCount.mockRejectedValue(new Error("ops shadow days: turns failed: boom"))],
  ])("%s", async (figure, breakIt) => {
    breakIt();
    const err = await readBriefingFigures(admin, env, ORG, briefingPeriod("weekly", "2026-11-30"), ["admin"], NOW, IDLING_SINCE).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BriefingFiguresError);
    expect((err as InstanceType<typeof BriefingFiguresError>).figure).toBe(figure);
  });
});

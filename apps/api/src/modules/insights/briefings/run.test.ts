import { beforeEach, describe, expect, it, vi } from "vitest";
import { briefingRecordSchema, type AlertMember, type BriefingOrgFigures, type FleetIdleVerdict } from "@silvicom/shared";
import { loadEnv } from "../../../env.js";
import { createSupabaseRecorder, expectOrgScoped } from "../../../testing/supabaseRecorder.js";

/**
 * ORC-R1 — one briefing for one carrier: routed recipients, sent once per period, not sent at all when a
 * figure fails (the office is told instead), each reader shown only what their own sign-in shows.
 */
const m = vi.hoisted(() => ({
  readAlertAudience: vi.fn(),
  recipientsFor: vi.fn(),
  keysAlreadySent: vi.fn(),
  notify: vi.fn(),
  emailOnRoute: vi.fn(),
  readBriefingFigures: vi.fn(),
}));
vi.mock("../../messaging/index.js", () => ({
  readAlertAudience: m.readAlertAudience,
  recipientsFor: m.recipientsFor,
  keysAlreadySent: m.keysAlreadySent,
  notify: m.notify,
  emailOnRoute: m.emailOnRoute,
}));
vi.mock("./figures.js", async (orig) => ({ ...(await orig<typeof import("./figures.js")>()), readBriefingFigures: m.readBriefingFigures }));
const { runBriefing } = await import("./run.js");
const { BriefingFiguresError } = await import("./figures.js");

const env = loadEnv({ NODE_ENV: "test", SECRETS_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString("base64"), WEB_APP_URL: "https://app.example.com" } as NodeJS.ProcessEnv);
const ORG = "org-1";
// 07:05 Central on Wednesday 12/02.
const NOW = new Date("2026-12-02T13:05:00Z");
const KEY = `ops_briefing:daily:${ORG}:2026-12-01:2026-12-01`;

const MEMBERS: AlertMember[] = [
  { userId: "u-admin", role: "admin" },
  { userId: "u-fm", role: "fleet_manager", sections: { accounting: "none" } },
  { userId: "u-fm2", role: "fleet_manager", sections: { accounting: "none" } },
];
const FIGURES: BriefingOrgFigures = {
  idle: { current: { idleH: 412.3, avoidableH: 120.5, avoidableUsd: 8210, confidentTrucks: 151, totalTrucks: 195, throughDay: "2026-12-01" } as FleetIdleVerdict, previous: null },
  fuelProblemsByRole: { admin: { open: 23, recoveredThisQuarter: 1450, quarterFrom: "2026-10-01" }, fleet_manager: { open: 21, recoveredThisQuarter: 1450, quarterFrom: "2026-10-01" } },
  followUpsOpen: { maintenance: 12, safety: 3, compliance: 0, route: 5, idling: 0 },
  connectors: [],
  onCallWithoutNumber: [],
  idleTrucks: [{ unit: "812", drivers: ["Ana Road"], idleH: 12.3, avoidableH: 6.1, avoidableUsd: 31, idlePct: 61.2, judged: true }],
  tires: { trucks: 0, trailers: 0, stillOn: 0, rows: [] },
  automations: { from: "2026-11-25", to: "2026-12-01", workers: [] },
  shadow: { from: "2026-12-01", to: "2026-12-01", workers: [] },
};

const writeProse = vi.fn(async (_kind: string, facts: readonly string[]) => ({
  paragraphs: [facts.join(" ")],
  source: { source: "template" as const, promptVersion: "v", model: null, inputHash: null, requestId: null, inputTokens: null, outputTokens: null, fallbackReason: "no_key" },
}));
const ON = [{ org_id: ORG, kind: "daily", sending_on: true }, { org_id: ORG, kind: "weekly", sending_on: true }];
const recorder = (switches: object[] = ON) =>
  createSupabaseRecorder({ tables: { organizations: [{ id: ORG, operating_hours: { tz: "America/Chicago" } }], briefing_settings: switches } });
const admin = () => recorder().client;

beforeEach(() => {
  for (const fn of Object.values(m)) fn.mockReset();
  writeProse.mockClear();
  m.readAlertAudience.mockResolvedValue({
    routes: [],
    directory: { members: MEMBERS, emailOf: new Map(MEMBERS.map((x) => [x.userId, `${x.userId}@x.test`])), nameOf: new Map(), roleChanges: {}, roleSurfaces: {} },
    textable: new Map(),
  });
  m.recipientsFor.mockReturnValue(new Map(MEMBERS.map((x) => [x.userId, new Set(["email"])])));
  m.keysAlreadySent.mockResolvedValue(new Set());
  m.readBriefingFigures.mockResolvedValue(FIGURES);
  m.emailOnRoute.mockResolvedValue("sent");
});

describe("runBriefing", () => {
  it("sends nothing and reads nobody while the briefing is switched off, and a carrier with no row is off (0727)", async () => {
    for (const switches of [[], [{ org_id: ORG, kind: "daily", sending_on: false }, { org_id: ORG, kind: "weekly", sending_on: true }]]) {
      const rec = recorder(switches);
      expect((await runBriefing(rec.client, env, ORG, "daily", { writeProse }, NOW)).status).toBe("off");
      expectOrgScoped(rec, ORG);
    }
    expect(m.readAlertAudience).not.toHaveBeenCalled();
    expect(m.readBriefingFigures).not.toHaveBeenCalled();
    expect(m.emailOnRoute).not.toHaveBeenCalled();
  });

  it("hands the figures the runner's own AI workers, for D-ORC58's figures (ORC-R5)", async () => {
    const workers = [{ key: "idling", label: "Idling" }];
    await runBriefing(admin(), env, ORG, "daily", { writeProse, workers: () => workers }, NOW);
    expect(m.readBriefingFigures).toHaveBeenCalledWith(expect.anything(), env, ORG, expect.anything(), expect.anything(), NOW, workers);
  });

  it("sends each routed person their own view, on the daily route, with yesterday's figures", async () => {
    const r = await runBriefing(admin(), env, ORG, "daily", { writeProse }, NOW);
    expect(r).toMatchObject({ status: "sent", sent: 3, failed: 0, periodLabel: "Tuesday 12/01/2026" });
    expect(m.readAlertAudience).toHaveBeenCalledWith(expect.anything(), env, ORG, "ops_briefing_daily");
    expect(m.readBriefingFigures).toHaveBeenCalledWith(expect.anything(), env, ORG, expect.objectContaining({ from: "2026-12-01", to: "2026-12-01" }), ["admin", "fleet_manager", "fleet_manager"], NOW, []);

    const byUser = new Map(m.emailOnRoute.mock.calls.map((c) => [c[4].userId as string, c[5]]));
    const adminRecord = briefingRecordSchema.parse(byUser.get("u-admin").item.briefing);
    const fmRecord = briefingRecordSchema.parse(byUser.get("u-fm").item.briefing);
    expect(byUser.get("u-admin").item.key).toBe(KEY);
    expect(adminRecord.view.idle?.avoidableUsd).toBe(8210);
    expect(byUser.get("u-admin").text).toContain("$8,210");
    // The fleet managers cannot view accounting here: hours, no dollars — in the record AND the email.
    expect(fmRecord.view.idle?.avoidableUsd).toBeNull();
    expect(byUser.get("u-fm").text).not.toContain("$");
    expect(byUser.get("u-fm").text).toContain("https://app.example.com/operations/briefings");
  });

  it("asks the model once per distinct view, not once per person", async () => {
    await runBriefing(admin(), env, ORG, "daily", { writeProse }, NOW);
    expect(writeProse).toHaveBeenCalledTimes(2);
  });

  it("stops before reading a figure when the period's briefing already went out", async () => {
    m.keysAlreadySent.mockResolvedValue(new Set([`email:${KEY}`]));
    const r = await runBriefing(admin(), env, ORG, "daily", { writeProse }, NOW);
    expect(r.status).toBe("already_sent");
    expect(m.keysAlreadySent).toHaveBeenCalledWith(expect.anything(), ORG, [`email:${KEY}`]);
    expect(m.readBriefingFigures).not.toHaveBeenCalled();
    expect(m.emailOnRoute).not.toHaveBeenCalled();
  });

  it("sends nothing when a figure fails, and tells each recipient which figure, once per period", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    m.readBriefingFigures.mockRejectedValue(new BriefingFiguresError("follow-ups", new Error("timeout")));
    const r = await runBriefing(admin(), env, ORG, "daily", { writeProse }, NOW);
    expect(r).toMatchObject({ status: "figures_failed", failedFigure: "follow-ups", sent: 0 });
    expect(m.emailOnRoute).not.toHaveBeenCalled();
    expect(writeProse).not.toHaveBeenCalled();
    expect(m.notify).toHaveBeenCalledTimes(3);
    expect(m.notify).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      orgId: ORG, userId: "u-admin", category: "ops_briefing_daily", severity: "warning", dedupeKey: `${KEY}:not_sent`,
      body: expect.stringContaining("follow-ups figures for Tuesday 12/01/2026 could not be read"),
    }));
  });

  it("does nothing when the route reaches nobody with an email address", async () => {
    m.recipientsFor.mockReturnValue(new Map([["u-admin", new Set(["bell"])]]));
    expect((await runBriefing(admin(), env, ORG, "daily", { writeProse }, NOW)).status).toBe("no_recipients");
    expect(m.readBriefingFigures).not.toHaveBeenCalled();
  });

  it("rings 'your briefing is ready' only for a route that asks for the bell", async () => {
    m.recipientsFor.mockReturnValue(new Map([["u-admin", new Set(["email", "bell"])], ["u-fm", new Set(["email"])]]));
    await runBriefing(admin(), env, ORG, "daily", { writeProse }, NOW);
    expect(m.notify).toHaveBeenCalledTimes(1);
    expect(m.notify).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ userId: "u-admin", category: "ops_briefing_daily", dedupeKey: KEY }));
  });

  it("counts a failed send and keeps going for the rest", async () => {
    m.emailOnRoute.mockResolvedValueOnce("failed").mockResolvedValue("sent");
    expect(await runBriefing(admin(), env, ORG, "daily", { writeProse }, NOW)).toMatchObject({ status: "sent", sent: 2, failed: 1 });
  });
});

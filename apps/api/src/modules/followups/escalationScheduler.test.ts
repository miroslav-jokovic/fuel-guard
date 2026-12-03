import { describe, expect, it, vi } from "vitest";

const sendAlerts = vi.fn(async () => ({ bells: 1, emails: 0, texts: 0, textsHeld: 0, fellBack: 0 }));
const readAlertAudience = vi.fn(async () => ({
  routes: [],
  textable: new Map(),
  directory: { members: [{ userId: "fm", role: "fleet_manager" }, { userId: "ad", role: "admin" }, { userId: "sm", role: "safety_manager" }] },
}));
vi.mock("../messaging/index.js", () => ({ sendAlerts, readAlertAudience }));
vi.mock("../org/index.js", () => ({ orgTimezone: vi.fn(async () => "America/Chicago") }));
const readPlaybookEscalation = vi.fn(async (): Promise<number[] | null> => null);
const readRunsForCases = vi.fn(async () => new Map([["r1", { state: "held", outcome: null, recheckDueAt: null, stillPresent: null, playbookKey: "idling", reason: "attempts_exhausted" }]]));
vi.mock("../ops/index.js", () => ({ readPlaybookEscalation, readRunsForCases }));

const { ringRung, orgsWithOpenPlaybookCases, engineReads } = await import("./escalationScheduler.js");
const { createSupabaseRecorder } = await import("../../testing/supabaseRecorder.js");

const ORG = "00000000-0000-4000-8000-0000000000aa";
const NOW = new Date("2026-12-03T12:00:00Z");

describe("ringRung — the rung's alert through messaging's one sender (D-ORC22)", () => {
  it("sends follow_up_urgent once per case and rung, naming the rung's role holders, on the carrier's clock", async () => {
    const rec = createSupabaseRecorder({});
    await ringRung(rec.client, {} as never, () => NOW)(ORG, { caseId: "c1", level: 2, toRole: "fleet_manager", severity: "normal", category: "maintenance", line: "Truck 765: …" });
    expect(readAlertAudience).toHaveBeenCalledWith(rec.client, {}, ORG, "follow_up_urgent");
    const [, , org, alert, events, clock] = sendAlerts.mock.calls[0] as unknown as [unknown, unknown, string, string, Array<Record<string, unknown>>, unknown];
    expect([org, alert, clock]).toEqual([ORG, "follow_up_urgent", { zone: "America/Chicago", now: NOW }]);
    expect(events).toEqual([
      {
        dedupeKey: "follow_up:c1:rung:2", line: "Truck 765: …", severity: "critical", entityType: "follow_up:maintenance", entityId: "c1", relations: { escalation_role: ["fm"], on_call: null },
        audience: [{ section: "maintenance", surface: "maintenance.follow-ups" }],
      },
    ]);
  });

  it("a critical case also names the on-call list (Q-ORC12: safety managers and admins)", async () => {
    sendAlerts.mockClear();
    await ringRung(createSupabaseRecorder({}).client, {} as never, () => NOW)(ORG, { caseId: "c1", level: 1, toRole: "fleet_manager", severity: "urgent", category: "maintenance", line: "x" });
    const events = (sendAlerts.mock.calls[0] as unknown as unknown[])[4] as Array<{ relations: unknown; audience: unknown }>;
    expect(events[0]!.relations).toEqual({ escalation_role: ["fm"], on_call: ["ad", "sm"] });
    // ORC-K6b: the on-call desk joins the case's own, so an on-call safety manager without Maintenance's screen hears it.
    expect(events[0]!.audience).toEqual([{ section: "maintenance", surface: "maintenance.follow-ups" }, { section: "safety", surface: "safety.follow-ups" }]);
  });
});

describe("orgsWithOpenPlaybookCases", () => {
  it("is the one cross-org read: open cases a playbook opened, each org once", async () => {
    const rec = createSupabaseRecorder({ tables: { follow_ups: [{ org_id: "a" }, { org_id: "b" }, { org_id: "a" }] } });
    expect(await orgsWithOpenPlaybookCases(rec.client)).toEqual(["a", "b"]);
    const q = rec.forTable("follow_ups")[0]!;
    expect(q.ops.some((op) => op.method === "like" && op.args[1] === "play:%")).toBe(true);
  });
});

describe("engineReads — the ladder and the runs through lane K's readers (ORC-K4a, D-ARC3)", () => {
  const PLAYBOOKS = [{ key: "low_fuel", escalation: [{ afterMin: 30, toRole: "fleet_manager" as const }, { afterMin: 120, toRole: "admin" as const }] }];

  it("lays the owner's minutes over the declared rungs with effectiveEscalation, and the declaration when they no longer fit", async () => {
    const rec = createSupabaseRecorder({});
    const reads = engineReads(rec.client, PLAYBOOKS);
    readPlaybookEscalation.mockResolvedValueOnce([15, 60]);
    expect(await reads.ladderOf(ORG, "low_fuel")).toEqual({ rungs: [{ afterMin: 15, toRole: "fleet_manager" }, { afterMin: 60, toRole: "admin" }], source: "owner", ignored: null });
    expect(readPlaybookEscalation).toHaveBeenLastCalledWith(rec.client, ORG, "low_fuel");
    readPlaybookEscalation.mockResolvedValueOnce([15]);
    expect(await reads.ladderOf(ORG, "low_fuel")).toMatchObject({ rungs: PLAYBOOKS[0]!.escalation, source: "declared", ignored: "rung_count" });
  });

  it("a playbook the runner does not load has no ladder, and its owner minutes are not even read", async () => {
    readPlaybookEscalation.mockClear();
    expect(await engineReads(createSupabaseRecorder({}).client, PLAYBOOKS).ladderOf(ORG, "idling")).toBeNull();
    expect(readPlaybookEscalation).not.toHaveBeenCalled();
  });

  it("asks ops for the cases' runs, in this org", async () => {
    const rec = createSupabaseRecorder({});
    const runs = await engineReads(rec.client, PLAYBOOKS).runsOf(ORG, ["r1"]);
    expect(readRunsForCases).toHaveBeenCalledWith(rec.client, ORG, ["r1"]);
    expect(runs.get("r1")).toMatchObject({ state: "held", reason: "attempts_exhausted" });
  });
});

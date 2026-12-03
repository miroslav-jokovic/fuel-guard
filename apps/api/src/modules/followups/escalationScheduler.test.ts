import { describe, expect, it, vi } from "vitest";

const sendAlerts = vi.fn(async () => ({ bells: 1, emails: 0, texts: 0, textsHeld: 0, fellBack: 0 }));
const readAlertAudience = vi.fn(async () => ({
  routes: [],
  textable: new Map(),
  directory: { members: [{ userId: "fm", role: "fleet_manager" }, { userId: "ad", role: "admin" }, { userId: "sm", role: "safety_manager" }] },
}));
vi.mock("../messaging/index.js", () => ({ sendAlerts, readAlertAudience }));
vi.mock("../org/index.js", () => ({ orgTimezone: vi.fn(async () => "America/Chicago") }));

const { ringRung, orgsWithOpenPlaybookCases } = await import("./escalationScheduler.js");
const { createSupabaseRecorder } = await import("../../testing/supabaseRecorder.js");

const ORG = "00000000-0000-4000-8000-0000000000aa";
const NOW = new Date("2026-12-03T12:00:00Z");

describe("ringRung — the rung's alert through messaging's one sender (D-ORC22)", () => {
  it("sends follow_up_urgent once per case and rung, naming the rung's role holders, on the carrier's clock", async () => {
    const rec = createSupabaseRecorder({});
    await ringRung(rec.client, {} as never, () => NOW)(ORG, { caseId: "c1", level: 2, toRole: "fleet_manager", severity: "normal", line: "Truck 765: …" });
    expect(readAlertAudience).toHaveBeenCalledWith(rec.client, {}, ORG, "follow_up_urgent");
    const [, , org, alert, events, clock] = sendAlerts.mock.calls[0] as unknown as [unknown, unknown, string, string, Array<Record<string, unknown>>, unknown];
    expect([org, alert, clock]).toEqual([ORG, "follow_up_urgent", { zone: "America/Chicago", now: NOW }]);
    expect(events).toEqual([
      { dedupeKey: "follow_up:c1:rung:2", line: "Truck 765: …", severity: "critical", entityType: "follow_up", entityId: "c1", relations: { escalation_role: ["fm"], on_call: null } },
    ]);
  });

  it("a critical case also names the on-call list (Q-ORC12: safety managers and admins)", async () => {
    sendAlerts.mockClear();
    await ringRung(createSupabaseRecorder({}).client, {} as never, () => NOW)(ORG, { caseId: "c1", level: 1, toRole: "fleet_manager", severity: "urgent", line: "x" });
    const events = (sendAlerts.mock.calls[0] as unknown as unknown[])[4] as Array<{ relations: unknown }>;
    expect(events[0]!.relations).toEqual({ escalation_role: ["fm"], on_call: ["ad", "sm"] });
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

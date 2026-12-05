import { describe, expect, it, vi } from "vitest";

const sendAlerts = vi.fn(async () => ({ bells: 1, emails: 0, texts: 0, textsHeld: 0, fellBack: 0, textsAsked: 0, textsUnreachable: 0 }));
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
type LadderOwner = import("./escalation.js").LadderOwner;

const ORG = "00000000-0000-4000-8000-0000000000aa";
const NOW = new Date("2026-12-03T12:00:00Z");

describe("ringRung — the rung's alert through messaging's one sender (D-ORC22)", () => {
  it("sends follow_up_urgent once per case and rung, naming the rung's role holders, on the carrier's clock", async () => {
    const rec = createSupabaseRecorder({});
    await ringRung(rec.client, {} as never, () => NOW)(ORG, { caseId: "c1", level: 2, toRole: "fleet_manager", severity: "normal", category: "maintenance", line: "Truck 765: …", owner: null });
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
    await ringRung(createSupabaseRecorder({}).client, {} as never, () => NOW)(ORG, { caseId: "c1", level: 1, toRole: "fleet_manager", severity: "urgent", category: "maintenance", line: "x", owner: null });
    const events = (sendAlerts.mock.calls[0] as unknown as unknown[])[4] as Array<{ relations: unknown; audience: unknown }>;
    expect(events[0]!.relations).toEqual({ escalation_role: ["fm"], on_call: ["ad", "sm"] });
    // ORC-K6b: the on-call desk joins the case's own, so an on-call safety manager without Maintenance's screen hears it —
    // to the on-call roles only (2026-12-03), as the drawer opens another desk's urgent case to them alone.
    expect(events[0]!.audience).toEqual([
      { section: "maintenance", surface: "maintenance.follow-ups" },
      { section: "safety", surface: "safety.follow-ups", roles: ["safety_manager", "admin"] },
    ]);
  });
});

describe("ringRung — the truck's own dispatcher first (D-ORC117)", () => {
  it("names that one person as the truck's dispatcher and not the role, on the case's own desk", async () => {
    sendAlerts.mockClear();
    await ringRung(createSupabaseRecorder({}).client, {} as never, () => NOW)(ORG, { caseId: "c1", level: 1, toRole: "dispatcher", severity: "normal", category: "idling", line: "x", owner: "disp-7" });
    const events = (sendAlerts.mock.calls[0] as unknown as unknown[])[4] as Array<{ relations: unknown; dedupeKey: string }>;
    expect(events[0]!.relations).toEqual({ escalation_role: [], on_call: null, truck_dispatcher: "disp-7" });
    expect(events[0]!.dedupeKey).toBe("follow_up:c1:rung:1");
  });
});

describe("ringRung — a text that cannot leave (Q-ORC21)", () => {
  const ring = () => ringRung(createSupabaseRecorder({}).client, {} as never, () => NOW)(ORG, { caseId: "c1", level: 1, toRole: "fleet_manager", severity: "urgent", category: "maintenance", line: "x", owner: null });

  it("asks the sender to tell anybody it cannot text by push and email, and reports a rung whose text reached nobody", async () => {
    sendAlerts.mockClear();
    sendAlerts.mockResolvedValueOnce({ bells: 3, emails: 2, texts: 0, textsHeld: 0, fellBack: 0, textsAsked: 2, textsUnreachable: 2 });
    expect(await ring()).toEqual({ textReachedNobody: true });
    expect((sendAlerts.mock.calls[0] as unknown as unknown[])[6]).toEqual({ textFallback: true });
  });

  it("a rung whose text reached anybody, or that texts nobody at all, waits its minutes", async () => {
    sendAlerts.mockResolvedValueOnce({ bells: 3, emails: 1, texts: 1, textsHeld: 0, fellBack: 0, textsAsked: 2, textsUnreachable: 1 });
    expect(await ring()).toEqual({ textReachedNobody: false });
    sendAlerts.mockResolvedValueOnce({ bells: 1, emails: 0, texts: 0, textsHeld: 0, fellBack: 0, textsAsked: 0, textsUnreachable: 0 });
    expect(await ring()).toEqual({ textReachedNobody: false });
  });
});

describe("orgsWithOpenPlaybookCases", () => {
  it("is the one cross-org read: open cases a playbook opened, each org once", async () => {
    // The database's answer to "the first org after <last>, in order": one row, or none.
    const open = ["b", "a", "c", "a", "b"];
    const rec = createSupabaseRecorder({
      tables: {
        follow_ups: (q) => {
          const after = q.filters().find((f) => f.col === "org_id")?.val as string | undefined;
          const next = [...new Set(open)].sort().find((o) => after === undefined || o > after);
          return next ? [{ org_id: next }] : [];
        },
      },
    });
    expect(await orgsWithOpenPlaybookCases(rec.client)).toEqual(["a", "b", "c"]);
    const reads = rec.forTable("follow_ups");
    expect(reads).toHaveLength(4);
    for (const q of reads) {
      expect(q.ops.some((op) => op.method === "like" && op.args[1] === "play:%")).toBe(true);
      expect(q.ops.some((op) => op.method === "neq" && op.args[0] === "status" && op.args[1] === "closed")).toBe(true);
      expect(q.ops.find((op) => op.method === "order")!.args).toEqual(["org_id", { ascending: true }]);
      expect(q.ops.find((op) => op.method === "limit")!.args).toEqual([1]);
    }
    expect(reads.map((q) => q.ops.find((op) => op.method === "gt")?.args ?? null)).toEqual([null, ["org_id", "a"], ["org_id", "b"], ["org_id", "c"]]);
  });

  it("finds a carrier whose cases are past any row limit: the read is by org, not by case (2026-12-03)", async () => {
    const rec = createSupabaseRecorder({
      tables: { follow_ups: (q) => (q.filters().some((f) => f.col === "org_id") ? [] : [{ org_id: "late" }]) },
    });
    expect(await orgsWithOpenPlaybookCases(rec.client)).toEqual(["late"]);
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

  it("D-ORC117: a playbook that names its owner takes its first rung in two; one that does not keeps its ladder", async () => {
    const owners = { low_fuel: vi.fn() };
    readPlaybookEscalation.mockResolvedValueOnce(null);
    expect((await engineReads(createSupabaseRecorder({}).client, PLAYBOOKS, owners).ladderOf(ORG, "low_fuel"))!.rungs.map((r) => [r.afterMin, r.toRole, "audience" in r ? r.audience : "role"])).toEqual([
      [30, "fleet_manager", "owner"],
      [30, "fleet_manager", "widen"],
      [120, "admin", "role"],
    ]);
  });

  describe("ownerOf — the truck's own dispatcher, or the role at once and why (D-ORC117)", () => {
    const DAY = 86_400_000;
    const signedIn = (daysAgo: number | null) => createSupabaseRecorder({ auth: { getUserById: async () => ({ data: { user: { id: "disp-7", last_sign_in_at: daysAgo === null ? null : new Date(NOW.getTime() - daysAgo * DAY).toISOString() } }, error: null }) } });
    const own = vi.fn(async (): Promise<LadderOwner> => ({ kind: "user", userId: "disp-7" }));
    const ask = (rec: ReturnType<typeof createSupabaseRecorder>, run: { vehicleId?: string | null } | null, owners: Record<string, typeof own> = { low_fuel: own }) => engineReads(rec.client, PLAYBOOKS, owners, () => NOW).ownerOf(ORG, "low_fuel", run);

    it("is the playbook's person, asked with the run's truck, when their login signed in within 14 days", async () => {
      const rec = signedIn(13);
      expect(await ask(rec, { vehicleId: "v1" })).toEqual({ kind: "user", userId: "disp-7" });
      expect(own).toHaveBeenLastCalledWith(rec.client, ORG, "v1");
      expect(rec.authCalls.map((c) => [c.fn, c.args[0]])).toEqual([["getUserById", "disp-7"]]);
    });

    it("is the role when that login has not signed in for 14 days, or never has, or cannot be read", async () => {
      expect(await ask(signedIn(15), { vehicleId: "v1" })).toEqual({ kind: "role", via: "login_idle" });
      expect(await ask(signedIn(null), { vehicleId: "v1" })).toEqual({ kind: "role", via: "login_idle" });
      vi.spyOn(console, "warn").mockImplementationOnce(() => {});
      const gone = createSupabaseRecorder({ auth: { getUserById: async () => ({ data: { user: null }, error: { message: "User not found" } }) } });
      expect(await ask(gone, { vehicleId: "v1" })).toEqual({ kind: "role", via: "login_idle" });
    });

    it("is the role, with the playbook's own reason, when it finds nobody; and when the run names no truck", async () => {
      const none = vi.fn(async () => ({ kind: "role" as const, via: "no_linked_dispatcher" }));
      expect(await ask(signedIn(1), { vehicleId: "v1" }, { low_fuel: none })).toEqual({ kind: "role", via: "no_linked_dispatcher" });
      expect(await ask(signedIn(1), { vehicleId: null })).toEqual({ kind: "role", via: "no_truck" });
      expect(await ask(signedIn(1), { vehicleId: "v1" }, {})).toEqual({ kind: "role", via: "no_owner_rule" });
    });
  });

  it("asks ops for the cases' runs, in this org", async () => {
    const rec = createSupabaseRecorder({});
    const runs = await engineReads(rec.client, PLAYBOOKS).runsOf(ORG, ["r1"]);
    expect(readRunsForCases).toHaveBeenCalledWith(rec.client, ORG, ["r1"]);
    expect(runs.get("r1")).toMatchObject({ state: "held", reason: "attempts_exhausted" });
  });
});

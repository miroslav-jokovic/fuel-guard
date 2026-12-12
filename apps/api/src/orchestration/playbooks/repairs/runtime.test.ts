import { describe, expect, it, vi } from "vitest";
import { closeBreakdownOnCompletionAction, notifyDriverAction, openCaseAction, OPS_WORKER_ESCALATED, REPAIRS_HAND_OFF_STEP, repairsPlaybook, repairsWorkerCard, type BreakdownDetail, type BreakdownSummary, type RepairsFacts } from "@silvicom/shared";
import { createOpsMemoryStore } from "../../../testing/opsMemoryStore.js";
import { opsTick, type AnyPlaybookRuntime, type OpsRunnerDeps, type OpsRunRow } from "../../../modules/ops/index.js";
import { confirmRepairsLegit, liveRepairCases, REPAIRS_MESSAGE_TEMPLATE, repairsCaseFactsOf, repairsHandOff, repairsHandOffTool, repairsMessageId, repairsNotifyTool, repairsPilotVehicleId, repairsRuntime, repairsWorker, startRepairsRuns, type ReadRepairsUnit } from "./runtime.js";

// RW-R3: the `repairs` playbook on the engine — one run per open case version, no code rule that decides a repair (a
// failed or absent turn hands the case to a person: the desk case, audit R#2), and the worker's driver message planned
// from the run's facts, never the model's.

const ORG = "00000000-0000-4000-8000-0000000000a1";
const CASE = "00000000-0000-4000-8000-0000000000c1";
const TRUCK = "00000000-0000-4000-8000-0000000000d1";
const DRIVER = "00000000-0000-4000-8000-0000000000e1";
const T0 = new Date("2026-12-08T15:00:00Z");
const SAMSARA = "281474976710655";
const DESK = { kind: "truck", samsaraId: SAMSARA, name: "Truck 101" } as const;
const unitOnSamsara: ReadRepairsUnit = async () => ({ samsaraId: SAMSARA, unitNumber: "101" });

const summary = (over: Partial<BreakdownSummary> = {}): BreakdownSummary => ({
  id: CASE, unitKind: "truck", vehicleId: TRUCK, trailerId: null, status: "open", openedFrom: "stop_lamp", openedByPolicy: "policy:repairs",
  problemChips: [], problemNote: null, canMove: null, loaded: null, hazmat: null, reeferRunning: null, origin: null, chosenShopId: null,
  fleetpalWorkOrderId: null, closeReason: null, closedAt: null, version: 1, createdAt: "2026-12-08T14:00:00.000Z", updatedAt: "2026-12-08T14:00:00.000Z",
  ...over,
});
const detail = (over: Partial<BreakdownSummary> = {}): BreakdownDetail => ({
  ...summary(over),
  events: [{ id: "e1", kind: "opened", fromStatus: null, toStatus: "open", payload: { opened_from: "stop_lamp", signal: { at: "2026-12-08T13:58:00.000Z", facts: {} } }, actorId: null, policy: "policy:repairs", at: "2026-12-08T14:00:00.000Z" }],
});

function harness(mode: "watch" | "act" | "off", readUnit: ReadRepairsUnit = unitOnSamsara, completed: Map<string, string> = new Map(), worker?: Parameters<typeof repairsRuntime>[2]) {
  let now = T0;
  let current: BreakdownDetail | null = detail();
  const store = createOpsMemoryStore(() => now, ORG);
  store.switches.playbookMode = mode;
  // `followups.open_case`'s executor, recorded: what the desk is asked to open.
  const opened: Record<string, unknown>[] = [];
  const closed: Record<string, unknown>[] = [];
  const deps: OpsRunnerDeps = {
    store,
    playbooks: new Map<string, AnyPlaybookRuntime>([["repairs", repairsRuntime(async (_o, id) => (current?.id === id ? current : null), readUnit, worker, async () => completed) as AnyPlaybookRuntime]]),
    executors: {
      [openCaseAction.key]: { execute: async (call: { request: Record<string, unknown> }) => (opened.push(call.request), { kind: "done", externalRef: "fu-1" }) },
      // RW-R5 slice 1: the close on a completed order, recorded.
      [closeBreakdownOnCompletionAction.key]: { execute: async (call: { request: Record<string, unknown> }) => (closed.push(call.request), { kind: "succeeded", result: {} }) },
    } as unknown as OpsRunnerDeps["executors"],
    audit: async () => true,
    dayStart: async () => "2026-12-08T06:00:00.000Z",
    worker: "runner-a",
    now: () => now,
  };
  async function tick(minutes = 31) {
    await startRepairsRuns(store, ORG, current ? [current] : [], completed);
    await opsTick(deps, false);
    now = new Date(now.getTime() + minutes * 60_000);
  }
  return { store, tick, opened, closed, set: (c: BreakdownDetail | null) => (current = c) };
}

describe("repairs — the case as the run reads it (RW-R3)", () => {
  it("maps the case row and its signals; a missing case is not found", () => {
    const f = repairsCaseFactsOf(detail({ canMove: false, problemNote: "won't start" }));
    expect(f).toMatchObject({ found: true, status: "open", unitKind: "truck", openedFrom: "stop_lamp", canMove: false, note: "won't start" });
    expect(f.signals).toEqual([{ at: "2026-12-08T13:58:00.000Z", origin: "stop_lamp", words: "reported, with no detail recorded" }]);
    expect(repairsCaseFactsOf(null).found).toBe(false);
  });

  it("RW-R4 (D-RW78): a chosen shop carries the NEWEST order a person approved (0772's link event); none = not approved", () => {
    const link = (id: string, n: number) => ({ id: `l${n}`, kind: "linked_repair_work_order" as const, fromStatus: "shop_chosen" as const, toStatus: "shop_chosen" as const,
      payload: { repair_work_order_id: id }, actorId: "u-1", policy: null, at: `2026-12-08T15:0${n}:00.000Z` });
    const base = detail({ status: "shop_chosen", chosenShopId: "shop-1" });
    expect(repairsCaseFactsOf(base)).toMatchObject({ chosenShopId: "shop-1", approvedOrderId: null });
    expect(repairsCaseFactsOf({ ...base, events: [...base.events, link("wo-1", 1), link("wo-2", 2)] }).approvedOrderId).toBe("wo-2");
  });

  it("D-RW79: driver_sent closes only when the case shows THIS run's own send (0772's sent_to_driver names the run)", async () => {
    const r = { id: "run-1", org_id: "org-1", subject_id: CASE } as never;
    const sentBy = (runId: string) => ({ ...detail({ status: "driver_sent" }), events: [{ id: "s1", kind: "sent_to_driver" as const, fromStatus: "shop_chosen" as const,
      toStatus: "driver_sent" as const, payload: { run_id: runId, repair_work_order_id: "wo-1" }, actorId: null, policy: "policy:repairs", at: "2026-12-08T15:00:00.000Z" }] });
    expect(await confirmRepairsLegit(async () => sentBy("run-1"), "driver_sent", r)).toBeNull();
    expect(await confirmRepairsLegit(async () => sentBy("run-OTHER"), "driver_sent", r)).toContain("Hand the case to a person");
    expect(await confirmRepairsLegit(async () => detail({ status: "shop_chosen" }), "driver_sent", r)).toContain("does not show it");
    expect(await confirmRepairsLegit(async () => null, "driver_sent", r)).not.toBeNull();
    // The other reasons are the card list's alone: nothing is read for them.
    expect(await confirmRepairsLegit(async () => { throw new Error("not read"); }, "can_wait", r)).toBeNull();
  });

  it("starts a run per OPEN or SHOP_CHOSEN case version: a case moved on further starts none, a trailer case names no truck", () => {
    // RW-R4 (D-RW78): a chosen shop's version starts a run too — the approval's link moves the case, and that run tells
    // the driver; a later status (sent, in repair, closed) is a person's.
    expect(liveRepairCases([summary(), summary({ id: "x", status: "shop_chosen" }), summary({ id: "y", status: "driver_sent" })])).toEqual([
      { sourceId: `${CASE}@2026-12-08T14:00:00.000Z`, subjectKind: "breakdown", subjectId: CASE, vehicleId: TRUCK, since: "2026-12-08T14:00:00.000Z" },
      { sourceId: "x@2026-12-08T14:00:00.000Z", subjectKind: "breakdown", subjectId: "x", vehicleId: TRUCK, since: "2026-12-08T14:00:00.000Z" },
    ]);
    expect(liveRepairCases([summary({ unitKind: "trailer", vehicleId: null, trailerId: "t1" })])[0]!.vehicleId).toBeNull();
  });
});

describe("repairs on the engine, without the worker (RW-R3 ships the worker unattached)", () => {
  it("switched off, starts nothing", async () => {
    const h = harness("off");
    await h.tick();
    expect(h.store.runs).toEqual([]);
  });

  it("in Shadow, an open case gets ONE run; with no turn it only hands the case to a person — recorded, nothing opened", async () => {
    const h = harness("watch");
    for (let i = 0; i < 4; i++) await h.tick();
    expect(h.store.runs).toHaveLength(1);
    const acts = h.store.steps.filter((s) => s.kind === "act");
    expect(acts.map((s) => [s.stepKey, s.outcome])).toEqual([[REPAIRS_HAND_OFF_STEP, "would_act"]]);
    expect(h.opened).toEqual([]);
    expect(h.store.steps.some((s) => s.kind === "escalate" && s.holdReason === "attempts_exhausted")).toBe(true);
  });

  it("⚠ on, the hand-off opens the desk case on the unit's Samsara id ONCE, then the run is attempts_exhausted on it (audit R#2)", async () => {
    const h = harness("act");
    for (let i = 0; i < 4; i++) await h.tick();
    expect(h.opened).toHaveLength(1);
    expect(h.opened[0]).toMatchObject({ playbookKey: "repairs", category: "maintenance", severity: "high", subjectKind: "truck", subjectKey: SAMSARA, subjectName: "Truck 101", runId: h.store.runs[0]!.id });
    expect(openCaseAction.input.safeParse(h.opened[0]).success).toBe(true);
    const order = h.store.steps.filter((s) => s.kind === "act" || s.kind === "escalate").map((s) => s.kind);
    expect(order).toEqual(["act", "escalate"]);
    expect(h.store.steps.find((s) => s.kind === "escalate")!.holdReason).toBe("attempts_exhausted");
  });

  it("⚠ a unit with no Samsara id is held unit_not_on_desk before anything is decided or sent", async () => {
    for (const readUnit of [async () => ({ samsaraId: null, unitNumber: "101" }), async () => null] as ReadRepairsUnit[]) {
      const h = harness("act", readUnit);
      for (let i = 0; i < 3; i++) await h.tick();
      expect(h.store.steps.filter((s) => s.kind === "act")).toEqual([]);
      expect(h.store.steps.some((s) => s.holdReason === "unit_not_on_desk")).toBe(true);
      expect(h.opened).toEqual([]);
    }
  });

  it("a new signal on the case (a new version) is a new question and a new run, once the first run has ended", async () => {
    const h = harness("watch");
    await h.tick();
    h.set(detail({ updatedAt: "2026-12-08T15:10:00.000Z" }));
    // The engine keeps one open run per subject (0691): the new version waits for the first run to end.
    await h.tick();
    expect(h.store.runs).toHaveLength(1);
    for (let i = 0; i < 3; i++) await h.tick();
    expect(h.store.runs.map((r) => r.source_id)).toEqual([`${CASE}@2026-12-08T14:00:00.000Z`, `${CASE}@2026-12-08T15:10:00.000Z`]);
    expect(repairsPlaybook.gate({ case: repairsCaseFactsOf(detail({ status: "driver_sent" })), desk: null, research: null })).toEqual({ hold: "person_on_it" });
  });

  it("a case closed after a repair ends its run GREEN; a case that is gone ends it GRAY; the code rule only hands off", async () => {
    const rt = repairsRuntime(async () => null, unitOnSamsara);
    expect(rt.resolved({ case: repairsCaseFactsOf(detail({ status: "closed", closeReason: "repaired_in_shop" })), desk: null, research: null })).toBe("fixed");
    expect(rt.resolved({ case: repairsCaseFactsOf(null), desk: null, research: null })).toBe("not_a_problem");
    expect(rt.plan({ case: repairsCaseFactsOf(detail()), desk: DESK, research: null }, { id: "r1" } as OpsRunRow).map((a) => a.stepKey)).toEqual([REPAIRS_HAND_OFF_STEP]);
    expect(OPS_WORKER_ESCALATED).toBe("worker_escalated");
  });

  it("reads the desk subject only for an OPEN case, a trailer by its own Samsara asset id", async () => {
    const asked: unknown[] = [];
    const readUnit: ReadRepairsUnit = async (_o, u) => (asked.push(u), { samsaraId: "asset-9", unitNumber: "T9" });
    const trailerCase = detail({ unitKind: "trailer", vehicleId: null, trailerId: "t9" });
    const rt = repairsRuntime(async () => trailerCase, readUnit);
    const f = (await rt.gather(ORG, { subject_id: CASE } as OpsRunRow, T0)).facts;
    expect(f.desk).toEqual({ kind: "trailer", samsaraId: "asset-9", name: "Trailer T9" });
    expect(asked).toEqual([{ kind: "trailer", id: "t9" }]);
    const closed = repairsRuntime(async () => detail({ status: "closed", closeReason: "not_needed" }), readUnit);
    expect((await closed.gather(ORG, { subject_id: CASE } as OpsRunRow, T0)).facts.desk).toBeNull();
    expect(asked).toHaveLength(1);
  });
});

describe("the road worker's runtime (RW-R3)", () => {
  const run = { id: "11111111-2222-4333-8444-555555555555", org_id: ORG, subject_id: CASE, vehicle_id: TRUCK } as OpsRunRow;
  const research = (driverId: string | null): RepairsFacts => ({
    gatheredAt: T0.toISOString(), unit: { kind: "truck", id: TRUCK, unitNumber: "101", driverId }, codes: [],
    position: { unknownWhy: "x" }, hos: { unknownWhy: "x" }, load: { unknownWhy: "x" }, shop: { unknownWhy: "x" }, repairs: { unknownWhy: "x" },
  });

  it("offers the card's tools and prompt, and reads the research once per turn in prepare", async () => {
    const asked: string[] = [];
    const w = repairsWorker(async (_o, id) => (asked.push(id), research(DRIVER)));
    expect(w.card).toBe(repairsWorkerCard);
    expect(w.readTools.map((t) => t.def.key)).toEqual(repairsWorkerCard.tools.read);
    expect(w.actionTools.map((t) => t.key)).toEqual(repairsWorkerCard.tools.action);
    expect(w.system().version).toBe(repairsWorkerCard.prompt.version);
    const f = await w.prepare!({ case: repairsCaseFactsOf(detail()), desk: DESK, research: null }, run, T0);
    expect(asked).toEqual([CASE]);
    expect(f.research?.unit.driverId).toBe(DRIVER);
    expect(w.opening(f, run)).toContain("truck 101");
  });

  it("plans the message to the roster's driver with the run's message id and maintenance's category; the model gives only the words", () => {
    const p = repairsNotifyTool.plan({ text: "Truck {truck}: the shop has it on record." }, { case: repairsCaseFactsOf(detail()), desk: DESK, research: research(DRIVER) }, run);
    expect(p).toMatchObject({ stepKey: "w_notify_driver", capability: notifyDriverAction.key, driverId: DRIVER });
    expect(p.request).toEqual({ driverId: DRIVER, text: "Truck {truck}: the shop has it on record.", messageId: repairsMessageId(run.id), runId: run.id, templateKey: REPAIRS_MESSAGE_TEMPLATE });
    expect(notifyDriverAction.input.safeParse({ ...p.request, text: "the shop has it on record" }).success).toBe(true);
    expect(repairsNotifyTool.input.safeParse({ text: "x", driverId: "another" }).success).toBe(false);
  });

  it("⚠ D-RW65: the text's pilot truck is the truck it goes to — the truck itself, or a trailer's HAULING truck; none → null (watch)", () => {
    const truckCase = repairsNotifyTool.plan({ text: "x" }, { case: repairsCaseFactsOf(detail()), desk: DESK, research: research(DRIVER) }, run);
    expect(truckCase.pilotVehicleId).toBe(TRUCK);
    const hauled: RepairsFacts = { ...research(DRIVER), unit: { kind: "trailer", id: "trl-1", unitNumber: null, driverId: DRIVER, haulingTruck: { id: "veh-hauling", unitNumber: "202" } } };
    expect(repairsPilotVehicleId({ case: repairsCaseFactsOf(detail()), desk: DESK, research: hauled })).toBe("veh-hauling");
    const loose: RepairsFacts = { ...research(null), unit: { kind: "trailer", id: "trl-1", unitNumber: null, driverId: null, haulingTruck: null } };
    expect(repairsPilotVehicleId({ case: repairsCaseFactsOf(detail()), desk: DESK, research: loose })).toBeNull();
    // No research this turn: null, never undefined — undefined would fall back to the run's own (null) vehicle.
    expect(repairsPilotVehicleId({ case: repairsCaseFactsOf(detail()), desk: DESK, research: null })).toBeNull();
  });

  it("never messages a guessed driver: no driver on the roster makes the message's input invalid", () => {
    const p = repairsNotifyTool.plan({ text: "x" }, { case: repairsCaseFactsOf(detail()), desk: DESK, research: research(null) }, run);
    expect(p.driverId).toBeNull();
    expect(notifyDriverAction.input.safeParse(p.request).success).toBe(false);
  });

  it("the worker's hand-off takes nothing from the model: the same desk case the code rule opens", () => {
    const f = { case: repairsCaseFactsOf(detail()), desk: DESK, research: research(DRIVER) };
    expect(repairsHandOffTool.key).toBe(openCaseAction.key);
    expect(repairsHandOffTool.plan({}, f, run)).toEqual(repairsHandOff(f, run));
    expect(repairsHandOffTool.input.safeParse({ subjectKey: "another truck" }).success).toBe(false);
    expect(openCaseAction.input.safeParse(repairsHandOff(f, run).request).success).toBe(true);
  });
});

describe("RW-R5 slice 1 — a completed order closes the case it was drafted for", () => {
  const ORDER = "wo-done";
  it("a case at a shop whose order completed gets a run (the order in its source), and the code rule closes it", async () => {
    const atShop = { ...detail({ status: "driver_sent", chosenShopId: "shop-1" }), version: 4 };
    expect(liveRepairCases([atShop], new Map([[atShop.id, ORDER]]))[0]!.sourceId).toBe(`${CASE}@2026-12-08T14:00:00.000Z~wo:${ORDER}`);
    expect(liveRepairCases([atShop])).toEqual([]);
    const h = harness("act", unitOnSamsara, new Map([[CASE, ORDER]]));
    h.set(atShop);
    await h.tick();
    expect(h.closed).toEqual([{ breakdownId: CASE, version: 4, runId: h.store.runs[0]!.id, repairWorkOrderId: ORDER }]);
    expect(h.opened).toEqual([]);
  });

  it("⚠ with a worker attached, skipTurn keeps the model out: the close needs no judgement", async () => {
    const turn = vi.fn(async () => { throw new Error("no turn may run"); });
    const w = repairsWorker(turn as never);
    expect(w.skipTurn!({ case: { ...repairsCaseFactsOf(detail({ status: "in_repair" })), completedOrderId: ORDER }, desk: null, research: null }, {} as OpsRunRow)).toBe(true);
    expect(w.skipTurn!({ case: repairsCaseFactsOf(detail()), desk: null, research: null }, {} as OpsRunRow)).toBe(false);
    const h = harness("act", unitOnSamsara, new Map([[CASE, ORDER]]), w);
    h.set({ ...detail({ status: "in_repair", chosenShopId: "shop-1" }), version: 5 });
    await h.tick();
    expect(turn).not.toHaveBeenCalled();
    // No turn was entered at all: a turn without a model client would have recorded its `fallback` step.
    expect(h.store.steps.filter((x) => x.kind === "fallback" || x.kind === "turn")).toEqual([]);
    expect(h.closed).toHaveLength(1);
  });
});

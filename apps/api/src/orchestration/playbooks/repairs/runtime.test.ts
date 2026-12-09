import { describe, expect, it } from "vitest";
import { notifyDriverAction, OPS_WORKER_ESCALATED, repairsPlaybook, repairsWorkerCard, type BreakdownDetail, type BreakdownSummary, type RepairsFacts } from "@silvicom/shared";
import { createOpsMemoryStore } from "../../../testing/opsMemoryStore.js";
import { opsTick, type AnyPlaybookRuntime, type OpsRunnerDeps, type OpsRunRow } from "../../../modules/ops/index.js";
import { liveRepairCases, REPAIRS_MESSAGE_TEMPLATE, repairsCaseFactsOf, repairsMessageId, repairsNotifyTool, repairsRuntime, repairsWorker, startRepairsRuns } from "./runtime.js";

// RW-R3: the `repairs` playbook on the engine — one run per open case version, no code rule (a failed or absent turn
// hands the case to a person), and the worker's driver message planned from the run's facts, never the model's.

const ORG = "00000000-0000-4000-8000-0000000000a1";
const CASE = "00000000-0000-4000-8000-0000000000c1";
const TRUCK = "00000000-0000-4000-8000-0000000000d1";
const DRIVER = "00000000-0000-4000-8000-0000000000e1";
const T0 = new Date("2026-12-08T15:00:00Z");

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

function harness(mode: "watch" | "act" | "off") {
  let now = T0;
  let current: BreakdownDetail | null = detail();
  const store = createOpsMemoryStore(() => now, ORG);
  store.switches.playbookMode = mode;
  const deps: OpsRunnerDeps = {
    store,
    playbooks: new Map<string, AnyPlaybookRuntime>([["repairs", repairsRuntime(async (_o, id) => (current?.id === id ? current : null)) as AnyPlaybookRuntime]]),
    executors: {},
    audit: async () => true,
    dayStart: async () => "2026-12-08T06:00:00.000Z",
    worker: "runner-a",
    now: () => now,
  };
  async function tick(minutes = 31) {
    await startRepairsRuns(store, ORG, current ? [current] : []);
    await opsTick(deps, false);
    now = new Date(now.getTime() + minutes * 60_000);
  }
  return { store, tick, set: (c: BreakdownDetail | null) => (current = c) };
}

describe("repairs — the case as the run reads it (RW-R3)", () => {
  it("maps the case row and its signals; a missing case is not found", () => {
    const f = repairsCaseFactsOf(detail({ canMove: false, problemNote: "won't start" }));
    expect(f).toMatchObject({ found: true, status: "open", unitKind: "truck", openedFrom: "stop_lamp", canMove: false, note: "won't start" });
    expect(f.signals).toEqual([{ at: "2026-12-08T13:58:00.000Z", origin: "stop_lamp", words: "reported, with no detail recorded" }]);
    expect(repairsCaseFactsOf(null).found).toBe(false);
  });

  it("starts a run per OPEN case version: a case somebody moved on starts none, a trailer case names no truck", () => {
    expect(liveRepairCases([summary(), summary({ id: "x", status: "shop_chosen" })])).toEqual([
      { sourceId: `${CASE}@2026-12-08T14:00:00.000Z`, subjectKind: "breakdown", subjectId: CASE, vehicleId: TRUCK, since: "2026-12-08T14:00:00.000Z" },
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

  it("in Shadow, an open case gets ONE run; with no turn it plans nothing and goes to a person, never a guess", async () => {
    const h = harness("watch");
    for (let i = 0; i < 4; i++) await h.tick();
    expect(h.store.runs).toHaveLength(1);
    expect(h.store.steps.filter((s) => s.kind === "act")).toEqual([]);
    expect(h.store.steps.some((s) => s.kind === "escalate" && s.holdReason === "attempts_exhausted")).toBe(true);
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
    expect(repairsPlaybook.gate({ case: repairsCaseFactsOf(detail({ status: "driver_sent" })), research: null })).toEqual({ hold: "person_on_it" });
  });

  it("a case closed after a repair ends its run GREEN; a case that is gone ends it GRAY", async () => {
    const rt = repairsRuntime(async () => null);
    expect(rt.resolved({ case: repairsCaseFactsOf(detail({ status: "closed", closeReason: "repaired_in_shop" })), research: null })).toBe("fixed");
    expect(rt.resolved({ case: repairsCaseFactsOf(null), research: null })).toBe("not_a_problem");
    expect(rt.plan({ case: repairsCaseFactsOf(detail()), research: null }, {} as OpsRunRow)).toEqual([]);
    expect(OPS_WORKER_ESCALATED).toBe("worker_escalated");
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
    const f = await w.prepare!({ case: repairsCaseFactsOf(detail()), research: null }, run, T0);
    expect(asked).toEqual([CASE]);
    expect(f.research?.unit.driverId).toBe(DRIVER);
    expect(w.opening(f, run)).toContain("truck 101");
  });

  it("plans the message to the roster's driver with the run's message id and maintenance's category; the model gives only the words", () => {
    const p = repairsNotifyTool.plan({ text: "Truck {truck}: the shop has it on record." }, { case: repairsCaseFactsOf(detail()), research: research(DRIVER) }, run);
    expect(p).toMatchObject({ stepKey: "w_notify_driver", capability: notifyDriverAction.key, driverId: DRIVER });
    expect(p.request).toEqual({ driverId: DRIVER, text: "Truck {truck}: the shop has it on record.", messageId: repairsMessageId(run.id), runId: run.id, templateKey: REPAIRS_MESSAGE_TEMPLATE });
    expect(notifyDriverAction.input.safeParse({ ...p.request, text: "the shop has it on record" }).success).toBe(true);
    expect(repairsNotifyTool.input.safeParse({ text: "x", driverId: "another" }).success).toBe(false);
  });

  it("never messages a guessed driver: no driver on the roster makes the message's input invalid", () => {
    const p = repairsNotifyTool.plan({ text: "x" }, { case: repairsCaseFactsOf(detail()), research: research(null) }, run);
    expect(p.driverId).toBeNull();
    expect(notifyDriverAction.input.safeParse(p.request).success).toBe(false);
  });
});

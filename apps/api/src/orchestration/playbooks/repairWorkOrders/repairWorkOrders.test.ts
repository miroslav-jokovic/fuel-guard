import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ACTION_REGISTRY, defineAction, FLEETPAL_OPEN_WORK_ORDER_ACTION, fleetpalMissing, repairWorkOrdersPlaybook, type ActionContract, type RepairWorkOrderStatus } from "@silvicom/shared";
import { createOpsMemoryStore } from "../../../testing/opsMemoryStore.js";
import { opsTick, type AnyPlaybookRuntime, type OpsActionExecutor, type OpsRunnerDeps } from "../../../modules/ops/index.js";
import type { RepairWorkOrderState } from "../../../modules/maintenance/index.js";
import { liveRepairWorkOrders, repairWorkOrdersFactsOf, repairWorkOrdersRuntime, startRepairWorkOrderRuns } from "./runtime.js";

// RW-W4 (MAIN ruling D-RW31): an approved 360 repair work order reaches FleetPal through a playbook whose subject is
// the order — detector → runner → gate → `fleetpal.open_work_order` — never through an enqueue from the route.

const ORG = "00000000-0000-4000-8000-0000000000a1";
const ORDER = "00000000-0000-4000-8000-0000000000b1";
const T0 = new Date("2026-12-07T15:00:00Z");

/**
 * Lane F's action as the tests stand it in (RW-F1 owns the real declaration in `fleetpalWriteContract.ts`). Until it
 * is in `ACTION_REGISTRY`, the runner refuses the action, and these tests add it to their own registry.
 */
const openWorkOrderStandIn = defineAction({
  key: FLEETPAL_OPEN_WORK_ORDER_ACTION,
  module: "fleetpal",
  target: "fleetpal.work_order",
  intent: "open_work_order",
  input: z.object({ repairWorkOrderId: z.string(), version: z.number().int(), runId: z.string() }).strict(),
  risk: "reversible",
  approval: "none",
  idempotency: "required",
  timeoutMs: 30_000,
  auditAction: "fleetpal.work_order_opened",
  sectionRequired: "maintenance",
});
const REGISTRY: Readonly<Record<string, ActionContract>> = { ...ACTION_REGISTRY, [FLEETPAL_OPEN_WORK_ORDER_ACTION]: openWorkOrderStandIn as ActionContract };

const NONE = { workOrderId: null, purchaseOrderId: null, invoiceId: null, jobIds: {} };
/** Everything a one-line store repair needs in FleetPal before any bill: work order, job and purchase order. */
const HELD = { workOrderId: "fp-wo-1", purchaseOrderId: "fp-po-1", invoiceId: null, jobIds: { "0": "fp-job-1" } };
const order = (status: RepairWorkOrderStatus, over: Partial<RepairWorkOrderState> = {}): RepairWorkOrderState => ({
  id: ORDER,
  status,
  version: 3,
  workPlace: "vendor",
  jobLineCount: 1,
  hasBill: false,
  fleetpal: NONE,
  createdAt: "2026-12-07T14:00:00.000Z",
  ...over,
});

function harness(mode: "watch" | "act", opts: { registry?: Readonly<Record<string, ActionContract>> | null } = {}) {
  let now = T0;
  const orders = new Map<string, RepairWorkOrderState>();
  const store = createOpsMemoryStore(() => now, ORG);
  store.switches.playbookMode = mode;
  const calls: Array<Record<string, unknown>> = [];
  // Lane F's executor, as the playbook needs it to behave: it writes FleetPal and records the ids, which moves the
  // order to `in_fleetpal` (0737 `fleetpal_recorded`).
  const executor: OpsActionExecutor = {
    async execute(call) {
      calls.push(call.request as Record<string, unknown>);
      // As lane F's composite (D-RW63): everything missing is written; with a bill, the invoice and the completion too,
      // and `completed` is recorded on the 360 order.
      const o = orders.get(ORDER)!;
      const fleetpal = { ...HELD, invoiceId: o.hasBill ? "fp-inv-1" : null };
      orders.set(ORDER, { ...o, status: o.hasBill ? "completed" : "in_fleetpal", version: o.version + 1, fleetpal });
      return { kind: "succeeded", result: { workOrderId: "fp-wo-1" } };
    },
  };
  const deps: OpsRunnerDeps = {
    store,
    playbooks: new Map<string, AnyPlaybookRuntime>([["repair_work_orders", repairWorkOrdersRuntime(async (_org, id) => orders.get(id) ?? null) as AnyPlaybookRuntime]]),
    executors: { [FLEETPAL_OPEN_WORK_ORDER_ACTION]: executor },
    ...(opts.registry === null ? {} : { registry: opts.registry ?? REGISTRY }),
    audit: async () => true,
    dayStart: async () => "2026-12-07T06:00:00.000Z",
    worker: "runner-a",
    now: () => now,
  };
  // As `listRepairWorkOrdersToCarry` (playbookReads.test.ts): waiting, approved, or in FleetPal with something missing.
  const sweep = () =>
    [...orders.values()].filter((o) => o.status === "awaiting_approval" || o.status === "approved" || (o.status === "in_fleetpal" && fleetpalMissing(o).length > 0));
  async function tick(minutes = 1) {
    await startRepairWorkOrderRuns(store, ORG, sweep());
    await opsTick(deps, false);
    now = new Date(now.getTime() + minutes * 60_000);
  }
  const acts = (outcome: string) => store.steps.filter((s) => s.kind === "act" && s.outcome === outcome);
  return { store, orders, calls, tick, acts };
}

describe("repair_work_orders — the declaration (RW-W4)", () => {
  it("waits for a person while the order is a draft or waiting, and acts only once it is approved", () => {
    const gate = (s: RepairWorkOrderStatus) => repairWorkOrdersPlaybook.gate(repairWorkOrdersFactsOf(order(s)));
    expect(gate("draft")).toEqual({ hold: "not_submitted" });
    expect(gate("awaiting_approval")).toEqual({ hold: "awaiting_approval" });
    expect(gate("approved")).toEqual({ act: true });
    // D-RW63: in FleetPal with something missing is still work; with nothing missing there is nothing to do.
    expect(gate("in_fleetpal")).toEqual({ act: true });
    expect(repairWorkOrdersPlaybook.recheckHolds).toEqual(["awaiting_approval", "not_submitted"]);
  });

  it("is done when FleetPal holds everything the order needs (GREEN), and when there is nothing to open (GRAY)", () => {
    const rt = repairWorkOrdersRuntime(async () => null);
    expect(rt.resolved(repairWorkOrdersFactsOf(order("in_fleetpal", { fleetpal: HELD })))).toBe("fixed");
    expect(rt.resolved(repairWorkOrdersFactsOf(order("completed")))).toBe("fixed");
    expect(rt.resolved(repairWorkOrdersFactsOf(order("rejected")))).toBe("not_a_problem");
    expect(rt.resolved(repairWorkOrdersFactsOf(order("cancelled")))).toBe("not_a_problem");
    expect(rt.resolved(repairWorkOrdersFactsOf(null))).toBe("not_a_problem");
    expect(rt.resolved(repairWorkOrdersFactsOf(order("approved")))).toBeNull();
  });

  it("⚠ a FleetPal work order id alone is not done (D-RW63, audit W#1): the office's id at draft, a bill after, a stopped run", () => {
    const rt = repairWorkOrdersRuntime(async () => null);
    const facts = (s: RepairWorkOrderStatus, o: Partial<RepairWorkOrderState>) => repairWorkOrdersFactsOf(order(s, o));
    // The office's work order stored at draft (0752): approval must still carry it to lane F.
    const fromDraft = facts("approved", { fleetpal: { ...NONE, workOrderId: "office-wo" } });
    expect(rt.resolved(fromDraft)).toBeNull();
    expect(rt.plan(fromDraft, { id: "run-1", subject_id: ORDER } as never)).toHaveLength(1);
    // A bill attached after the work order was recorded: its invoice, file and completion are still FleetPal's to get.
    const billAfter = facts("in_fleetpal", { fleetpal: HELD, hasBill: true });
    expect(billAfter.missing).toEqual(["invoice", "bill_file", "completion"]);
    expect(rt.resolved(billAfter)).toBeNull();
    expect(rt.plan(billAfter, { id: "run-1", subject_id: ORDER } as never)).toHaveLength(1);
    // A run that stopped after the work order: the job line and the store's purchase order are still missing.
    const stopped = facts("in_fleetpal", { fleetpal: { ...NONE, workOrderId: "fp-wo-1" } });
    expect(stopped.missing).toEqual(["job_line_1", "purchase_order"]);
    expect(rt.resolved(stopped)).toBeNull();
    // Our own shop needs no purchase order; with its job recorded and no bill yet, FleetPal holds everything.
    expect(rt.resolved(facts("in_fleetpal", { workPlace: "own_shop", fleetpal: { ...HELD, purchaseOrderId: null } }))).toBe("fixed");
    // Nothing missing: nothing planned.
    expect(rt.plan(facts("in_fleetpal", { fleetpal: HELD }), { id: "run-1", subject_id: ORDER } as never)).toEqual([]);
  });

  it("a run's subject and signal are the 360 order, never a vehicle", () => {
    expect(repairWorkOrdersPlaybook.vehicleSubjects).toBe(false);
    expect(liveRepairWorkOrders([order("approved")])).toEqual([
      { sourceId: ORDER, subjectKind: "repair_work_order", subjectId: ORDER, vehicleId: null, since: "2026-12-07T14:00:00.000Z" },
    ]);
  });
});

describe("repair_work_orders on the engine (RW-W4)", () => {
  it("in Shadow, a waiting order holds for the person, and once approved records what it would open — one run throughout", async () => {
    const h = harness("watch");
    h.orders.set(ORDER, order("awaiting_approval"));
    for (let i = 0; i < 3; i++) await h.tick(15);
    expect(h.acts("would_act")).toEqual([]);
    expect(h.store.steps.some((s) => s.holdReason === "awaiting_approval")).toBe(true);

    h.orders.set(ORDER, order("approved", { version: 4 }));
    for (let i = 0; i < 3; i++) await h.tick(15);
    expect(h.store.runs).toHaveLength(1);
    // Shadow never moves the order, so each cycle records the same would-be call — at most `maxAttempts` of them.
    const would = h.acts("would_act");
    expect(would.length).toBeGreaterThanOrEqual(1);
    expect(would.length).toBeLessThanOrEqual(repairWorkOrdersPlaybook.maxAttempts);
    expect(new Set(would.map((s) => `${s.stepKey} ${String(s.detail?.capability)}`))).toEqual(new Set([`open_in_fleetpal ${FLEETPAL_OPEN_WORK_ORDER_ACTION}`]));
    expect(h.calls).toEqual([]); // Shadow opens nothing
  });

  it("switched on, an approved order is opened in FleetPal once, with the approved version, and the run ends GREEN", async () => {
    const h = harness("act");
    h.orders.set(ORDER, order("approved", { version: 4 }));
    for (let i = 0; i < 4; i++) await h.tick(15);
    expect(h.calls).toEqual([{ repairWorkOrderId: ORDER, version: 4, runId: h.store.runs[0]!.id }]);
    expect(h.store.runs.map((r) => r.state)).toEqual(["resolved"]);
  });

  it("switched on, a bill attached to an order FleetPal holds is carried to FleetPal and the order ends completed (D-RW63)", async () => {
    const h = harness("act");
    h.orders.set(ORDER, order("in_fleetpal", { version: 6, fleetpal: HELD, hasBill: true }));
    for (let i = 0; i < 4; i++) await h.tick(15);
    expect(h.calls).toEqual([{ repairWorkOrderId: ORDER, version: 6, runId: h.store.runs[0]!.id }]);
    expect(h.orders.get(ORDER)!.status).toBe("completed");
    expect(h.store.runs.map((r) => r.state)).toEqual(["resolved"]);
  });

  it("an order FleetPal already holds in full starts no run", async () => {
    const h = harness("act");
    h.orders.set(ORDER, order("in_fleetpal", { fleetpal: HELD }));
    for (let i = 0; i < 3; i++) await h.tick(15);
    expect(h.store.runs).toEqual([]);
  });

  it("an approval the detector sees late is still carried: a run starts for an order already approved", async () => {
    const h = harness("act");
    h.orders.set(ORDER, order("approved"));
    await h.tick();
    expect(h.store.runs.map((r) => [r.playbook_key, r.subject_kind, r.subject_id, r.source_kind])).toEqual([["repair_work_orders", "repair_work_order", ORDER, "repair_work_order"]]);
  });

  it("a rejected order ends its run GRAY and opens nothing", async () => {
    const h = harness("act");
    h.orders.set(ORDER, order("awaiting_approval"));
    await h.tick(15);
    h.orders.set(ORDER, order("rejected"));
    for (let i = 0; i < 3; i++) await h.tick(15);
    expect(h.calls).toEqual([]);
    expect(h.store.runs.map((r) => r.state)).toEqual(["resolved"]);
  });

  it("switched off, the detector starts no run", async () => {
    const h = harness("act");
    h.store.switches.playbookMode = "off";
    h.orders.set(ORDER, order("approved"));
    await h.tick();
    expect(h.store.runs).toEqual([]);
  });

  it("D-RW62: a run Shadow used up (only would_act, then attempts_exhausted) is started again once switched on, and the order is carried", async () => {
    const h = harness("watch");
    h.orders.set(ORDER, order("approved", { version: 4 }));
    for (let i = 0; i < 12; i++) await h.tick(60);
    expect(h.store.runs.map((r) => r.state)).toEqual(["held"]);
    expect(h.acts("would_act").length).toBeGreaterThanOrEqual(1);
    expect(h.calls).toEqual([]);
    // Still in Shadow, the used-up run stays ended: Shadow alone never restarts what it has finished with.
    await h.tick(60);
    expect(h.store.runs).toHaveLength(1);

    h.store.switches.playbookMode = "act";
    for (let i = 0; i < 4; i++) await h.tick(15);
    expect(h.store.runs.map((r) => r.state)).toEqual(["held", "resolved"]);
    expect(h.calls).toEqual([{ repairWorkOrderId: ORDER, version: 4, runId: h.store.runs[1]!.id }]);
    expect(h.orders.get(ORDER)!.status).toBe("in_fleetpal");
  });

  it("with lane F's registry entry (RW-F1) an approved order's run in Shadow records one would_act and waits for its recheck, against the shipped ACTION_REGISTRY", async () => {
    // Was "without lane F's registry entry … fails undeclared_action" — true until RW-F1 registered
    // `fleetpal.open_work_order` (D-RW41). Shadow (`watch`) records what it would do and the run then waits
    // `recheckAfterMin`, as every watched run does (runner.test.ts "watch records what it would do and opens nothing").
    const h = harness("watch", { registry: null });
    h.orders.set(ORDER, order("approved"));
    await h.tick();
    expect(h.store.runs.map((r) => r.state)).toEqual(["waiting"]);
    expect(h.acts("would_act")).toHaveLength(1);
  });
});
